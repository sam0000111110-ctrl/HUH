// A refund reaches the host's reserved payout instead of the platform's pocket.
//
// A payout request moves the coins out of the earnings buckets into reservedPayoutCoins. A refund
// that lands after that found an empty bucket, so the platform absorbed it while the host was paid in
// full, and one person holding a buyer account and a host account could drive it. A reservation is
// not money in hand: it pays the refund, the request shrinks, and a request that falls below the
// payout minimum is rejected with its remainder returned to earnings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, MIN_PAYOUT_COINS } from '../src/ledgerStore.js';

async function setup() {
  const clock = { now: 1_750_000_000_000 };
  const store = new MemoryLedgerStore({
    nowProvider: () => clock.now,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), FIRST_PURCHASE_BONUS_PERCENT: '0', RANK_GIFT_DISCOUNT_ENABLED: 'false', PAYOUT_SETTLEMENT_HOLD_HOURS: '0' }
  });
  for (const uid of ['seller', 'buyer']) {
    await store.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
    await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
  }
  store._ensureUserSync({ uid: 'seller' }).user.isHost = true;
  await store.creditPlayPurchase({ uid: 'buyer', packageId: 'p', productId: 'ayer_coins_100', coinsCredited: 5000, priceUsd: 20, purchaseToken: 'pt_res_1' });
  let n = 0;
  const unlock = (msg, price) => store.sendGiftAtomic({
    senderUid: 'buyer', recipientUid: 'seller', giftId: `media_${msg}`, giftName: 'x', coinsCost: price,
    idempotencyKey: `unlock_${msg}_buyer_${n++}`, allowMediaUnlock: true
  });
  const request = (coins) => store.createPayoutRequest({
    uid: 'seller', amountCoins: coins, bankAccountHolder: 'H', bankName: 'B', ibanOrAccount: 'EG123456789012345678901234'
  });
  const w = async (uid) => (await store.ensureUser({ uid })).wallet;
  return { store, unlock, request, w, clock };
}

test('a refund after the earnings are reserved comes out of the reservation, not the platform', async () => {
  const { store, unlock, request, w } = await setup();
  await unlock('m1', 500);
  const created = await request(500);
  assert.equal((await w('seller')).reservedPayoutCoins, 500);
  assert.equal((await w('seller')).hostEarningsWithdrawableCoins, 0, 'the request moved the coins out of the bucket');

  const refund = await store.requestPaidMediaRefund({ buyerUid: 'buyer', messageId: 'm1', deliveryFailed: true });
  assert.equal(refund.status, 'REFUNDED', JSON.stringify(refund));
  assert.equal(refund.refund.recoveredFromSeller, 500);
  assert.equal(refund.refund.absorbedByPlatform, 0, 'the platform does not absorb what the reservation can pay');
  assert.equal(refund.refund.recoveredFromReservation, 500);

  const seller = await w('seller');
  assert.equal(seller.reservedPayoutCoins, 0, 'the reservation paid the refund');
  const row = await store.getPaidMediaRefundRequest ? null : null;
  const request2 = Array.from(store.payoutRequests.values()).find((r) => r.id === created.request.id);
  assert.equal(request2.status, 'REJECTED', 'what is left is below the payout minimum');
  assert.equal(request2.amountCoins, 0);
  assert.equal(request2.refundAdjustments.length, 1);
  assert.equal(request2.refundAdjustments[0].amountRemoved, 500);
  assert.equal(request2.refundAdjustments[0].previousAmount, 500);
  assert.equal(request2.refundAdjustments[0].newAmount, 0);
  assert.equal(request2.refundAdjustments[0].messageId, 'm1');
  assert.equal(request2.refundAdjustments[0].buyerUid, 'buyer');
});

test('the remainder of a rejected request goes back to the earnings it came from', async () => {
  const { store, unlock, request, w } = await setup();
  await unlock('m1', 400);
  await unlock('m2', 400);
  const created = await request(500);
  assert.equal((await w('seller')).hostEarningsWithdrawableCoins, 300, 'what the request did not take stays available');

  const refund = await store.requestPaidMediaRefund({ buyerUid: 'buyer', messageId: 'm1', deliveryFailed: true });
  assert.equal(refund.status, 'REFUNDED', JSON.stringify(refund));
  // 300 was still in the bucket and pays first; the remaining 100 comes out of the reservation.
  assert.equal(refund.refund.recoveredFromReservation, 100);
  assert.equal(refund.refund.recoveredFromSeller, 400);
  assert.equal(refund.refund.absorbedByPlatform, 0);

  const seller = await w('seller');
  assert.equal(seller.reservedPayoutCoins, 0, 'the request closed and nothing stays reserved');
  assert.equal(seller.hostEarningsCoins, 400, 'the 400 left in the request came back to earnings');
  assert.equal(seller.hostEarningsWithdrawableCoins, 400);
  const row = Array.from(store.payoutRequests.values()).find((r) => r.id === created.request.id);
  assert.equal(row.status, 'REJECTED');
  assert.equal(row.refundAdjustments[0].amountRemoved, 100);
  assert.equal(row.refundAdjustments[0].returnedToEarnings, 400);
});

