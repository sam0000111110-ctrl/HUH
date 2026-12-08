// Step 1e: every clawback removes coins from the side they were credited to. A refund can never
// turn a non-withdrawable earning into cash, and a free coin can never be clawed as if it were paid.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, PLATFORM_TREASURY_UID } from '../src/ledgerStore.js';

const ENV = {
  BANK_ENCRYPTION_KEY: 'k'.repeat(32),
  FIRST_PURCHASE_BONUS_PERCENT: '0',
  RANK_GIFT_DISCOUNT_ENABLED: 'false',
  PAYOUT_SETTLEMENT_HOLD_HOURS: '0',
  SUBSCRIPTIONS_ENABLED: 'true'
};

function store() {
  const s = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000, env: { ...ENV } });
  return s;
}

async function approve(s, uid) {
  await s.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
  await s.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
}

const absorbedTotal = (s) => s.ledger
  .filter((e) => e.uid === PLATFORM_TREASURY_UID && e.bucket === 'PLATFORM_ABSORBED_REFUNDS')
  .reduce((a, e) => a + e.delta, 0);

const clawbackRow = (s, type) => s.ledger.find((e) => e.entryType === type);

test('I7 a Play refund takes paid coins first and leaves free coins alone', async () => {
  const s = store();
  await approve(s, 'u1');
  await s.creditPlayPurchase({ uid: 'u1', packageId: 'p', productId: 'ayer_coins_100', coinsCredited: 100, priceUsd: 1, purchaseToken: 'pt_paid_first' });
  await s.claimDailyBonus({ uid: 'u1', deviceId: 'dev_u1' });
  const before = (await s.getWalletSummary('u1')).wallet;
  const free = before.freeCoinsRemaining;
  assert.ok(free > 0, 'the daily bonus leaves free coins to protect');
  assert.equal(before.pointsBalance, 100 + free);

  await s.processVoidedPurchase({ purchaseToken: 'pt_paid_first' });
  const after = (await s.getWalletSummary('u1')).wallet;
  assert.equal(after.freeCoinsRemaining, free, 'not one free coin is taken while paid coins are left');
  assert.equal(after.pointsBalance, free);
  assert.equal(after.debtCoins, 0);

  const row = clawbackRow(s, 'REFUND_CLAWBACK');
  assert.equal(row.metadata.clawedPaid, 100);
  assert.equal(row.metadata.clawedFree, 0);
});

test('I7 a Play refund reaches free coins only after paid coins are gone, then becomes debt', async () => {
  const s = store();
  await approve(s, 'u2');
  await s.creditPlayPurchase({ uid: 'u2', packageId: 'p', productId: 'ayer_coins_100', coinsCredited: 100, priceUsd: 1, purchaseToken: 'pt_free_leg' });
  await s.spendCoins({ uid: 'u2', amount: 100, entryType: 'MATCH_SPEND', description: 'spent it', idempotencyKey: 'spend_u2' });
  await s.claimDailyBonus({ uid: 'u2', deviceId: 'dev_u2' });
  const before = (await s.getWalletSummary('u2')).wallet;
  const free = before.freeCoinsRemaining;
  assert.ok(free > 0 && free < 100, `need free coins and a shortfall, got ${free}`);
  assert.equal(before.pointsBalance, free, 'only the free bonus is left');

  await s.processVoidedPurchase({ purchaseToken: 'pt_free_leg' });
  const after = (await s.getWalletSummary('u2')).wallet;
  assert.equal(after.freeCoinsRemaining, 0, 'the free bonus is the second pool');
  assert.equal(after.pointsBalance, 0);
  assert.equal(after.debtCoins, 100 - free, 'what neither pool covers becomes debt');

  const row = clawbackRow(s, 'REFUND_CLAWBACK');
  assert.equal(row.metadata.clawedPaid, 0);
  assert.equal(row.metadata.clawedFree, free);
  assert.equal(row.metadata.addedDebt, 100 - free);
});

test('I8 a takedown refund on a free-funded purchase claws the non-withdrawable side', async () => {
  const s = store();
  await approve(s, 'seller');
  await approve(s, 'buyer');
  s._ensureUserSync({ uid: 'seller' }).user.hostCommissionPercent = 70;
  const bw = s._ensureUserSync({ uid: 'buyer' }).wallet;
  bw.freeCoinsRemaining = 100;
  bw.pointsBalance = 100;

  const gift = await s.sendGiftAtomic({
    senderUid: 'buyer', recipientUid: 'seller', giftId: 'media_m1', giftName: 'x', coinsCost: 100,
    idempotencyKey: 'unlock_m1', allowMediaUnlock: true
  });
  const seller = s._ensureUserSync({ uid: 'seller' }).wallet;
  const earned = gift.recipientEarningsAdded;
  assert.ok(earned > 0, 'the seller earned');
  assert.equal(seller.hostEarningsWithdrawableCoins, 0, 'a free-funded gift earns nothing payable');

  const r = await s.refundTakenDownPaidMedia({ messageId: 'm1', sellerUid: 'seller' });
  assert.equal(r.refunds[0].refundedCoins, 100);
  assert.equal(r.refunds[0].recoveredFromSeller, earned, 'the seller gives back what he was credited');
  assert.equal(r.refunds[0].absorbedByPlatform, 100 - earned);
  assert.equal(seller.hostEarningsCoins, 0);
  assert.equal(seller.hostEarningsWithdrawableCoins, 0);
  assert.equal(absorbedTotal(s), 100 - earned);

  const claw = clawbackRow(s, 'MEDIA_TAKEDOWN_CLAWBACK');
  assert.equal(claw.metadata.recoveredFromNonWithdrawable, earned);
  assert.equal(claw.metadata.recoveredFromWithdrawable, 0);
});

