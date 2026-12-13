// A buyer whose coins moved for a stage that never arrived sees a refund action on the message.
// That action used to be remembered only in the session that watched the failure, so closing the
// app took away the one visible way to ask for the money while the charge stayed on the ledger.
// These tests hold the read that rebuilds it after a restart: it answers for the caller's own
// purchases, it lists only money that is still owed, and it moves nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchServingBytes } from './helpers/paidMediaBytes.js';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const CHAT = 'buyerA_seller';
const BUCKET = 'bucket-1';
const PRICE = 100;
const STAGES = 4;
const stageTarget = (stage) => Math.round((PRICE * stage) / STAGES);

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

function fixtures({ tiered, price = PRICE, chat = CHAT, buyer = 'buyerA' }) {
  const tierPaths = tiered
    ? Array.from({ length: STAGES }, (_, i) => `paid_media/${chat}/seller/m1_t${i + 1}.jpg`)
    : [];
  const mediaUri = `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/paid_media%2F${chat}%2Fseller%2Fm1.jpg?alt=media`;
  return {
    [`private_chats/${chat}/protected/m1`]: {
      senderId: 'seller',
      recipientId: buyer,
      participantIds: [buyer, 'seller'],
      mediaUri,
      mediaStoragePath: `paid_media/${chat}/seller/m1.jpg`,
      mediaPriceCoins: price,
      ...(tiered ? { mediaTierPaths: tierPaths } : {})
    },
    [`private_chats/${chat}/messages/m1`]: {
      senderId: 'seller',
      recipientId: buyer,
      participantIds: [buyer, 'seller'],
      hasPaidMedia: true,
      isUnlocked: false
    }
  };
}

