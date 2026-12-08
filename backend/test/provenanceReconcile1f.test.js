// Step 1f: the reconcile replays the two subsets on their own. A wallet whose free pool or payable
// earnings drift from the ledger is reported, and a correct run of every path in this wave reports ok.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { reconcileLedgerSnapshot } from '../src/reconcileLedger.js';

const ENV = {
  BANK_ENCRYPTION_KEY: 'k'.repeat(32),
  // The first-purchase bonus is the honest way to give a wallet free coins in a test: it is a real
  // mint row with provenance, so the replay can see where the free pool came from.
  FIRST_PURCHASE_BONUS_PERCENT: '20',
  RANK_GIFT_DISCOUNT_ENABLED: 'false',
  PAYOUT_SETTLEMENT_HOLD_HOURS: '0',
  SUBSCRIPTIONS_ENABLED: 'true'
};

async function approve(s, uid) {
  await s.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
  await s.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
}

function store() {
  return new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000, env: { ...ENV } });
}

test('I10 the free and withdrawable replays agree after every path in this wave', async () => {
  const s = store();
  for (const uid of ['host', 'buyer', 'buyer2']) await approve(s, uid);
  s._ensureUserSync({ uid: 'host' }).user.isHost = true;
  s._ensureUserSync({ uid: 'host' }).user.hostCommissionPercent = 70;

  // A paid purchase, then a daily bonus so the buyer has both pools.
  await s.creditPlayPurchase({ uid: 'buyer', packageId: 'p', productId: 'ayer_coins_100', coinsCredited: 1000, priceUsd: 1, purchaseToken: 'pt_1f_buyer' });
  await s.claimDailyBonus({ uid: 'buyer', deviceId: 'dev_buyer' });

  // A mixed gift: the free part of the payment is what makes the host's earnings partly payable.
  await s.sendGiftAtomic({ senderUid: 'buyer', recipientUid: 'host', giftId: 'gift_diamond', coinsCost: 100, idempotencyKey: 'g_1f_mixed' });
  for (let i = 0; i < 9; i++) {
    await s.sendGiftAtomic({ senderUid: 'buyer', recipientUid: 'host', giftId: 'gift_diamond', coinsCost: 100, idempotencyKey: `g_1f_paid_${i}` });
  }

  // A payout that is rejected puts the payable part back on the same side.
  const created = await s.createPayoutRequest({
    uid: 'host', amountCoins: 500, bankAccountHolder: 'A', bankName: 'B', ibanOrAccount: 'EG380019000500000000263180002'
  });
  await s.reviewPayoutRequest({ reviewerUid: 'admin_a', requestId: created.request.id, decision: 'REJECTED' });

  // A free-funded media purchase taken down: the first-purchase bonus funds the gift, so the
  // seller's credit is non-withdrawable and the platform absorbs what the matching side cannot cover.
  await s.creditPlayPurchase({ uid: 'buyer2', packageId: 'p', productId: 'ayer_coins_100', coinsCredited: 500, priceUsd: 5, purchaseToken: 'pt_1f_free' });
  const freeAfterBonus = s._ensureUserSync({ uid: 'buyer2' }).wallet.freeCoinsRemaining;
  assert.ok(freeAfterBonus > 0, 'the bonus put free coins in the wallet');
  await s.sendGiftAtomic({
    senderUid: 'buyer2', recipientUid: 'host', giftId: 'media_m1f', giftName: 'x', coinsCost: 100,
    idempotencyKey: 'unlock_1f', allowMediaUnlock: true
  });
  await s.refundTakenDownPaidMedia({ messageId: 'm1f', sellerUid: 'host' });

  // A Play refund whose free leg has to reach into the free pool, then debt.
  await s.creditPlayPurchase({ uid: 'buyer2', packageId: 'p', productId: 'ayer_coins_100', coinsCredited: 100, priceUsd: 1, purchaseToken: 'pt_1f_void' });
  await s.spendCoins({ uid: 'buyer2', amount: 100, entryType: 'MATCH_SPEND', description: 'spent', idempotencyKey: 'spend_1f' });
  await s.claimDailyBonus({ uid: 'buyer2', deviceId: 'dev_buyer2' });
  await s.processVoidedPurchase({ purchaseToken: 'pt_1f_void' });

  // A hold that is partly captured and partly released, so the free part moves both ways.
  const held = await s.holdCoins({ uid: 'buyer', amount: 10, purpose: 'MATCH_HOLD', idempotencyKey: 'hold_1f' });
  await s.captureHold({ holdId: held.hold.holdId, captureAmount: 4, entryType: 'MATCH_SPEND', idempotencyKey: 'cap_1f' });

  const snap = await s.exportReconciliationSnapshot();
  const recon = reconcileLedgerSnapshot(snap);
  assert.deepEqual(recon.discrepancies, []);
  assert.equal(recon.ok, true);

  // The new totals are the wallets' own subsets, not derived from the buckets.
  const freeTotal = snap.wallets.reduce((a, w) => a + Number(w.freeCoinsRemaining || 0), 0);
  const withdrawableTotal = snap.wallets.reduce((a, w) => a + Number(w.hostEarningsWithdrawableCoins || 0) + Number(w.subAgentsEarningsWithdrawableCoins || 0), 0);
  assert.equal(recon.totals.totalFreeCoinsRemaining, freeTotal);
  assert.equal(recon.totals.totalWithdrawableEarnings, withdrawableTotal);
  assert.ok(withdrawableTotal > 0, 'the host still has payable earnings after the rejection');
});

