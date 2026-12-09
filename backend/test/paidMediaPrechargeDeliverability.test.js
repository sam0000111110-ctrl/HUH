// A buyer must never pay for an object the delivery step would refuse.
//
// The delivery step rebuilds an image from the bytes it fetched and refuses what it cannot rebuild
// (MEDIA_NOT_DELIVERABLE). That refusal used to arrive after the charge, so the buyer's coins moved
// for bytes nobody would hand over and the only way back was a refund. These cases hold the check
// where the charge can still be refused: the same resolver, the same fetch and the same normaliser
// the delivery step uses, run before any coin moves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { normaliseChatImage } from '../src/imageNormalise.js';
import { JPEG_1X1, TRUNCATED_JPEG } from './helpers/paidMediaBytes.js';

const CHAT = 'buyerA_seller';
const BUCKET = 'bucket-1';
const PRICE = 100;
const STAGES = 4;
const stageTarget = (stage) => Math.round((PRICE * stage) / STAGES);
const gatedUrl = `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/paid_media%2F${CHAT}%2Fseller%2Fm1.jpg?alt=media`;
const tierPath = (stage) => `paid_media/${CHAT}/seller/m1_t${stage}.jpg`;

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

function fixtures({ tiered = false } = {}) {
  return {
    [`private_chats/${CHAT}/protected/m1`]: {
      senderId: 'seller',
      recipientId: 'buyerA',
      participantIds: ['buyerA', 'seller'],
      mediaUri: gatedUrl,
      mediaStoragePath: `paid_media/${CHAT}/seller/m1.jpg`,
      mediaPriceCoins: PRICE,
      ...(tiered ? { mediaTierPaths: Array.from({ length: STAGES }, (_, i) => tierPath(i + 1)) } : {})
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

/**
 * A fetch that serves each object's bytes. `bytesFor(objectPath)` returns a Buffer, or a status
 * number to fail that read with. Everything that is not a bytes read answers an empty 200.
 */
function fetchServing(bytesFor) {
  return async (url) => {
    const href = String(url);
    if (href.includes('alt=media')) {
      const objectPath = decodeURIComponent(href.split('/o/')[1].split('?')[0]);
      const bytes = bytesFor(objectPath);
      if (typeof bytes === 'number') return new Response('', { status: bytes });
      return new Response(bytes, { status: 200 });
    }
    return new Response('', { status: 200 });
  };
}

async function setup({ tiered = false, bytesFor = () => JPEG_1X1 } = {}) {
  const bridge = fakeBridge({ docs: fixtures({ tiered }) });
  const { server, getLedger } = createCallServer({
    env: {
      LIVEKIT_URL: 'wss://t.local',
      LIVEKIT_API_KEY: 'k',
      LIVEKIT_API_SECRET: 's-12345678901234567890',
      PAID_MEDIA_ENABLED: 'true'
    },
    tokenVerifier: async (t) => ({
      'u:buyerA': { uid: 'buyerA', name: 'B', email: 'b@huh.app', isAdmin: false },
      'u:seller': { uid: 'seller', name: 'S', email: 's@huh.app', isAdmin: false }
    }[t] || null),
    firebaseAdminBridge: bridge,
    fetchImpl: fetchServing(bytesFor)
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
    body: JSON.stringify({ chatId: CHAT, messageId: 'm1', ...extra })
  });
  const balance = async (uid) => (await ledger.ensureUser({ uid })).wallet.pointsBalance;
  const purchases = () => ledger.ledger.filter((e) => e.uid === 'buyerA' && e.entryType === 'GIFT_SENT').length;
  const startBalance = await balance('buyerA');
  const close = () => new Promise((r) => server.close(r));
  return { bridge, unlock, balance, purchases, startBalance, close };
}

test('a stage-less reveal stops at the first tier the delivery step cannot rebuild, and reports the stages that arrived', async () => {
  // Stage 2's object is a JPEG the normaliser refuses: the start-of-image marker and nothing else.
  // A stage-less request walks the stages in order, so this one delivers and charges stage 1 and
  // stops at stage 2. Before the check existed it charged through stage 2 and failed at delivery.
  //
  // It answers 200, not 422. The app shows the failure notice for any non-2xx, so a refusal after a
  // stage was paid and delivered would tell the buyer the unlock failed while the tier they paid for
  // is open in front of them. The body carries the state that is true: what was charged, and which
  // stage was refused and why.
  const s = await setup({
    tiered: true,
    bytesFor: (objectPath) => (objectPath.endsWith('m1_t2.jpg') ? TRUNCATED_JPEG : JPEG_1X1)
  });
  try {
    const res = await s.unlock();
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.chargedStages, 1, 'the stage that arrived is reported as paid');
    assert.equal(body.chargedTotal, stageTarget(1));
    assert.equal(body.unlocked, false);
    assert.equal(body.refusedStage, 2, 'the answer names the stage that would not deliver');
    // The reason is the normaliser's own, not a second vocabulary invented here.
    assert.equal(body.refusedReason, normaliseChatImage(TRUNCATED_JPEG).code);
    assert.equal(await s.balance('buyerA'), s.startBalance - stageTarget(1), 'only the stage that arrived was charged');
    assert.equal(s.purchases(), 1, 'one charge entry, for the stage that was delivered');
    assert.notEqual(s.bridge.store.get(`private_chats/${CHAT}/messages/m1`).isUnlocked, true);
  } finally {
    await s.close();
  }
});

test('a tier the delivery step cannot rebuild is refused before its own charge', async () => {
  // Pay stage 1 against a healthy object, then damage tier 2 and ask for stage 2: the refusal lands
  // before that stage's charge, so the buyer's balance does not move and no purchase is written.
  let bytesFor = () => JPEG_1X1;
  const s = await setup({ tiered: true, bytesFor: (objectPath) => bytesFor(objectPath) });
  try {
    const first = await s.unlock({ stage: 1 });
    assert.equal(first.status, 200, JSON.stringify(await first.clone().json()));
    const afterFirst = await s.balance('buyerA');
    assert.equal(afterFirst, s.startBalance - stageTarget(1));
    assert.equal(s.purchases(), 1);

    bytesFor = (objectPath) => (objectPath.endsWith('m1_t2.jpg') ? TRUNCATED_JPEG : JPEG_1X1);
    const second = await s.unlock({ stage: 2 });
    const body = await second.json();
    assert.equal(second.status, 422, JSON.stringify(body));
    assert.equal(body.stage, 2);
    assert.equal(body.reason, normaliseChatImage(TRUNCATED_JPEG).code);
    assert.equal(await s.balance('buyerA'), afterFirst, 'stage 2 charged nothing');
    assert.equal(s.purchases(), 1, 'still only the one purchase that was delivered');
  } finally {
    await s.close();
  }
});

test('the same object delivers when the normaliser accepts it', async () => {
  const s = await setup({ tiered: true });
  try {
    const res = await s.unlock();
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.unlocked, true);
    assert.equal(await s.balance('buyerA'), s.startBalance - PRICE, 'the whole price was charged for a deliverable object');
    assert.equal(s.purchases(), STAGES, 'one charge per stage');
  } finally {
    await s.close();
  }
});

test('an object that is not an image at all is refused before the charge', async () => {
  const notAnImage = Buffer.from('this is not an image', 'utf8');
  const s = await setup({ bytesFor: () => notAnImage });
  try {
    const res = await s.unlock();
    const body = await res.json();
    assert.equal(res.status, 422, JSON.stringify(body));
    assert.equal(body.error, 'MEDIA_NOT_DELIVERABLE');
    assert.equal(body.reason, normaliseChatImage(notAnImage).code);
    assert.equal(await s.balance('buyerA'), s.startBalance);
    assert.equal(s.purchases(), 0);
  } finally {
    await s.close();
  }
});

test('an object that cannot be read at all is retryable and charges nothing', async () => {
  const s = await setup({ bytesFor: () => 500 });
  try {
    const res = await s.unlock();
    const body = await res.json();
    assert.equal(res.status, 502, JSON.stringify(body));
    assert.equal(body.error, 'MEDIA_DELIVERY_UNAVAILABLE');
    assert.equal(body.retryable, true);
    assert.equal(await s.balance('buyerA'), s.startBalance, 'a read failure is not a purchase');
    assert.equal(s.purchases(), 0);
  } finally {
    await s.close();
  }
});