test('a request that stays above the minimum goes back to review with the smaller amount', async () => {
  const { store, unlock, request, w } = await setup();
  await unlock('m1', 400);
  await unlock('m2', 400);
  await unlock('m3', 400);
  const created = await request(1100);
  assert.equal((await w('seller')).hostEarningsWithdrawableCoins, 100);

  const refund = await store.requestPaidMediaRefund({ buyerUid: 'buyer', messageId: 'm1', deliveryFailed: true });
  assert.equal(refund.refund.recoveredFromReservation, 300, '100 from the bucket, 300 from the reservation');
  assert.equal(refund.refund.absorbedByPlatform, 0);

  const row = Array.from(store.payoutRequests.values()).find((r) => r.id === created.request.id);
  assert.equal(row.amountCoins, 800);
  assert.ok(row.amountCoins >= MIN_PAYOUT_COINS);
  assert.equal(row.status, 'PENDING_REVIEW', 'it can still be paid, so it goes back to review at the smaller amount');
  assert.equal(row.refundAdjustments[0].previousAmount, 1100);
  assert.equal(row.refundAdjustments[0].newAmount, 800);
  assert.equal((await w('seller')).reservedPayoutCoins, 800);
});

test('an approved request that shrinks goes back to review, and the audit row names the approver', async () => {
  const { store, unlock, request, clock } = await setup();
  await unlock('m1', 500);
  await unlock('m2', 500);
  const created = await request(1000);
  clock.now += 25 * 3_600_000; // past the review window the request was created with
  await store.reviewPayoutRequest({ reviewerUid: 'admin_a', requestId: created.request.id, decision: 'APPROVED' });
  const row = () => Array.from(store.payoutRequests.values()).find((r) => r.id === created.request.id);
  assert.equal(row().status, 'APPROVED');

  const sweep = await store.refundTakenDownPaidMedia({ messageId: 'm1', sellerUid: 'seller' });
  assert.equal(sweep.refunds.length, 1, JSON.stringify(sweep));
  assert.equal(sweep.refunds[0].recoveredFromReservation, 500, 'the bucket was drained by the request');
  assert.equal(row().amountCoins, 500);
  assert.equal(row().status, 'PENDING_REVIEW', 'the amount an admin approved is not paid out on that approval');
  assert.equal(row().reviewerUid, null);

  const adj = row().refundAdjustments[0];
  assert.equal(adj.approvedByUid, 'admin_a');
  assert.equal(adj.previousStatus, 'APPROVED');
  assert.equal(adj.previousAmount, 1000);
  assert.equal(adj.newAmount, 500);

  // A reconciliation has to be able to tell this from someone editing an approved amount by hand.
  const audit = store.auditLogs.find((a) => a.action === 'PAYOUT_REQUEST_REFUND_CLAWBACK');
  assert.ok(audit, 'the shrink left an audit row');
  assert.equal(audit.targetId, created.request.id);
  assert.equal(audit.details.messageId, 'm1');
  assert.equal(audit.details.buyerUid, 'buyer');
  assert.equal(audit.details.amountRemoved, 500);
  assert.equal(audit.details.previousAmount, 1000);
  assert.equal(audit.details.newAmount, 500);
  assert.equal(audit.details.approvedByUid, 'admin_a');
});

// The production order: a buyer refund lands on a request that is already reserved, the request falls
// under the minimum and auto-rejects, and the host gets the remainder back. The two tests above drive
// the auto-reject through the primitive; this one enters where a real refund enters and follows the
// coins the whole way, including the ledger row a reconciliation would look for.
const totalCoins = (store) => {
  let sum = 0;
  for (const w of store.wallets.values()) {
    sum += (w.pointsBalance || 0) + (w.heldCoins || 0) + (w.hostEarningsCoins || 0) +
      (w.subAgentsEarningsCoins || 0) + (w.reservedPayoutCoins || 0) + (w.platformRevenueCoins || 0);
  }
  return sum;
};

test('a buyer refund that drops a reserved request under the minimum writes the ledger row and creates no coins', async () => {
  const { store, unlock, request, w } = await setup();
  await unlock('m1', 400);
  await unlock('m2', 400);
  const created = await request(500);
  const before = totalCoins(store);

  const refund = await store.requestPaidMediaRefund({ buyerUid: 'buyer', messageId: 'm1', deliveryFailed: true });
  assert.equal(refund.status, 'REFUNDED', JSON.stringify(refund));
  assert.equal(refund.refund.absorbedByPlatform, 0, 'the reservation paid the refund, not the platform');

  const row = Array.from(store.payoutRequests.values()).find((r) => r.id === created.request.id);
  assert.equal(row.status, 'REJECTED', 'what is left is under the minimum');
  assert.equal(row.amountCoins, 0);

  const seller = await w('seller');
  assert.equal(seller.reservedPayoutCoins, 0, 'nothing stays reserved');
  assert.equal(seller.hostEarningsCoins, 400, 'the remainder came back to the host');
  assert.equal(seller.hostEarningsWithdrawableCoins, 400);

  const rows = store.ledger.filter((e) => e.entryType === 'WITHDRAWAL_REFUND' && e.referenceId === row.id);
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0].delta, 400, 'the row carries what the request still held');
  assert.equal(rows[0].idempotencyKey, `payout_minreject_host_${row.id}`);

  assert.equal(totalCoins(store) - before, 0, 'the refund and the auto-reject create no coins');
});