async function setup({
  tiered = false,
  failCalls = [],
  price = PRICE,
  chats = [{ chat: CHAT, buyer: 'buyerA' }],
  env = {}
} = {}) {
  const docs = {};
  for (const c of chats) Object.assign(docs, fixtures({ tiered, price, chat: c.chat, buyer: c.buyer }));
  const bridge = fakeBridge({ docs });
  const deliveryCalls = [];
  const deliverer = async ({ objectSuffix }) => {
    deliveryCalls.push(objectSuffix || 'full');
    if (failCalls.includes(deliveryCalls.length)) {
      throw new Error('storage copy failed');
    }
    return { delivered: true, mediaUri: `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/delivered_paid%2F${objectSuffix}.jpg?alt=media` };
  };
  const { server, getLedger } = createCallServer({
    env: {
      LIVEKIT_URL: 'wss://t.local',
      LIVEKIT_API_KEY: 'k',
      LIVEKIT_API_SECRET: 's-12345678901234567890',
      PAID_MEDIA_ENABLED: 'true',
      ...env
    },
    tokenVerifier: async (t) => {
      const tokens = { 'u:seller': { uid: 'seller', name: 'S', email: 's@huh.app', isAdmin: false } };
      for (const c of chats) {
        tokens[`u:${c.buyer}`] = { uid: c.buyer, name: c.buyer, email: `${c.buyer}@huh.app`, isAdmin: false };
      }
      return tokens[t] || null;
    },
    firebaseAdminBridge: bridge,
    fetchImpl: fetchServingBytes(),
    paidMediaDeliverer: deliverer
  });
  const ledger = await getLedger();
  for (const uid of ['seller', ...chats.map((c) => c.buyer)]) {
    await ledger.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
    await ledger.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
  }
  for (const c of chats) {
    await ledger.creditPlayPurchase({
      uid: c.buyer, packageId: 'pkg', productId: 'ayer_coins_100', coinsCredited: 500, priceUsd: 1, purchaseToken: `pt_${c.buyer}`
    });
  }
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const unlock = (uid = 'buyerA', chatId = CHAT) => fetch(`${base}/api/paid-media/unlock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer u:${uid}` },
    body: JSON.stringify({ chatId, messageId: 'm1' })
  });
  const refund = (uid = 'buyerA', chatId = CHAT) => fetch(`${base}/api/paid-media/refund`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer u:${uid}` },
    body: JSON.stringify({ chatId, messageId: 'm1' })
  });
  // The read a restarted app makes: no body, no state from the session that saw the failure.
  const recovery = async (uid = 'buyerA') => {
    const res = await fetch(`${base}/api/paid-media/recovery`, {
      headers: { Authorization: `Bearer u:${uid}` }
    });
    return { status: res.status, body: await res.json() };
  };
  const balance = async (uid) => (await ledger.ensureUser({ uid })).wallet.pointsBalance;
  const startBalance = await balance('buyerA');
  const close = () => new Promise((r) => server.close(r));
  return { bridge, deliveryCalls, unlock, refund, recovery, balance, startBalance, close, ledger };
}

/** What the app shows an action for: the answer says money is still owed on it. */
const owed = ({ body }) => body.purchases
  .filter((p) => !p.refunded && p.undeliveredCoins > 0)
  .map((p) => ({ chatId: p.chatId, messageId: p.messageId, undeliveredCoins: p.undeliveredCoins }));

test('a charged stage that never arrived is listed after a restart, with the money it took', async () => {
  const s = await setup({ tiered: true, failCalls: [2] });
  try {
    assert.equal((await s.unlock()).status, 502);
    const { status, body } = await s.recovery();
    assert.equal(status, 200);
    assert.deepEqual(body.purchases, [{
      chatId: CHAT,
      messageId: 'm1',
      // Stage 1 arrived and stays paid for; the debt is stage 2's own coins.
      undeliveredCoins: stageTarget(2) - stageTarget(1),
      refunded: false
    }]);
  } finally {
    await s.close();
  }
});

test('a single-charge delivery that failed is listed with the whole price', async () => {
  const s = await setup({ tiered: false, failCalls: [1] });
  try {
    assert.equal((await s.unlock()).status, 502);
    assert.deepEqual(owed(await s.recovery()), [{ chatId: CHAT, messageId: 'm1', undeliveredCoins: PRICE }]);
  } finally {
    await s.close();
  }
});

test('the read answers for the caller only, never for another buyer', async () => {
  // Two buyers, one seller, one chat each. Both are charged and both deliveries fail, so the only
  // thing separating the two answers is whose rows the read is allowed to see.
  const s = await setup({
    tiered: false,
    failCalls: [1, 2],
    chats: [
      { chat: 'buyerA_seller', buyer: 'buyerA' },
      { chat: 'buyerB_seller', buyer: 'buyerB' }
    ]
  });
  try {
    assert.equal((await s.unlock('buyerA', 'buyerA_seller')).status, 502);
    assert.equal((await s.unlock('buyerB', 'buyerB_seller')).status, 502);

    const a = await s.recovery('buyerA');
    assert.deepEqual(owed(a), [{ chatId: 'buyerA_seller', messageId: 'm1', undeliveredCoins: PRICE }],
      'A sees their own purchase and nothing else');

    const b = await s.recovery('buyerB');
    assert.deepEqual(owed(b), [{ chatId: 'buyerB_seller', messageId: 'm1', undeliveredCoins: PRICE }],
      'B sees their own purchase and nothing else');

    const chatsInA = a.body.purchases.map((p) => p.chatId);
    assert.ok(!chatsInA.includes('buyerB_seller'), 'another buyer\'s chat is not in the answer at all');
  } finally {
    await s.close();
  }
});

test('a purchase whose stage arrived on a retry answers with nothing owed', async () => {
  const s = await setup({ tiered: true, failCalls: [1] });
  try {
    assert.equal((await s.unlock()).status, 502);
    assert.deepEqual(owed(await s.recovery()), [{ chatId: CHAT, messageId: 'm1', undeliveredCoins: stageTarget(1) }],
      'the failure is owed while it is the state');
    const retry = await s.unlock();
    assert.equal(retry.status, 200, await retry.text());
    assert.deepEqual(owed(await s.recovery()), [],
      'the stage arrived, so the answer says nothing is owed and the app drops the action');
  } finally {
    await s.close();
  }
});

test('a purchase that arrived is answered with nothing owed, not with a debt', async () => {
  const s = await setup({ tiered: false });
  try {
    const ok = await s.unlock();
    assert.equal(ok.status, 200);
    const { body } = await s.recovery();
    assert.deepEqual(owed({ body }), [], 'the content arrived, so there is nothing to claim');
    // Answered rather than omitted, so a record left over from an earlier failure is dropped.
    assert.deepEqual(body.purchases, [{ chatId: CHAT, messageId: 'm1', undeliveredCoins: 0, refunded: false }]);
  } finally {
    await s.close();
  }
});

test('a purchase already refunded answers as settled, so the app drops the action', async () => {
  const s = await setup({ tiered: false, failCalls: [1] });
  try {
    assert.equal((await s.unlock()).status, 502);
    assert.equal(owed(await s.recovery()).length, 1);
    const refunded = await s.refund();
    assert.equal(refunded.status, 200);
    assert.equal((await refunded.json()).status, 'REFUNDED');
    const after = await s.recovery();
    assert.deepEqual(after.body.purchases, [{ chatId: CHAT, messageId: 'm1', undeliveredCoins: 0, refunded: true }],
      'the money is back, and the answer says so instead of going quiet');
    assert.deepEqual(owed(after), [], 'nothing is owed, so the app must not offer the request again');
    assert.equal(await s.balance('buyerA'), s.startBalance);
  } finally {
    await s.close();
  }
});

test('reading the debt moves no money and does not spend the refund', async () => {
  const s = await setup({ tiered: false, failCalls: [1] });
  try {
    assert.equal((await s.unlock()).status, 502);
    const charged = await s.balance('buyerA');
    assert.equal(charged, s.startBalance - PRICE);
    for (let i = 0; i < 3; i += 1) {
      assert.equal(owed(await s.recovery()).length, 1);
    }
    assert.equal(await s.balance('buyerA'), charged, 'three reads and the balance is where the charge left it');
    // The refund the read pointed at is still there to take, and still pays.
    const refunded = await s.refund();
    assert.equal(refunded.status, 200);
    const body = await refunded.json();
    assert.equal(body.status, 'REFUNDED');
    assert.equal(await s.balance('buyerA'), s.startBalance);
  } finally {
    await s.close();
  }
});

test('with paid media off the read refuses instead of answering', async () => {
  const s = await setup({ tiered: false, env: { PAID_MEDIA_ENABLED: 'false' } });
  try {
    const { status, body } = await s.recovery();
    assert.equal(status, 503);
    assert.equal(body.error, 'FEATURE_DISABLED');
  } finally {
    await s.close();
  }
});

// ---------------------------------------------------------------------------------------------
// The store's own contract, without the route: what counts as a purchase, whose rows are read,
// and the order the newest-first cap relies on.
// ---------------------------------------------------------------------------------------------

async function memoryStore() {
  const store = new MemoryLedgerStore({
    nowProvider: () => 1_750_000_000_000,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), FIRST_PURCHASE_BONUS_PERCENT: '0', RANK_GIFT_DISCOUNT_ENABLED: 'false' }
  });
  for (const uid of ['seller', 'buyerA', 'buyerB']) {
    await store.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
    await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
    await store.creditPlayPurchase({ uid, packageId: 'pkg', productId: 'ayer_coins_100', coinsCredited: 500, priceUsd: 1, purchaseToken: `pt_${uid}` });
  }
  const unlock = (buyer, msg, price) => store.sendGiftAtomic({
    senderUid: buyer, recipientUid: 'seller', giftId: `media_${msg}`, giftName: 'x', coinsCost: price,
    idempotencyKey: `unlock_${msg}_${buyer}`, allowMediaUnlock: true, mediaRecovery: { chatId: `${buyer}_seller`, messageId: msg, stage: 0 }
  });
  return { store, unlock };
}

test('the store lists the buyer\'s own media charges, newest first, and no plain gift', async () => {
  const { store, unlock } = await memoryStore();
  await unlock('buyerA', 'm1', 40);
  await unlock('buyerA', 'm2', 70);
  await unlock('buyerB', 'm9', 30);
  // A gift that is not a paid-media unlock carries no recovery provenance and is not a purchase.
  await store.sendGiftAtomic({ senderUid: 'buyerA', recipientUid: 'seller', giftId: 'gift_rose', idempotencyKey: 'gift_1' });

  const a = await store.paidMediaChargedPurchases({ buyerUid: 'buyerA' });
  assert.deepEqual(a.map((p) => p.messageId), ['m2', 'm1'], 'newest first, and the plain gift is not a purchase');
  assert.deepEqual(a[0].charges, [{ stage: 0, coins: 70 }]);
  assert.equal(a[0].refunded, false);

  const b = await store.paidMediaChargedPurchases({ buyerUid: 'buyerB' });
  assert.deepEqual(b.map((p) => p.messageId), ['m9'], 'one buyer\'s answer never carries another buyer\'s purchase');

  const one = await store.paidMediaChargedPurchases({ buyerUid: 'buyerA', limit: 1 });
  assert.deepEqual(one.map((p) => p.messageId), ['m2'], 'the cap keeps the newest');
});

test('the store marks a purchase refunded once its money went back', async () => {
  const { store, unlock } = await memoryStore();
  await unlock('buyerA', 'm1', 40);
  assert.equal((await store.paidMediaChargedPurchases({ buyerUid: 'buyerA' }))[0].refunded, false);
  const result = await store.requestPaidMediaRefund({ buyerUid: 'buyerA', messageId: 'm1', deliveryFailed: true, recoveryTargetCoins: 40 });
  assert.equal(result.status, 'REFUNDED');
  assert.equal((await store.paidMediaChargedPurchases({ buyerUid: 'buyerA' }))[0].refunded, true,
    'the read sees the refund the ledger holds, so the app cannot offer the request twice');
});
