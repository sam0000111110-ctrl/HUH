// Chat media moderation, second shape: the seller's paid upload is scored before it can be sold.
//
// The first shape gated the media-url route, which only ever runs after a buyer has paid, so a
// blocked verdict there would delete something someone was charged for. Here the gate is at upload:
// no clearance document, no purchase. The flag off has to leave the unlock route exactly as it is,
// which is the first test.
import test from 'node:test';
import { JPEG_1X1 } from './helpers/paidMediaBytes.js';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { resolveChatMediaReview, isChatMediaCleared } from '../src/chatMediaClearance.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const CHAT = 'buyerA_seller';
const BUCKET = 'bucket-1';
const PRICE = 100;
const paidUrl = `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/paid_media%2F${CHAT}%2Fseller%2Fm1.jpg?alt=media`;

function fakeBridge({ docs = {} } = {}) {
  const store = new Map(Object.entries(docs));
  return {
    store,
    async getDocument({ path }) {
      return store.has(path)
        ? { configured: true, exists: true, fields: { ...store.get(path) } }
        : { configured: true, exists: false, fields: {} };
    },
    async setDocument({ path, fields = {}, merge = true } = {}) {
      const existing = merge ? { ...(store.get(path) || {}) } : {};
      store.set(path, { ...existing, ...fields });
      return { configured: true, ok: true };
    },
    getProjectId: () => 'demo-proj',
    getStorageBucket: () => BUCKET,
    getStorageSigner: () => ({ clientEmail: 'signer@huh-test.iam.gserviceaccount.com', privateKey: PRIVATE_KEY }),
    async getAccessTokenForScope() {
      return 'storage-token';
    }
  };
}

import crypto from 'node:crypto';
const PRIVATE_KEY = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });

function fixtures() {
  return {
    [`private_chats/${CHAT}/protected/m1`]: {
      senderId: 'seller',
      recipientId: 'buyerA',
      participantIds: ['buyerA', 'seller'],
      mediaUri: paidUrl,
      mediaStoragePath: `paid_media/${CHAT}/seller/m1.jpg`,
      mediaPriceCoins: PRICE
    },
    [`private_chats/${CHAT}/messages/m1`]: {
      senderId: 'seller',
      recipientId: 'buyerA',
      participantIds: ['buyerA', 'seller'],
      hasPaidMedia: true,
      isUnlocked: false
    }
  };
}

function providerReturning(result, { calls = [], fail = false } = {}) {
  return {
    name: 'fake_image_provider',
    estimatedCostPerSampleUsd: 0.0015,
    async inspect({ imageUrl }) {
      calls.push(imageUrl);
      if (fail) throw new Error('provider unreachable');
      return result;
    }
  };
}

