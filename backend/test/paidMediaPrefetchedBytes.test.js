// The delivery is handed the bytes the pre-charge check approved, and only those.
//
// #819 added that handover so the buyer gets the bytes that were validated rather than a second read
// of an object the seller can replace. The check also answers `{ checked: false }` when there is
// nothing to check - a video document, a path outside the seller's folder - and `{ checked: false,
// missing: true }` when the object vanished mid-request. Those answers are truthy and carry no
// bytes, and taking the handover on truthiness uploaded an undefined body as image/jpeg and reported
// a delivery that never happened: a charged unlock pointing at an empty object, four of them for a
// staged video.
//
// These cases run the real deliverer through the route. The video fixture stubs nothing, which is
// what the existing video tests do and why they could not see this: they inject their own
// deliverer, so the real one never runs for a video document.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { JPEG_1X1 } from './helpers/paidMediaBytes.js';
import { buildMinimalMp4 } from './helpers/paidMediaBytes.js';

const CHAT = 'buyerA_seller';
const BUCKET = 'bucket-1';
const MSG = 'm1';
const gatedUrl = `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/paid_media%2F${CHAT}%2Fseller%2F${MSG}.jpg?alt=media`;
const videoTier = (stage) => `paid_media/${CHAT}/seller/${MSG}_v${stage}.mp4`;
// A real container: the pre-charge check walks it, so a hand-made header that declares the wrong
// size would be refused before the charge and this case would be testing the refusal instead.
const MP4 = buildMinimalMp4();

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
    async getAccessTokenForScope() {
      return 'storage-token';
    }
  };
}

function videoFixtures() {
  return {
    [`private_chats/${CHAT}/protected/${MSG}`]: {
      senderId: 'seller',
      recipientId: 'buyerA',
      participantIds: ['buyerA', 'seller'],
      mediaKind: 'video',
      mediaUri: `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(videoTier(4))}?alt=media`,
      mediaStoragePath: videoTier(4),
      mediaTierPaths: [1, 2, 3, 4].map(videoTier),
      mediaDurationMs: 8000,
      mediaPriceCoins: 100
    },
    [`private_chats/${CHAT}/messages/${MSG}`]: {
      senderId: 'seller',
      recipientId: 'buyerA',
      participantIds: ['buyerA', 'seller'],
      hasPaidMedia: true,
      isUnlocked: false
    }
  };
}

function imageFixtures() {
  return {
    [`private_chats/${CHAT}/protected/${MSG}`]: {
      senderId: 'seller',
      recipientId: 'buyerA',
      participantIds: ['buyerA', 'seller'],
      mediaUri: gatedUrl,
      mediaStoragePath: `paid_media/${CHAT}/seller/${MSG}.jpg`,
      mediaPriceCoins: 100
    },
    [`private_chats/${CHAT}/messages/${MSG}`]: {
      senderId: 'seller',
      recipientId: 'buyerA',
      participantIds: ['buyerA', 'seller'],
      hasPaidMedia: true,
      isUnlocked: false
    }
  };
}

/** Every storage call the route and the real deliverer make, in order. */
function recordingFetch({ objectBytes, objectFor, objectStatus = 200, metaFor }) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    const href = String(url);
    const method = opts.method || 'GET';
    const call = { href, method, body: opts.body, headers: opts.headers || {} };
    calls.push(call);
    if (href.includes('/copyTo/')) return new Response('', { status: 200 });
    if (href.includes('uploadType=media')) return new Response('{}', { status: 200 });
    const objectPath = decodeURIComponent(href.split('/o/')[1].split('?')[0]);
    const bytes = objectFor ? objectFor(objectPath) : objectBytes;
    if (href.includes('alt=media')) {
      if (objectStatus !== 200) return new Response('', { status: objectStatus });
      // The gate reads a rendition's headers by range, so a range is answered with the bytes it
      // names and 206. Answering every read with the whole object would still be correct - the
      // reader slices at the offset - but it would not be the request the route makes.
      const range = /^bytes=(\d+)-(\d+)$/.exec(String((opts.headers || {}).Range || ''));
      if (range) {
        const at = Number(range[1]);
        if (at >= bytes.length) return new Response('', { status: 416 });
        const body = bytes.subarray(at, Number(range[2]) + 1);
        // A range server says where the bytes it sent start; the reader refuses a 206 that does not.
        return new Response(body, {
          status: 206,
          headers: { 'Content-Range': `bytes ${at}-${at + body.length - 1}/${bytes.length}` }
        });
      }
      return new Response(bytes, { status: 200 });
    }
    if (href.includes('/storage/v1/b/')) {
      // An object's real length unless the case says otherwise: the container walk is given this
      // number, so a fixture that reports a length its object does not have is a truncated upload.
      const meta = metaFor ? metaFor(objectPath) : { size: String(bytes.length), contentType: 'video/mp4', generation: '17' };
      return new Response(JSON.stringify(meta), { status: 200 });
    }
    return new Response('', { status: 200 });
  };
  return { fetchImpl, calls };
}

