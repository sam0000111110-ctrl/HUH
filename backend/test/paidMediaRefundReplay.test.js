// A refund the buyer asked for, and the same request arriving again because the answer was lost on
// the way back. Before this the second answer was 409 ALREADY_REFUNDED - the coins were back and the
// app said the refund failed. The answer now reports the refund that happened, with its amount.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { createCallServer } from '../src/server.js';

const PRICE = 200;

async function approve(store, uid) {
  await store.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
}

async function boughtStore() {
  const store = new MemoryLedgerStore({
    nowProvider: () => 1_750_000_000_000,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), FIRST_PURCHASE_BONUS_PERCENT: '0', RANK_GIFT_DISCOUNT_ENABLED: 'false', PAYOUT_SETTLEMENT_HOLD_HOURS: '0' }
  });
  for (const uid of ['seller', 'buyerA']) await approve(store, uid);
  await store.creditPlayPurchase({ uid: 'buyerA', packageId: 'pkg_x', productId: 'ayer_coins_100', coinsCredited: 1000, priceUsd: 1, purchaseToken: 'pt_buyerA' });
  await store.sendGiftAtomic({
    senderUid: 'buyerA', recipientUid: 'seller', giftId: 'media_m1', giftName: 'x', coinsCost: PRICE,
    idempotencyKey: 'unlock_m1_buyerA', allowMediaUnlock: true
  });
  return store;
}

const refundRows = (store) => store.ledger.filter((e) => e.uid === 'buyerA' && e.entryType === 'MEDIA_REFUND').length;

test('a refund asked for twice reports the refund that already happened, with the amount', async () => {
  const store = await boughtStore();
  const first = await store.requestPaidMediaRefund({ buyerUid: 'buyerA', messageId: 'm1', deliveryFailed: true });
  assert.equal(first.status, 'REFUNDED');
  assert.equal(refundRows(store), 1);

  const replay = await store.requestPaidMediaRefund({ buyerUid: 'buyerA', messageId: 'm1', deliveryFailed: true });
  assert.equal(replay.status, 'ALREADY_REFUNDED', 'not REFUSED: the money is back');
  assert.equal(replay.refundedCoins, PRICE, 'the answer carries what was refunded');
  assert.ok(replay.message.length > 0);
  assert.equal(refundRows(store), 1, 'and it did not refund again');
});

test('the replay reports what the ledger credited, which is nothing for a buyer whose takedown credit was skipped', async () => {
  const store = await boughtStore();
  store.users.get('buyerA').deletedAt = 1_749_000_000_000;
  await store.refundTakenDownPaidMedia({ messageId: 'm1' });
  assert.equal(refundRows(store), 0, 'a deleted buyer gets no credit row');

  const replay = await store.requestPaidMediaRefund({ buyerUid: 'buyerA', messageId: 'm1', deliveryFailed: true });
  assert.equal(replay.status, 'ALREADY_REFUNDED');
  assert.equal(replay.refundedCoins, 0, 'not the purchase price: nothing went back to this buyer');
});

test('the other refusals stay refusals', async () => {
  const store = await boughtStore();
  const nothing = await store.requestPaidMediaRefund({ buyerUid: 'buyerA', messageId: 'never_bought' });
  assert.equal(nothing.status, 'REFUSED');
  assert.equal(nothing.reason, 'NOTHING_TO_REFUND');
});

test('the route answers the replay with 200, not 409', async () => {
  const store = await boughtStore();
  const env = {
    LIVEKIT_URL: 'wss://t.local',
    LIVEKIT_API_KEY: 'k',
    LIVEKIT_API_SECRET: 's-12345678901234567890',
    PAID_MEDIA_ENABLED: 'true'
  };
  const { server } = createCallServer({
    env,
    ledger: store,
    tokenVerifier: async (t) => ({ 'u:buyerA': { uid: 'buyerA', name: 'B', email: 'b@huh.app', isAdmin: false } }[t] || null)
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = () => fetch(`${base}/api/paid-media/refund`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer u:buyerA' },
    body: JSON.stringify({ chatId: 'c1', messageId: 'm1' })
  });
  try {
    // The refund happened out of band (an admin decision or the takedown sweep); the route is asked
    // again for the same message.
    await store.requestPaidMediaRefund({ buyerUid: 'buyerA', messageId: 'm1', deliveryFailed: true });

    const res = await post();
    assert.equal(res.status, 200, 'a refund that already happened is not an error');
    const body = await res.json();
    assert.equal(body.status, 'ALREADY_REFUNDED');
    assert.equal(body.refundedCoins, PRICE);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
