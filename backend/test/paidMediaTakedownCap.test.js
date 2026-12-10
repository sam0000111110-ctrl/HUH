// Content the platform removed is refunded whatever else the buyer asked for this month.
//
// The monthly cap exists to stop a buyer farming refunds. A takedown is not the buyer's move: the
// platform removed the content, so the buyer is made whole for it even if they already used their
// one refund. Before this, the sweep answered MONTHLY_LIMIT and the buyer kept a charge for
// something that no longer exists.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

async function setup() {
  const store = new MemoryLedgerStore({
    nowProvider: () => 1_750_000_000_000,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), FIRST_PURCHASE_BONUS_PERCENT: '0', RANK_GIFT_DISCOUNT_ENABLED: 'false', PAYOUT_SETTLEMENT_HOLD_HOURS: '0' }
  });
  for (const uid of ['seller', 'buyer']) {
    await store.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
    await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
  }
  await store.creditPlayPurchase({ uid: 'buyer', packageId: 'p', productId: 'ayer_coins_100', coinsCredited: 500, priceUsd: 5, purchaseToken: 'pt_cap_1' });
  const unlock = (msg, price) => store.sendGiftAtomic({
    senderUid: 'buyer', recipientUid: 'seller', giftId: `media_${msg}`, giftName: 'x', coinsCost: price,
    idempotencyKey: `unlock_${msg}_buyer`, allowMediaUnlock: true
  });
  return { store, unlock, w: async (uid) => (await store.ensureUser({ uid })).wallet };
}

test('a takedown refund is paid even when the buyer already took a refund this month', async () => {
  const { store, unlock, w } = await setup();
  await unlock('m1', 100);
  await unlock('m2', 100);
  const first = await store.requestPaidMediaRefund({ buyerUid: 'buyer', messageId: 'm1', deliveryFailed: true });
  assert.equal(first.status, 'REFUNDED', 'the month has one buyer-initiated refund');
  const afterFirst = (await w('buyer')).pointsBalance;

  const sweep = await store.refundTakenDownPaidMedia({ messageId: 'm2', sellerUid: 'seller' });
  assert.equal(sweep.refunds.length, 1, JSON.stringify(sweep));
  assert.equal(sweep.skipped.length, 0);
  assert.equal(sweep.refunds[0].refundedCoins, 100);
  assert.equal((await w('buyer')).pointsBalance, afterFirst + 100, 'the buyer is made whole for the removed content');
});

test('a buyer who was already paid back is not owed anything', async () => {
  const { store, unlock, w } = await setup();
  await unlock('m3', 100);
  // Paid once already: the sweep for the same image cannot pay twice, and that has to be visible.
  await store.refundTakenDownPaidMedia({ messageId: 'm3', sellerUid: 'seller' });
  const paidBack = (await w('buyer')).pointsBalance;
  const again = await store.refundTakenDownPaidMedia({ messageId: 'm3', sellerUid: 'seller' });
  assert.equal(again.refunds.length, 0);
  // The skip is still reported, with its reason. What it must not do is call the purchase money the
  // platform still owes: this figure is what an admin reads before deciding to pay again, and it
  // counted every purchase that had already been refunded.
  assert.equal(again.skipped.length, 1, JSON.stringify(again));
  assert.equal(again.skipped[0].reason, 'ALREADY_REFUNDED');
  assert.equal(again.owed.length, 0);
  assert.equal(again.owedCoins, 0);
  assert.equal((await w('buyer')).pointsBalance, paidBack, 'nothing is paid twice');
});

test('a purchase with no seller behind it is still owed, and the figure says so', async () => {
  const { store, unlock } = await setup();
  await unlock('m4', 100);
  // Nothing can be clawed back from a seller that the purchase row does not name, so the buyer is
  // not paid - and that is money the platform still owes. The exclusion above must not swallow it.
  const row = store.ledger.find((e) => e.entryType === 'GIFT_SENT' && String(e.metadata?.giftId || '').includes('m4'));
  assert.ok(row, 'the purchase row exists');
  row.metadata.recipientUid = undefined;
  const sweep = await store.refundTakenDownPaidMedia({ messageId: 'm4' });
  assert.equal(sweep.refunds.length, 0);
  assert.equal(sweep.owed.length, 1, JSON.stringify(sweep));
  assert.equal(sweep.owed[0].buyerUid, 'buyer');
  assert.equal(sweep.owed[0].coins, 100);
  assert.equal(sweep.owed[0].reason, 'NOTHING_TO_REFUND');
  assert.equal(sweep.owedCoins, 100);
});