async function setup({ flag = null, provider = null } = {}) {
  const bridge = fakeBridge({ docs: fixtures() });
  const deleted = [];
  const env = {
    LIVEKIT_URL: 'wss://t.local',
    LIVEKIT_API_KEY: 'k',
    LIVEKIT_API_SECRET: 's-12345678901234567890',
    PAID_MEDIA_ENABLED: 'true'
  };
  if (flag !== null) env.CHAT_MEDIA_MODERATION_ENABLED = flag;
  const objects = new Map([[`paid_media/${CHAT}/seller/m1.jpg`, { generation: '1', md5Hash: 'md5-one', size: 100 }]]);
  const { server, getLedger } = createCallServer({
    env,
    tokenVerifier: async (t) => ({
      'u:buyerA': { uid: 'buyerA', name: 'B', email: 'b@huh.app', isAdmin: false },
      'u:seller': { uid: 'seller', name: 'S', email: 's@huh.app', isAdmin: false }
    }[t] || null),
    firebaseAdminBridge: bridge,
    fetchImpl: async (url, init) => {
      // The unlock route reads the seller's object before it charges, so a fixture that answers a
      // bytes read with an empty body is answering "not a deliverable image".
      if (String(url).includes('alt=media')) return new Response(JPEG_1X1, { status: 200 });
      if (init && init.method === 'DELETE') {
        deleted.push(decodeURIComponent(String(url).split('/o/')[1].split('?')[0]));
        return new Response('', { status: 200 });
      }
      // Object metadata: the clearance is bound to the generation Google reports for the object, so
      // the fake serves one, and a test can change it to stand for the seller overwriting the bytes.
      const metaMatch = String(url).match(/\/storage\/v1\/b\/[^/]+\/o\/([^?]+)/);
      if (metaMatch && (!init || !init.method || init.method === 'GET')) {
        const objectPath = decodeURIComponent(metaMatch[1]);
        const meta = objects.get(objectPath);
        if (!meta) return new Response('not found', { status: 404 });
        return new Response(JSON.stringify({ generation: meta.generation, md5Hash: meta.md5Hash, size: meta.size }), { status: 200 });
      }
      return new Response('', { status: 200 });
    },
    moderationProvider: provider,
    paidMediaDeliverer: async () => ({ delivered: true, mediaUri: `${paidUrl}&copy=1` })
  });
  const ledger = await getLedger();
  for (const uid of ['seller', 'buyerA']) {
    await ledger.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
    await ledger.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
  }
  await ledger.creditPlayPurchase({ uid: 'buyerA', packageId: 'pkg', productId: 'ayer_coins_100', coinsCredited: 500, priceUsd: 1, purchaseToken: 'pt_buyerA' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, token, body) => fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body)
  });
  const verify = (token = 'u:seller') => post('/api/chat/media-verify', token, { chatId: CHAT, messageId: 'm1' });
  const unlock = () => post('/api/paid-media/unlock', 'u:buyerA', { chatId: CHAT, messageId: 'm1' });
  const balance = async (uid) => (await ledger.ensureUser({ uid })).wallet.pointsBalance;
  const close = () => new Promise((r) => server.close(r));
  return { bridge, deleted, ledger, verify, unlock, balance, close, objects };
}

test('with the flag off a purchase needs no clearance, and nothing is scored', async () => {
  const calls = [];
  const s = await setup({ provider: providerReturning({ verdict: 'BLOCKED', riskScore: 0.99, labels: ['adult'], details: 'x' }, { calls }) });
  try {
    const before = await s.balance('buyerA');
    const res = await s.unlock();
    assert.equal(res.status, 200, await res.text());
    assert.equal(await s.balance('buyerA'), before - PRICE);
    assert.equal(calls.length, 0, 'the provider is never asked with the flag off');
    assert.equal(s.bridge.store.has(`private_chats/${CHAT}/media_cleared/m1`), false);
    assert.equal(s.deleted.length, 0);
  } finally {
    await s.close();
  }
});

test('with the flag off the verify route is closed, so nothing can be scored by accident', async () => {
  const s = await setup();
  try {
    const res = await s.verify();
    assert.equal(res.status, 503);
    assert.equal((await res.json()).error, 'FEATURE_DISABLED');
  } finally {
    await s.close();
  }
});

test('with the flag on, an unscored image cannot be bought', async () => {
  const s = await setup({ flag: 'true', provider: providerReturning({ verdict: 'CLEAN', riskScore: 0.05, labels: [], details: 'x' }) });
  try {
    const before = await s.balance('buyerA');
    const res = await s.unlock();
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error, 'MEDIA_NOT_CLEARED');
    assert.equal(await s.balance('buyerA'), before, 'nothing is charged for an image that was never scored');
  } finally {
    await s.close();
  }
});

test('a clean upload is cleared, and only then can it be bought', async () => {
  const calls = [];
  const s = await setup({ flag: 'true', provider: providerReturning({ verdict: 'CLEAN', riskScore: 0.05, labels: [], details: 'FAKE_CLEAN' }, { calls }) });
  try {
    const verified = await s.verify();
    assert.equal(verified.status, 200, await verified.text());
    const clearance = s.bridge.store.get(`private_chats/${CHAT}/media_cleared/m1`);
    assert.equal(clearance.cleared, true);
    assert.equal(clearance.verdict, 'CLEAN');
    assert.equal(clearance.sellerUid, 'seller');
    // The provider scored the gated object, through a URL of our own making.
    assert.equal(calls.length, 1);
    assert.match(decodeURIComponent(calls[0]), /paid_media\/buyerA_seller\/seller\/m1\.jpg/);
    assert.match(calls[0], /X-Goog-Signature/);
    const before = await s.balance('buyerA');
    const res = await s.unlock();
    assert.equal(res.status, 200, await res.text());
    assert.equal(await s.balance('buyerA'), before - PRICE);
    const samples = await s.ledger.listModerationSamples('ALL');
    assert.equal(samples.length, 1);
    assert.equal(samples[0].sampleType, 'CHAT_MEDIA');
    assert.match(samples[0].details, /chat=buyerA_seller;message=m1;stage=UPLOAD/);
  } finally {
    await s.close();
  }
});

