// When delivery fails after a successful charge, the buyer's coins are gone and the image is not
// there. The route used to answer 502 with a sentence and nothing else, so the client kept the old
// balance on screen, isUnlocked stayed false, and the refund affordance (which needs isUnlocked)
// never appeared. These tests hold the two things that fix it: the 502 carries the numbers the
// ledger actually took, and the failure is recorded where a refund can read it without touching
// chargedStages - which the retry needs to stay free.
import test from 'node:test';
import { fetchServingBytes } from './helpers/paidMediaBytes.js';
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

function fixtures({ tiered, price = PRICE, chat = CHAT, buyer = 'buyerA' }) {
  const tierPaths = tiered
    ? Array.from({ length: STAGES }, (_, i) => `paid_media/${chat}/seller/m1_t${i + 1}.jpg`)
    : [];
  // One paid listing in one chat. The chat id is the buyer and the seller sorted and joined, so a
  // second buyer is a second chat with its own protected document and its own count.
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
  chats = [{ chat: CHAT, buyer: 'buyerA' }]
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
    return { delivered: true, mediaUri: `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/delivered_paid%2F${CHAT}%2Fm1${objectSuffix}.jpg?alt=media` };
  };
  const { server, getLedger } = createCallServer({
    env: {
      LIVEKIT_URL: 'wss://t.local',
      LIVEKIT_API_KEY: 'k',
      LIVEKIT_API_SECRET: 's-12345678901234567890',
      PAID_MEDIA_ENABLED: 'true'
    },
    tokenVerifier: async (t) => {
      const tokens = { 'u:seller': { uid: 'seller', name: 'S', email: 's@huh.app', isAdmin: false } };
      for (const c of chats) {
        tokens[`u:${c.buyer}`] = { uid: c.buyer, name: c.buyer, email: `${c.buyer}@huh.app`, isAdmin: false };
      }
      return tokens[t] || null;
    },
    firebaseAdminBridge: bridge,
    // The object-existence probe before the charge; the copy itself is the injected deliverer.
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
  const refund = () => fetch(`${base}/api/paid-media/refund`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer u:buyerA' },
    body: JSON.stringify({ chatId: CHAT, messageId: 'm1' })
  });
  const balance = async (uid) => (await ledger.ensureUser({ uid })).wallet.pointsBalance;
  // Whatever the signup state leaves the buyer with; the assertions are about the delta.
  const startBalance = await balance('buyerA');
  const close = () => new Promise((r) => server.close(r));
  return { bridge, deliveryCalls, unlock, refund, balance, startBalance, close, ledger };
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
    // And the seller's record goes back to zero: the sentence it drives is a claim about now, and a
    // delivery arrived. When the last failure was stays, because that is still true.
    const protectedDoc = s.bridge.store.get(`private_chats/${CHAT}/protected/m1`);
    assert.equal(protectedDoc.deliveryFailureCount, 0, 'a delivery arrived, so the seller is no longer told one failed');
    assert.equal(typeof protectedDoc.lastDeliveryFailureAtMs, 'number', 'when the last failure was is still true');
  } finally {
    await s.close();
  }
});

test('a delivery that arrives for one buyer does not clear another buyer\'s count', async () => {
  // Two chats, one seller, the same file in each. The count lives on the protected document, and
  // that document is per chat, so A's failure and B's delivery are two separate records. This pins
  // the boundary the clear has to respect: it may answer only for the chat it delivered in, and
  // A's unlock document - which is what the refund affordance reads - stays as the failure left it.
  const s = await setup({
    tiered: false,
    failCalls: [1],
    chats: [
      { chat: 'buyerA_seller', buyer: 'buyerA' },
      { chat: 'buyerB_seller', buyer: 'buyerB' }
    ]
  });
  try {
    const a = await s.unlock('buyerA', 'buyerA_seller');
    assert.equal(a.status, 502);
    const aProtectedPath = 'private_chats/buyerA_seller/protected/m1';
    assert.equal(s.bridge.store.get(aProtectedPath).deliveryFailureCount, 1,
      'A\'s delivery failed, so the seller is told one did');
    const aUnlockPath = 'private_chats/buyerA_seller/unlocks/m1_buyerA';
    const aUnlockBefore = { ...s.bridge.store.get(aUnlockPath) };
    const aBalanceBefore = await s.balance('buyerA');

    const b = await s.unlock('buyerB', 'buyerB_seller');
    assert.equal(b.status, 200, 'the other buyer\'s delivery arrives');

    assert.equal(s.bridge.store.get(aProtectedPath).deliveryFailureCount, 1,
      'the clear answered for the chat it delivered in, and A\'s record is a different document');
    // B's record never said a delivery failed, and the clear reads before it writes, so nothing was
    // written there at all. What matters is that it is not above zero, which is what the sentence
    // keys off.
    assert.ok(!(s.bridge.store.get('private_chats/buyerB_seller/protected/m1').deliveryFailureCount > 0),
      'B\'s own record never says a delivery failed');
    assert.deepEqual(s.bridge.store.get(aUnlockPath), aUnlockBefore,
      'A\'s unlock document is untouched: the refund affordance still reads the stage A is owed');
    assert.equal(await s.balance('buyerA'), aBalanceBefore, 'and A was not charged a second time');
  } finally {
    await s.close();
  }
});

