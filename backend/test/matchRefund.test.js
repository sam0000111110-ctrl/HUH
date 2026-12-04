import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

// This file pins exact purchase balances and gift splits, so it runs with the new
// economy levers off (first-purchase bonus, rank gift discount). Each has its own test.
// The bonus itself is covered by firstPurchaseBonus.test.js.
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

async function fundedLedger(uid = 'refund_user', coins = 100) {
  const ledger = new MemoryLedgerStore({});
  await ledger.creditPlayPurchase({
    uid,
    packageId: 'pkg_100',
    productId: 'ayer_coins_100',
    coinsCredited: coins,
    priceUsd: 0.99,
    purchaseToken: `ptok_${uid}`
  });
  await ledger.submitAgeVerification({
    uid,
    displayName: uid,
    email: `${uid}@huh.app`,
    dob: '1995-03-15',
    acceptedTermsAt: 1000,
    acceptedPrivacyAt: 1000
  });
  await ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: uid, decision: 'APPROVED' });
  return ledger;
}

test('a captured match hold can be given back when the match never starts', async () => {
  const ledger = await fundedLedger('refund_partner', 100);
  const hold = await ledger.holdCoins({ uid: 'refund_partner', amount: 40, idempotencyKey: 'hold_1' });
  await ledger.captureHold({
    holdId: hold.hold.holdId,
    captureAmount: 40,
    entryType: 'MATCH_SPEND',
    idempotencyKey: 'cap_m1'
  });

  const afterCapture = await ledger.getWalletSummary('refund_partner', 5);
  assert.equal(afterCapture.wallet.pointsBalance, 60, 'the hold was captured');

  const refund = await ledger.refundMatchCapture({
    uid: 'refund_partner',
    amount: 40,
    matchId: 'm1',
    reason: 'CALLER_HOLD_CAPTURE_FAILED'
  });
  assert.equal(refund.duplicate, false);

  const afterRefund = await ledger.getWalletSummary('refund_partner', 5);
  assert.equal(afterRefund.wallet.pointsBalance, 100, 'the partner is made whole');
  assert.ok(
    afterRefund.transactions.some((t) => t.entryType === 'MATCH_REFUND' && t.delta === 40),
    'the refund is on the ledger, not a silent balance edit'
  );
});

test('refunding the same failed match twice does not pay twice', async () => {
  const ledger = await fundedLedger('refund_twice', 100);
  const hold = await ledger.holdCoins({ uid: 'refund_twice', amount: 40, idempotencyKey: 'hold_2' });
  await ledger.captureHold({
    holdId: hold.hold.holdId,
    captureAmount: 40,
    entryType: 'MATCH_SPEND',
    idempotencyKey: 'cap_m2'
  });

  await ledger.refundMatchCapture({ uid: 'refund_twice', amount: 40, matchId: 'm2' });
  const second = await ledger.refundMatchCapture({ uid: 'refund_twice', amount: 40, matchId: 'm2' });
  assert.equal(second.duplicate, true);

  const summary = await ledger.getWalletSummary('refund_twice', 5);
  assert.equal(summary.wallet.pointsBalance, 100);
});

test('a refund with an invalid amount is refused', async () => {
  const ledger = await fundedLedger('refund_bad', 100);
  await assert.rejects(
    () => ledger.refundMatchCapture({ uid: 'refund_bad', amount: 0, matchId: 'm3' }),
    /مبلغ الاسترداد/
  );
  await assert.rejects(
    () => ledger.refundMatchCapture({ uid: 'refund_bad', amount: -5, matchId: 'm3' }),
    /مبلغ الاسترداد/
  );
});