test('a blocked upload is deleted, marked on the seller side, and never cleared', async () => {
  const s = await setup({ flag: 'true', provider: providerReturning({ verdict: 'BLOCKED', riskScore: 0.98, labels: ['adult:VERY_LIKELY'], details: 'FAKE_BLOCKED' }) });
  try {
    const res = await s.verify();
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.equal(body.error, 'CHAT_MEDIA_MODERATION_BLOCKED');
    assert.deepEqual(s.deleted, [`paid_media/${CHAT}/seller/m1.jpg`], 'the bytes leave Storage');
    assert.equal(s.bridge.store.get(`private_chats/${CHAT}/protected/m1`).mediaRemovedByModeration, true);
    assert.equal(s.bridge.store.has(`private_chats/${CHAT}/media_cleared/m1`), false, 'no clearance for a blocked image');
    const queue = await s.ledger.listModerationSamples('QUEUE');
    assert.equal(queue.length, 1);
    assert.equal(queue[0].status, 'BLOCKED');
    assert.doesNotMatch(queue[0].details, /https?:|base64/i);
    const before = await s.balance('buyerA');
    assert.equal((await s.unlock()).status, 409, 'and it still cannot be bought');
    assert.equal(await s.balance('buyerA'), before);
  } finally {
    await s.close();
  }
});

test('a flagged upload is cleared to sell and queued for a human', async () => {
  const s = await setup({ flag: 'true', provider: providerReturning({ verdict: 'FLAGGED', riskScore: 0.6, labels: ['racy:POSSIBLE'], details: 'FAKE_FLAGGED' }) });
  try {
    const res = await s.verify();
    assert.equal(res.status, 200);
    assert.equal((await res.json()).verdict, 'FLAGGED');
    assert.equal(s.bridge.store.get(`private_chats/${CHAT}/media_cleared/m1`).cleared, true);
    const queue = await s.ledger.listModerationSamples('QUEUE');
    assert.equal(queue.length, 1);
    assert.equal(queue[0].status, 'FLAGGED');
    assert.equal((await s.unlock()).status, 200);
  } finally {
    await s.close();
  }
});

test('an upload the provider could not score is never cleared', async () => {
  const s = await setup({ flag: 'true', provider: providerReturning(null, { fail: true }) });
  try {
    const res = await s.verify();
    assert.equal(res.status, 503);
    assert.equal((await res.json()).error, 'CHAT_MEDIA_MODERATION_UNAVAILABLE');
    assert.equal(s.bridge.store.has(`private_chats/${CHAT}/media_cleared/m1`), false);
    assert.equal((await s.unlock()).status, 409);
    const queue = await s.ledger.listModerationSamples('QUEUE');
    assert.equal(queue.length, 1);
    assert.equal(queue[0].status, 'PENDING_MANUAL_REVIEW');
  } finally {
    await s.close();
  }
});

test('the buyer cannot clear someone else\'s upload', async () => {
  const s = await setup({ flag: 'true', provider: providerReturning({ verdict: 'CLEAN', riskScore: 0.05, labels: [], details: 'x' }) });
  try {
    const res = await s.verify('u:buyerA');
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error, 'NOT_THE_SELLER');
    assert.equal(s.bridge.store.has(`private_chats/${CHAT}/media_cleared/m1`), false);
  } finally {
    await s.close();
  }
});


/** Serves the GCS object metadata the clearance binds to, at a generation the test can change. */
function objectMetadataFetch(generation = '1') {
  return async (url) => {
    const m = String(url).match(/\/storage\/v1\/b\/[^/]+\/o\/([^?]+)/);
    if (m) return new Response(JSON.stringify({ generation, md5Hash: 'md5-one', size: 100 }), { status: 200 });
    return new Response('', { status: 200 });
  };
}