test('I10 a drifted free pool and a drifted payable subset are both reported', async () => {
  const s = store();
  await approve(s, 'host');
  await approve(s, 'buyer');
  s._ensureUserSync({ uid: 'host' }).user.isHost = true;
  s._ensureUserSync({ uid: 'host' }).user.hostCommissionPercent = 70;
  await s.creditPlayPurchase({ uid: 'buyer', packageId: 'p', productId: 'ayer_coins_100', coinsCredited: 1000, priceUsd: 1, purchaseToken: 'pt_1f_drift' });
  await s.claimDailyBonus({ uid: 'buyer', deviceId: 'dev_drift' });
  await s.sendGiftAtomic({ senderUid: 'buyer', recipientUid: 'host', giftId: 'gift_diamond', coinsCost: 100, idempotencyKey: 'g_1f_drift' });

  const snap = await s.exportReconciliationSnapshot();
  assert.equal(reconcileLedgerSnapshot(snap).ok, true, 'the untouched snapshot is clean');

  // Free coins that no row explains.
  const buyerWallet = snap.wallets.find((w) => w.uid === 'buyer');
  buyerWallet.freeCoinsRemaining = Number(buyerWallet.freeCoinsRemaining || 0) + 3;
  const afterFree = reconcileLedgerSnapshot(snap);
  assert.equal(afterFree.ok, false);
  assert.ok(
    afterFree.discrepancies.some((d) => d.includes('buyer freeCoinsRemaining=') && d.includes('ledgerFreeReplay=')),
    `expected a free pool discrepancy, got ${afterFree.discrepancies.join('; ')}`
  );

  // Payable earnings that no row explains.
  buyerWallet.freeCoinsRemaining = Number(buyerWallet.freeCoinsRemaining || 0) - 3;
  const hostWallet = snap.wallets.find((w) => w.uid === 'host');
  hostWallet.hostEarningsWithdrawableCoins = Number(hostWallet.hostEarningsWithdrawableCoins || 0) + 5;
  const afterWithdrawable = reconcileLedgerSnapshot(snap);
  assert.equal(afterWithdrawable.ok, false);
  assert.deepEqual(afterWithdrawable.discrepancies.filter((d) => !d.includes('withdrawableEarnings=')), []);
  assert.ok(
    afterWithdrawable.discrepancies.some((d) => d.includes('host withdrawableEarnings=') && d.includes('ledgerWithdrawableReplay=')),
    `expected a payable discrepancy, got ${afterWithdrawable.discrepancies.join('; ')}`
  );
});