async function setup({ docs, fetchImpl, env = {} }) {
  const bridge = fakeBridge({ docs });
  const { server, getLedger } = createCallServer({
    env: {
      LIVEKIT_URL: 'wss://t.local',
      LIVEKIT_API_KEY: 'k',
      LIVEKIT_API_SECRET: 's-12345678901234567890',
      PAID_MEDIA_ENABLED: 'true',
      ...env
    },
    tokenVerifier: async (t) => ({
      'u:buyerA': { uid: 'buyerA', name: 'B', email: 'b@huh.app', isAdmin: false },
      'u:seller': { uid: 'seller', name: 'S', email: 's@huh.app', isAdmin: false }
    }[t] || null),
    firebaseAdminBridge: bridge,
    fetchImpl
  });
  const ledger = await getLedger();
  for (const uid of ['seller', 'buyerA']) {
    await ledger.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
    await ledger.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
  }
  await ledger.creditPlayPurchase({
    uid: 'buyerA', packageId: 'pkg', productId: 'ayer_coins_100', coinsCredited: 500, priceUsd: 1, purchaseToken: 'pt_buyerA'
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const unlock = (extra = {}) => fetch(`${base}/api/paid-media/unlock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer u:buyerA' },
    body: JSON.stringify({ chatId: CHAT, messageId: MSG, ...extra })
  });
  const balance = async (uid) => (await ledger.ensureUser({ uid })).wallet.pointsBalance;
  const close = () => new Promise((r) => server.close(r));
  return { bridge, unlock, balance, close };
}

test('a video unlock copies the seller object and never uploads an empty body', async () => {
  // No deliverer stub: the route's own deliverer runs, which is the path that broke.
  // `inspectVideoTiers` wants four objects that exist, are mp4, and grow stage by stage, and the
  // container walk is given each object's real length, so the fixture serves exactly that.
  const tierOf = (objectPath) => Number(objectPath.match(/_v(\d)\.mp4$/)?.[1] || 1);
  const { fetchImpl, calls } = recordingFetch({
    objectFor: (objectPath) => buildMinimalMp4({ mdatBytes: 64 + tierOf(objectPath) * 100 })
  });
  const s = await setup({
    docs: videoFixtures(),
    fetchImpl,
    env: { PAID_VIDEO_ENABLED: 'true' }
  });
  try {
    const start = await s.balance('buyerA');
    const res = await s.unlock({ stage: 1 });
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));

    const copies = calls.filter((c) => c.href.includes('/copyTo/'));
    const uploads = calls.filter((c) => c.href.includes('uploadType=media'));
    assert.equal(copies.length, 1, 'the rendition is copied, not re-uploaded');
    assert.ok(
      decodeURIComponent(copies[0].href).includes(videoTier(1)),
      'the copy is of the seller object for this stage'
    );
    assert.equal(uploads.length, 0, 'a video is never uploaded as an image');
    for (const c of uploads) {
      assert.notEqual(c.body, undefined, `no upload carries an undefined body: ${c.href}`);
      assert.notEqual(c.body, '', `no upload carries an empty body: ${c.href}`);
    }
    assert.equal(await s.balance('buyerA'), start - 25, 'the first stage of four was charged once');
  } finally {
    await s.close();
  }
});

test('an object that vanishes after the existence probe is not delivered from an empty handover', async () => {
  // The probe answers 200, the bytes read answers 404: the check returns `missing` with no bytes.
  // The delivery must read for itself and fail honestly rather than report a delivery of nothing.
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    const href = String(url);
    calls.push({ href, method: opts.method || 'GET', body: opts.body });
    if (href.includes('alt=media')) return new Response('', { status: 404 });
    if (href.includes('uploadType=media')) return new Response('{}', { status: 200 });
    return new Response('', { status: 200 });
  };
  const s = await setup({ docs: imageFixtures(), fetchImpl });
  try {
    const start = await s.balance('buyerA');
    const res = await s.unlock();
    const body = await res.json();
    assert.equal(res.status, 502, JSON.stringify(body));
    assert.equal(body.error, 'MEDIA_DELIVERY_FAILED');
    const reads = calls.filter((c) => c.href.includes('alt=media'));
    assert.equal(reads.length, 2, 'the check read once and the delivery read again for itself');
    assert.equal(calls.filter((c) => c.href.includes('uploadType=media')).length, 0, 'nothing was uploaded');
    const message = s.bridge.store.get(`private_chats/${CHAT}/messages/${MSG}`);
    assert.notEqual(message?.isUnlocked, true, 'the message is not marked unlocked');
  } finally {
    await s.close();
  }
});

test('an image unlock still uses the approved bytes and reads the object once', async () => {
  const { fetchImpl, calls } = recordingFetch({ objectBytes: JPEG_1X1, metaFor: () => ({ size: '100' }) });
  const s = await setup({ docs: imageFixtures(), fetchImpl });
  try {
    const start = await s.balance('buyerA');
    const res = await s.unlock();
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(s.bridge.store.get(`private_chats/${CHAT}/messages/${MSG}`).isUnlocked, true);
    const reads = calls.filter((c) => c.href.includes('alt=media'));
    assert.equal(reads.length, 1, 'one read of the seller object, not two');
    const uploads = calls.filter((c) => c.href.includes('uploadType=media'));
    assert.equal(uploads.length, 1, 'the rebuilt image is uploaded once');
    assert.ok(uploads[0].body && uploads[0].body.length > 0, 'and its body is the approved bytes');
    assert.equal(await s.balance('buyerA'), start - 100);
  } finally {
    await s.close();
  }
});