test('an admin approval makes a queued image sellable', async () => {
  const bridge = fakeBridge({ docs: fixtures() });
  const res = await resolveChatMediaReview({
    adminBridge: bridge,
    fetchImpl: objectMetadataFetch(),
    bucket: BUCKET,
    details: `clean;chat=${CHAT};message=m1;stage=UPLOAD`,
    decision: 'APPROVED',
    sellerUid: 'seller'
  });
  assert.equal(res.cleared, true);
  assert.equal(await isChatMediaCleared({ adminBridge: bridge, chatId: CHAT, messageId: 'm1' }), true);
  const written = bridge.store.get(`private_chats/${CHAT}/media_cleared/m1`);
  assert.equal(written.verdict, 'ADMIN_APPROVED');
  assert.equal(written.objectGeneration, '1', 'the approval names the bytes, or the unlock would refuse it');
  assert.equal(written.objectPath, `paid_media/${CHAT}/seller/m1.jpg`);
  assert.equal(written.sellerUid, 'seller');
});

test('an admin confirmation takes a flagged image off sale', async () => {
  const docs = fixtures();
  docs[`private_chats/${CHAT}/media_cleared/m1`] = { cleared: true, verdict: 'FLAGGED' };
  const bridge = fakeBridge({ docs });
  const removed = [];
  bridge.deleteDocument = async ({ path }) => {
    bridge.store.delete(path);
    return { ok: true };
  };
  const fetchImpl = async (url, opts = {}) => {
    removed.push(`${opts.method || 'GET'} ${String(url).split('?')[0]}`);
    return { ok: true, status: 204, text: async () => '', json: async () => ({}) };
  };
  const res = await resolveChatMediaReview({
    adminBridge: bridge,
    fetchImpl,
    bucket: BUCKET,
    details: `chat=${CHAT};message=m1;stage=UPLOAD`,
    decision: 'CONFIRMED',
    sellerUid: 'seller',
    // The confirmation removes content, and a removal needs a ledger now: the cascade writes the
    // audit row and refuses to act without one.
    ledger: new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: 'b'.repeat(64) } }),
    actorUid: 'admin_1'
  });
  assert.equal(res.cleared, false);
  assert.equal(bridge.store.get(`private_chats/${CHAT}/protected/m1`).mediaRemovedByModeration, true);
  assert.equal(bridge.store.has(`private_chats/${CHAT}/media_cleared/m1`), false);
  // The exact gated path, not a substring: the delivered copy of the same message ends in the same
  // file name, so a substring match stays green even when the gated object is never deleted. The
  // cascade's extra deletes are allowed; this one is required.
  const deletes = removed.filter((u) => u.startsWith('DELETE ')).map((u) => decodeURIComponent(u));
  assert.equal(deletes.some((u) => u.endsWith(`/o/paid_media/${CHAT}/seller/m1.jpg`)), true, JSON.stringify(deletes));
});

test('an object overwritten after it was cleared cannot be bought', async () => {
  const s = await setup({ flag: 'true', provider: providerReturning({ verdict: 'CLEAN', riskScore: 0.01, labels: [], details: 'ok' }) });
  try {
    const verified = await s.verify();
    assert.equal(verified.status, 200, await verified.text());
    const clearance = await s.bridge.getDocument({ path: `private_chats/${CHAT}/media_cleared/m1` });
    assert.equal(clearance.fields.objectGeneration, '1', 'the clearance names the bytes it scored');

    // The seller owns the path in storage.rules and replaces the object after the score.
    s.objects.set(`paid_media/${CHAT}/seller/m1.jpg`, { generation: '2', md5Hash: 'md5-two', size: 100 });
    const before = await s.balance('buyerA');
    const res = await s.unlock();
    const body = await res.json();
    assert.equal(res.status, 409, JSON.stringify(body));
    assert.equal(body.error, 'MEDIA_CHANGED');
    assert.equal(await s.balance('buyerA'), before, 'nothing is charged for bytes nobody scored');
  } finally {
    await s.close();
  }
});