test('a single-charge retry that delivers clears the seller count too', async () => {
  // The same clear on the other call site: the whole price in one entry, one failure, then a retry
  // that arrives. Without this the tiered path would be the only one that heals, and a seller of a
  // single-price image would read the sentence for ever.
  const s = await setup({ tiered: false, failCalls: [1] });
  try {
    const first = await s.unlock();
    assert.equal(first.status, 502);
    assert.equal(s.bridge.store.get(`private_chats/${CHAT}/protected/m1`).deliveryFailureCount, 1,
      'the failure is recorded against the seller while it is the current state');
    const second = await s.unlock();
    assert.equal(second.status, 200);
    const protectedDoc = s.bridge.store.get(`private_chats/${CHAT}/protected/m1`);
    assert.equal(protectedDoc.deliveryFailureCount, 0, 'the retry arrived, so the count is back to zero');
    assert.equal(await s.balance('buyerA'), s.startBalance - PRICE, 'and the retry did not charge twice');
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

test('a takedown after a partial refund tops the buyer up to the whole purchase, once', async () => {
  const s = await setup({ tiered: true, failCalls: [2] });
  try {
    assert.equal((await s.unlock()).status, 502);
    const first = await (await s.refund()).json();
    assert.equal(first.status, 'REFUNDED');
    assert.equal(first.refund.refundedCoins, stageTarget(2) - stageTarget(1), 'the stage that never arrived');
    assert.equal(await s.balance('buyerA'), s.startBalance - stageTarget(1));

    // The image is then taken down. The buyer already had one stage back, and the sweep must pay
    // the rest of the purchase rather than skip them as refunded.
    const queued = await s.ledger.queueTakedownRefundRequests({ messageId: 'm1', sellerUid: 'seller' });
    assert.equal(queued.createdCount, 1, 'a partly refunded buyer is still owed the rest');
    const requestId = queued.created[0].id;
    // The buyer's outlay was two stages: the rest of the purchase was never charged, so the target
    // is what they actually paid, not the price on the image.
    assert.equal(queued.created[0].coins, stageTarget(2), 'the request carries the cumulative target, not the delta');

    const decided = await s.ledger.decidePaidMediaRefund({ requestId, reviewerUid: 'admin_a', approve: true });
    assert.equal(decided.request.status, 'APPROVED');
    assert.equal(decided.refund.refundedCoins, stageTarget(1), 'the difference is what moves');
    assert.equal(await s.balance('buyerA'), s.startBalance, 'the whole purchase is back exactly once');

    // A second sweep finds nothing left to owe and pays nothing twice.
    const again = await s.ledger.queueTakedownRefundRequests({ messageId: 'm1', sellerUid: 'seller' });
    assert.equal(again.createdCount, 0);
    assert.equal(await s.balance('buyerA'), s.startBalance);
  } finally {
    await s.close();
  }
});

test('a refund whose purchase record cannot be read is answered as retryable and queues nothing', async () => {
  const s = await setup({ tiered: false, failCalls: [1] });
  try {
    assert.equal((await s.unlock()).status, 502);
    const paid = await s.balance('buyerA');
    // The message is gone, so the delivery counts as failed; the record that says what is owed
    // cannot be read at all.
    s.bridge.store.set(`private_chats/${CHAT}/messages/m1`, { ...s.bridge.store.get(`private_chats/${CHAT}/messages/m1`), deleted: true });
    const real = s.bridge.getDocument;
    let reads = 0;
    s.bridge.getDocument = async ({ path }) => {
      if (path.includes('/unlocks/')) {
        reads += 1;
        throw new Error('firestore unavailable');
      }
      return real({ path });
    };

    const res = await s.refund();
    const body = await res.json();
    assert.equal(res.status, 503, JSON.stringify(body));
    assert.equal(body.error, 'REFUND_RETRY_LATER');
    assert.equal(body.retryable, true);
    // The delivery check answers from the message marker before it reaches the record, so both
    // reads here are the record read and its single retry.
    assert.equal(reads, 2, 'the record read is retried once before the buyer is told to try again');
    assert.equal(await s.balance('buyerA'), paid, 'no guessed figure is paid out');
    const pending = await s.ledger.listPaidMediaRefundRequests('PENDING');
    assert.equal(pending.rows.length, 0, 'and no admin is asked to decide on a number nobody has');
  } finally {
    await s.close();
  }
});

test('a stage that took no coins is not recorded as owed', async () => {
  // Two coins over four stages: the second stage's target is the same as the first's, so its charge
  // is zero. A zero-coin stage that never arrives leaves the buyer out of pocket for nothing.
  const s = await setup({ tiered: true, failCalls: [2], price: 2 });
  try {
    const res = await s.unlock();
    assert.equal(res.status, 502);
    const unlockDoc = s.bridge.store.get(`private_chats/${CHAT}/unlocks/m1_buyerA`);
    assert.equal(unlockDoc?.undeliveredCoins ?? 0, 0, 'nothing is owed for a stage that took nothing');
    assert.deepEqual(unlockDoc?.undeliveredStages ?? [], []);
    // And the refund that follows is for the stage that did take coins, not for the free one.
    const body = await (await s.refund()).json();
    assert.notEqual(body.status, 'REFUNDED');
  } finally {
    await s.close();
  }
});

test('a buyer refunded for a missing stage is not refused the rest when the image is taken down', async () => {
  const s = await setup({ tiered: true, failCalls: [2] });
  try {
    assert.equal((await s.unlock()).status, 502);
    const first = await (await s.refund()).json();
    assert.equal(first.status, 'REFUNDED');
    assert.equal(await s.balance('buyerA'), s.startBalance - stageTarget(1));

    // The image is removed. The buyer asks again for the rest of what they are owed: a purchase
    // already inside the month's cap must not be refused the remainder as a second refund.
    const message = s.bridge.store.get(`private_chats/${CHAT}/messages/m1`);
    s.bridge.store.set(`private_chats/${CHAT}/messages/m1`, { ...message, mediaRemovedByModeration: true });
    const rest = await s.refund();
    const body = await rest.json();
    assert.equal(rest.status, 200, JSON.stringify(body));
    assert.equal(body.status, 'REFUNDED', JSON.stringify(body));
    assert.notEqual(body.reason, 'MONTHLY_LIMIT');
    assert.equal(body.refund.refundedCoins, stageTarget(1), 'the rest of the outlay, not the whole purchase again');
    assert.equal(await s.balance('buyerA'), s.startBalance, 'the buyer is whole');

    // And asking a third time pays nothing.
    const third = await (await s.refund()).json();
    assert.equal(third.status, 'ALREADY_REFUNDED');
    assert.equal(await s.balance('buyerA'), s.startBalance);
  } finally {
    await s.close();
  }
});

test('a refund whose delivery check cannot be read is answered as retryable and queues nothing', async () => {
  const s = await setup({ tiered: false, failCalls: [1] });
  try {
    assert.equal((await s.unlock()).status, 502);
    const paid = await s.balance('buyerA');
    const real = s.bridge.getDocument;
    s.bridge.getDocument = async ({ path }) => {
      if (path.includes('/messages/') || path.includes('/protected/')) throw new Error('firestore unavailable');
      return real({ path });
    };
    const res = await s.refund();
    const body = await res.json();
    assert.equal(res.status, 503, JSON.stringify(body));
    assert.equal(body.retryable, true);
    assert.equal(await s.balance('buyerA'), paid, 'no refund on a verdict nobody could read');
    const pending = await s.ledger.listPaidMediaRefundRequests('PENDING');
    assert.equal(pending.rows.length, 0, 'and nothing queued for an admin');
  } finally {
    await s.close();
  }
});

test('failed Firestore recovery write cannot lose a staged buyer refund', async () => {
  const s = await setup({ tiered: true, failCalls: [2] });
  const realSet = s.bridge.setDocument;
  s.bridge.setDocument = async (args) => {
    if (args.path.includes('/unlocks/') && args.fields.undeliveredCoins > 0) {
      throw new Error('synthetic Firestore recovery write outage');
    }
    return realSet(args);
  };
  try {
    assert.equal((await s.unlock()).status, 502);
    assert.equal(await s.balance('buyerA'), s.startBalance - stageTarget(2));
    const res = await s.refund();
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.status, 'REFUNDED');
    assert.equal(body.refund.refundedCoins, stageTarget(2) - stageTarget(1));
    assert.equal(await s.balance('buyerA'), s.startBalance - stageTarget(1));
    const retry = await (await s.refund()).json();
    assert.equal(retry.status, 'ALREADY_REFUNDED');
    assert.equal(await s.balance('buyerA'), s.startBalance - stageTarget(1), 'a refund retry leaves the delivered stage paid for');
  } finally {
    await s.close();
  }
});
