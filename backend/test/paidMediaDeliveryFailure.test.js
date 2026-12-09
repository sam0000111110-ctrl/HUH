// When delivery fails after a successful charge, the buyer's coins are gone and the image is not
// there. The route used to answer 502 with a sentence and nothing else, so the client kept the old
// balance on screen, isUnlocked stayed false, and the refund affordance (which needs isUnlocked)
// never appeared. These tests hold the two things that fix it: the 502 carries the numbers the
// ledger actually took, and the failure is recorded where a refund can read it without touching
// chargedStages - which the retry needs to stay free.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';

const CHAT = 'buyerA_seller';
const BUCKET = 'bucket-1';
const PRICE = 100;
const STAGES = 4;
const stageTarget = (stage) => Math.round((PRICE * stage) / STAGES);
const gatedUrl = `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/paid_media%2F${CHAT}%2Fseller%2Fm1.jpg?alt=media`;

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

function fixtures({ tiered }) {
  const tierPaths = tiered
    ? Array.from({ length: STAGES }, (_, i) => `paid_media/${CHAT}/seller/m1_t${i + 1}.jpg`)
    : [];
  return {
    [`private_chats/${CHAT}/protected/m1`]: {
      senderId: 'seller',
      recipientId: 'buyerA',
      participantIds: ['buyerA', 'seller'],
      mediaUri: gatedUrl,
      mediaStoragePath: `paid_media/${CHAT}/seller/m1.jpg`,
      mediaPriceCoins: PRICE,
      ...(tiered ? { mediaTierPaths: tierPaths } : {})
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

async function setup({ tiered = false, failCalls = [] } = {}) {
  const bridge = fakeBridge({ docs: fixtures({ tiered }) });
  const deliveryCalls = [];
  const deliverer = async ({ objectSuffix }) => {
    deliveryCalls.push(objectSuffix || 'full');
    if (failCalls.includes(deliveryCalls.length)) {
      throw new Error('storage copy failed');
    }
    return { delivered: true, mediaUri: `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/delivered_paid%2F${CHAT}%2Fm1${objectSuffix}.jpg?alt=media` };
  };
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
    // The object-existence probe before the charge; the copy itself is the injected deliverer.
    fetchImpl: async () => new Response('', { status: 200 }),
    paidMediaDeliverer: deliverer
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
  const unlock = () => fetch(`${base}/api/paid-media/unlock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer u:buyerA' },
    body: JSON.stringify({ chatId: CHAT, messageId: 'm1' })
  });
  const refund = () => fetch(`${base}/api/paid-media/refund`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer u:buyerA' },
    body: JSON.stringify({ chatId: CHAT, messageId: 'm1' })
  });
  const balance = async (uid) => (await ledger.ensureUser({ uid })).wallet.pointsBalance;
  // Whatever the signup state leaves the buyer with; the assertions are about the delta.
  const startBalance = await balance('buyerA');
  const close = () => new Promise((r) => server.close(r));
  return { bridge, deliveryCalls, unlock, refund, balance, startBalance, close };
}

test('a staged delivery that fails reports the stage whose money moved, not the loop variable', async () => {
  const s = await setup({ tiered: true, failCalls: [2] });
  try {
    const res = await s.unlock();
    assert.equal(res.status, 502);
    const body = await res.json();
    assert.equal(body.error, 'MEDIA_DELIVERY_FAILED');
    // Two stages were charged: the first delivered, the second was charged and did not.
    assert.equal(body.chargedStages, 2);
    assert.equal(body.chargedTotal, stageTarget(2));
    assert.equal(body.priceCoins, PRICE);
    assert.equal(body.wallet.pointsBalance, s.startBalance - stageTarget(2), 'the response shows the balance the ledger holds');
    const message = s.bridge.store.get(`private_chats/${CHAT}/messages/m1`);
    assert.notEqual(message.isUnlocked, true, 'nothing is marked unlocked for a tier that never arrived');
    const unlockDoc = s.bridge.store.get(`private_chats/${CHAT}/unlocks/m1_buyerA`);
    assert.equal(unlockDoc.undeliveredStage, 2);
    // The stage's own coins, not the total charged through stage 2. Stage 1 was delivered, so it is
    // not owed back; recording the cumulative figure made the automatic refund pay for it twice.
    assert.equal(unlockDoc.undeliveredCoins, stageTarget(2) - stageTarget(1));
    assert.equal(await s.balance('buyerA'), s.startBalance - stageTarget(2));
  } finally {
    await s.close();
  }
});

test('a single-charge delivery that fails reports the whole charge', async () => {
  const s = await setup({ tiered: false, failCalls: [1] });
  try {
    const res = await s.unlock();
    assert.equal(res.status, 502);
    const body = await res.json();
    assert.equal(body.chargedStages, 0, 'this path has no stages');
    assert.equal(body.chargedTotal, PRICE);
    assert.equal(body.priceCoins, PRICE);
    assert.equal(body.wallet.pointsBalance, s.startBalance - PRICE);
    const unlockDoc = s.bridge.store.get(`private_chats/${CHAT}/unlocks/m1_buyerA`);
    assert.equal(unlockDoc.undeliveredCoins, PRICE);
    assert.equal(await s.balance('buyerA'), s.startBalance - PRICE);
  } finally {
    await s.close();
  }
});

test('a retry after a failed delivery delivers, does not charge twice, and clears the marker', async () => {
  const s = await setup({ tiered: true, failCalls: [1] });
  try {
    const first = await s.unlock();
    assert.equal(first.status, 502);
    assert.equal((await first.json()).chargedStages, 1);
    const second = await s.unlock();
    const body = await second.json();
    assert.equal(second.status, 200, JSON.stringify(body));
    assert.equal(body.unlocked, true);
    assert.equal(await s.balance('buyerA'), s.startBalance - PRICE, 'the retry charged only the stages that had not been paid for');
    assert.equal(s.bridge.store.get(`private_chats/${CHAT}/messages/m1`).isUnlocked, true);
    const unlockDoc = s.bridge.store.get(`private_chats/${CHAT}/unlocks/m1_buyerA`);
    assert.equal(unlockDoc.undeliveredCoins, 0, 'the marker is cleared once the stage arrived');
  } finally {
    await s.close();
  }
});

test('a buyer whose delivery failed gets the refund when they ask, without waiting for an admin', async () => {
  const s = await setup({ tiered: false, failCalls: [1] });
  try {
    assert.equal((await s.unlock()).status, 502);
    assert.equal(await s.balance('buyerA'), s.startBalance - PRICE);
    const res = await s.refund();
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'REFUNDED');
    assert.equal(body.reason, 'DELIVERY_FAILED');
    assert.equal(await s.balance('buyerA'), s.startBalance);
  } finally {
    await s.close();
  }
});

test('a failed delivery refunds nobody until the buyer asks', async () => {
  const s = await setup({ tiered: false, failCalls: [1] });
  try {
    assert.equal((await s.unlock()).status, 502);
    // Nothing moves on its own: an automatic refund followed by a successful retry would hand the
    // content out for free.
    assert.equal(await s.balance('buyerA'), s.startBalance - PRICE);
    // The marker is there for a refund to read, and nothing has acted on it.
    assert.equal(s.bridge.store.get(`private_chats/${CHAT}/unlocks/m1_buyerA`).undeliveredCoins, PRICE);
    assert.equal(s.bridge.store.get(`private_chats/${CHAT}/messages/m1`).isUnlocked, false);
  } finally {
    await s.close();
  }
});

test('a staged refund pays only the stage that never arrived', async () => {
  const s = await setup({ tiered: true, failCalls: [2] });
  try {
    assert.equal((await s.unlock()).status, 502);
    assert.equal(await s.balance('buyerA'), s.startBalance - stageTarget(2), 'two stages were charged');
    const res = await s.refund();
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'REFUNDED');
    assert.equal(body.reason, 'DELIVERY_FAILED');
    // Stage 1 arrived and stays paid for. The refund is stage 2's delta, not the cumulative
    // stageTarget(2) it used to be.
    assert.equal(body.refund.refundedCoins, stageTarget(2) - stageTarget(1));
    assert.equal(await s.balance('buyerA'), s.startBalance - stageTarget(1), 'the buyer keeps the stage they received and its price');
  } finally {
    await s.close();
  }
});

test('a stage that arrives on a retry stops being owed', async () => {
  const s = await setup({ tiered: true, failCalls: [2] });
  try {
    assert.equal((await s.unlock()).status, 502);
    const unlockDoc = () => s.bridge.store.get(`private_chats/${CHAT}/unlocks/m1_buyerA`);
    assert.equal(unlockDoc().undeliveredCoins, stageTarget(2) - stageTarget(1), 'stage 2 is owed after the failure');
    assert.deepEqual(unlockDoc().undeliveredStages, [2]);

    // The retry delivers stage 2 (and the rest), charging only the stages that were not paid for.
    const retry = await s.unlock();
    const body = await retry.json();
    assert.equal(retry.status, 200, JSON.stringify(body));
    assert.equal(unlockDoc().undeliveredCoins, 0, 'nothing is owed once the stage arrives');
    assert.deepEqual(unlockDoc().undeliveredStages, []);
    assert.equal(await s.balance('buyerA'), s.startBalance - PRICE);

    // And the refund affordance is gone: nothing failed to deliver, so no automatic refund.
    const res = await s.refund();
    const refundBody = await res.json();
    assert.notEqual(refundBody.reason, 'DELIVERY_FAILED');
    assert.equal(await s.balance('buyerA'), s.startBalance - PRICE, 'a delivered purchase is not refunded as a failed delivery');
  } finally {
    await s.close();
  }
});
