// A refund comes back in the currency it went out in.
//
// The ledger already splits a purchase by what funded it: free coins become non-withdrawable
// earnings for the seller, paid coins become withdrawable ones, and the seller clawback follows
// that split. The buyer's side did not: the refund credited points_balance and left the free pool
// alone, so ten free coins spent on a paid image came back as ten coins the buyer could gift on to
// a host and cash out. This is the sequence that proves it, kept as a test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, DAILY_BONUS_COINS } from '../src/ledgerStore.js';

async function approve(store, uid) {
  await store.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
}

async function setup() {
  const clock = { now: 1_750_000_000_000 };
  const store = new MemoryLedgerStore({
    nowProvider: () => clock.now,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), FIRST_PURCHASE_BONUS_PERCENT: '0', RANK_GIFT_DISCOUNT_ENABLED: 'false', PAYOUT_SETTLEMENT_HOLD_HOURS: '0' }
  });
  for (const uid of ['seller', 'buyer', 'host']) await approve(store, uid);
  let n = 0;
  const fund = (uid, coins) => store.creditPlayPurchase({ uid, packageId: 'pkg_x', productId: 'ayer_coins_100', coinsCredited: coins, priceUsd: 1, purchaseToken: `pt_${uid}_${n++}` });
  const unlock = (buyer, msg, price) => store.sendGiftAtomic({
    senderUid: buyer, recipientUid: 'seller', giftId: `media_${msg}`, giftName: 'x', coinsCost: price,
    idempotencyKey: `unlock_${msg}_${buyer}`, allowMediaUnlock: true
  });
  const w = async (uid) => (await store.ensureUser({ uid })).wallet;
  return { store, fund, unlock, w };
}

test('a refund of free coins comes back as free coins, not as money the buyer can cash out', async () => {
  const { store, unlock, w } = await setup();
  await store.claimDailyBonus({ uid: 'buyer', deviceId: 'd1' });
  const afterBonus = await w('buyer');
  assert.equal(afterBonus.freeCoinsRemaining, DAILY_BONUS_COINS);

  await unlock('buyer', 'm1', DAILY_BONUS_COINS);
  const afterBuy = await w('buyer');
  assert.equal(afterBuy.pointsBalance, 0);
  assert.equal(afterBuy.freeCoinsRemaining, 0, 'the purchase spent the free pool');

  const refund = await store.requestPaidMediaRefund({ buyerUid: 'buyer', messageId: 'm1', deliveryFailed: true });
  assert.equal(refund.status, 'REFUNDED', JSON.stringify(refund));

  const after = await w('buyer');
  assert.equal(after.pointsBalance, afterBonus.pointsBalance, 'the balance is made whole');
  assert.equal(after.freeCoinsRemaining, afterBonus.freeCoinsRemaining, 'and the free pool is restored with it');

  // The coins the buyer got back are still free coins, so gifting them on cannot become cash.
  await store.sendGiftAtomic({ senderUid: 'buyer', recipientUid: 'host', giftId: 'gift_rose', giftName: 'rose', coinsCost: 5, idempotencyKey: 'g1' });
  const host = await w('host');
  assert.ok(host.hostEarningsCoins > 0, 'the gift still earned the host something');
  assert.equal(host.hostEarningsWithdrawableCoins || 0, 0, 'a refunded free coin never turns into withdrawable earnings');
});

test('a mixed purchase restores the free part to the pool and the paid part to spendable points', async () => {
  const { store, fund, unlock, w } = await setup();
  await store.claimDailyBonus({ uid: 'buyer', deviceId: 'd1' });
  await fund('buyer', 20);
  const before = await w('buyer');
  assert.equal(before.pointsBalance, DAILY_BONUS_COINS + 20);
  assert.equal(before.freeCoinsRemaining, DAILY_BONUS_COINS);

  // 15 coins: the free pool covers 10 of them and paid coins cover the other 5.
  await unlock('buyer', 'm1', 15);
  const afterBuy = await w('buyer');
  assert.equal(afterBuy.freeCoinsRemaining, 0);
  assert.equal(afterBuy.pointsBalance, 15);

  const refund = await store.requestPaidMediaRefund({ buyerUid: 'buyer', messageId: 'm1', deliveryFailed: true });
  assert.equal(refund.status, 'REFUNDED', JSON.stringify(refund));
  const after = await w('buyer');
  assert.equal(after.pointsBalance, before.pointsBalance);
  assert.equal(after.freeCoinsRemaining, DAILY_BONUS_COINS, 'only the free part returns to the free pool');

  const entry = store.ledger.find((e) => e.entryType === 'MEDIA_REFUND' && e.uid === 'buyer');
  assert.equal(entry.metadata.freePart, 10);
  assert.equal(entry.metadata.paidPart, 5);
});