test('I8 a mixed purchase claws each side by the provenance the buyer paid with', async () => {
  const s = store();
  await approve(s, 'seller');
  await approve(s, 'buyer');
  s._ensureUserSync({ uid: 'seller' }).user.hostCommissionPercent = 70;
  const bw = s._ensureUserSync({ uid: 'buyer' }).wallet;
  bw.freeCoinsRemaining = 40;
  bw.pointsBalance = 100;

  const gift = await s.sendGiftAtomic({
    senderUid: 'buyer', recipientUid: 'seller', giftId: 'media_m2', giftName: 'x', coinsCost: 100,
    idempotencyKey: 'unlock_m2', allowMediaUnlock: true
  });
  const seller = s._ensureUserSync({ uid: 'seller' }).wallet;
  const earned = gift.recipientEarningsAdded;
  const withdrawable = seller.hostEarningsWithdrawableCoins;
  assert.equal(withdrawable, Math.floor((earned * 60) / 100), 'only the paid 60% is payable');
  assert.equal(seller.hostEarningsCoins - withdrawable, earned - withdrawable);

  const r = await s.refundTakenDownPaidMedia({ messageId: 'm2', sellerUid: 'seller' });
  assert.equal(r.refunds[0].recoveredFromSeller, earned);
  assert.equal(seller.hostEarningsCoins, 0);
  assert.equal(seller.hostEarningsWithdrawableCoins, 0);

  const claw = clawbackRow(s, 'MEDIA_TAKEDOWN_CLAWBACK');
  assert.equal(claw.metadata.freePart, 40);
  assert.equal(claw.metadata.paidPart, 60);
  assert.equal(claw.metadata.recoveredFromNonWithdrawable, earned - withdrawable);
  assert.equal(claw.metadata.recoveredFromWithdrawable, withdrawable);
});

test('I8 when the seller has only withdrawable earnings the platform absorbs, it never converts', async () => {
  const s = store();
  await approve(s, 'seller');
  await approve(s, 'buyer');
  s._ensureUserSync({ uid: 'seller' }).user.hostCommissionPercent = 70;
  const bw = s._ensureUserSync({ uid: 'buyer' }).wallet;
  bw.freeCoinsRemaining = 100;
  bw.pointsBalance = 100;

  await s.sendGiftAtomic({
    senderUid: 'buyer', recipientUid: 'seller', giftId: 'media_m3', giftName: 'x', coinsCost: 100,
    idempotencyKey: 'unlock_m3', allowMediaUnlock: true
  });
  // The free-funded credit is gone and what is left is payable: a free-funded refund may not touch it.
  const seller = s._ensureUserSync({ uid: 'seller' }).wallet;
  seller.hostEarningsCoins = 100;
  seller.hostEarningsWithdrawableCoins = 100;

  const r = await s.refundTakenDownPaidMedia({ messageId: 'm3', sellerUid: 'seller' });
  assert.equal(r.refunds[0].recoveredFromSeller, 0, 'no conversion: the withdrawable side is not touched');
  assert.equal(r.refunds[0].absorbedByPlatform, 100);
  assert.equal(seller.hostEarningsCoins, 100);
  assert.equal(seller.hostEarningsWithdrawableCoins, 100);
  assert.equal(absorbedTotal(s), 100);
});

test('I7 a subscription clawback takes paid coins first, then free, then debt', async () => {
  const s = store();
  await approve(s, 'vip');
  const grant = await s.grantSubscriptionPeriod({
    uid: 'vip', planId: 'sub_vip_monthly', productId: 'huh_sub_monthly', purchaseToken: 'sub_tok',
    orderId: 'sub_order', activeUntilMs: 1_750_000_000_000 + 30 * 86_400_000
  });
  const credited = Number(grant.creditedCoins || 0);
  assert.ok(credited > 0, 'the plan credits coins');
  await s.spendCoins({ uid: 'vip', amount: credited, entryType: 'MATCH_SPEND', description: 'spent it', idempotencyKey: 'spend_vip' });
  await s.claimDailyBonus({ uid: 'vip', deviceId: 'dev_vip' });
  const before = (await s.getWalletSummary('vip')).wallet;
  const free = before.freeCoinsRemaining;
  assert.ok(free > 0 && free < credited);

  const out = await s.voidSubscription({ purchaseToken: 'sub_tok' });
  assert.equal(out.coinsClawedBack, credited);
  assert.equal(out.addedDebt, credited - free, 'the free bonus covers part of it, the rest is debt');
  const after = (await s.getWalletSummary('vip')).wallet;
  assert.equal(after.freeCoinsRemaining, 0);
  assert.equal(after.pointsBalance, 0);
  assert.equal(after.debtCoins, credited - free);
  const row = clawbackRow(s, 'SUBSCRIPTION_CLAWBACK');
  assert.equal(row.metadata.clawedFree, free);
  assert.equal(row.metadata.clawedPaid, 0);
});