test('a confirmation whose removal failed writes no half-removal and can be retried', async () => {
  const CHAT = 'uidBuyer1_uidSeller1';
  const MSG = 'msg_paid_1';
  // The audit row is written by the removal itself. If the removal fails (an audit write that
  // throws, say) the object and the tombstone must not go ahead anyway: that is exactly the state
  // this work exists to prevent - content gone, nothing recorded, and the review reporting success.
  const ledger = new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: 'b'.repeat(64) } });
  const store = new Map(Object.entries({
    [`private_chats/${CHAT}/protected/${MSG}`]: { senderId: 'uidSeller1', mediaStoragePath: `paid_media/${CHAT}/uidSeller1/${MSG}.jpg` },
    [`private_chats/${CHAT}/messages/${MSG}`]: { senderId: 'uidSeller1', hasPaidMedia: true }
  }));
  const deleted = [];
  const bridge = {
    getStorageBucket: () => 'huh-test.appspot.com',
    getAccessTokenForScope: async () => 'scoped_tok',
    getDocument: async ({ path }) => {
      const doc = store.get(String(path).replace(/^\/+/, ''));
      return doc ? { configured: true, exists: true, fields: doc } : { configured: true, exists: false, fields: {} };
    },
    setDocument: async ({ path, fields }) => { const k = String(path).replace(/^\/+/, ''); store.set(k, { ...(store.get(k) || {}), ...fields }); return { ok: true }; },
    deleteDocument: async ({ path }) => { store.delete(String(path).replace(/^\/+/, '')); return { ok: true }; }
  };
  const fetchImpl = async (url, init = {}) => {
    if (String(init.method || 'GET').toUpperCase() === 'DELETE') deleted.push(decodeURIComponent(String(url).split('/o/')[1].split('?')[0]));
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const failing = { recordModerationTakedownAudit: async () => { throw new Error('audit backend down'); } };

  const out = await resolveChatMediaReview({
    adminBridge: bridge,
    fetchImpl,
    bucket: 'huh-test.appspot.com',
    details: `chat=${CHAT};message=${MSG}`,
    decision: 'CONFIRMED',
    sellerUid: 'uidSeller1',
    ledger: failing,
    actorUid: 'admin_1'
  });
  assert.equal(out.applied, false, JSON.stringify(out));
  assert.equal(out.reason, 'TAKEDOWN_FAILED', 'the failure is reported, not swallowed');
  // The removal itself may already have deleted the bytes - that is the probe's documented
  // remove-then-record window, and the retry below closes it. What must not happen is the review
  // finishing: the clearance document stays, so the image is not sold again and the admin retries.
  assert.equal((await ledger.getAuditLogs({ action: 'MODERATION_CONTENT_TAKEN_DOWN' })).length, 0, 'nothing was recorded');

  // The retry with a working ledger completes the same review.
  const retry = await resolveChatMediaReview({
    adminBridge: bridge, fetchImpl, bucket: 'huh-test.appspot.com',
    details: `chat=${CHAT};message=${MSG}`, decision: 'CONFIRMED', sellerUid: 'uidSeller1',
    ledger, actorUid: 'admin_1'
  });
  assert.equal(retry.applied, true, JSON.stringify(retry));
  const rows = await ledger.getAuditLogs({ action: 'MODERATION_CONTENT_TAKEN_DOWN' });
  assert.equal(rows.length, 1, 'one row for the removal that happened');
});

test('a confirmation with no ledger refuses to remove anything', async () => {
  const docs = fixtures();
  const bridge = fakeBridge({ docs });
  const removed = [];
  const fetchImpl = async (url, opts = {}) => {
    removed.push(`${opts.method || 'GET'} ${String(url).split('?')[0]}`);
    return { ok: true, status: 204, text: async () => '', json: async () => ({}) };
  };
  const res = await resolveChatMediaReview({
    adminBridge: bridge,
    fetchImpl,
    bucket: BUCKET,
    details: `chat=${CHAT};message=m1`,
    decision: 'CONFIRMED',
    sellerUid: 'seller'
  });
  assert.equal(res.applied, false, JSON.stringify(res));
  assert.equal(res.reason, 'LEDGER_REQUIRED', 'the caller is told why, not given a removal');
  assert.deepEqual(removed, [], 'nothing was deleted');
  assert.equal(bridge.store.has(`private_chats/${CHAT}/protected/m1`), true, 'the payload is untouched');
  assert.equal(bridge.store.get(`private_chats/${CHAT}/messages/m1`)?.mediaRemovedByModeration, undefined, 'and the message is not tombstoned');
});
