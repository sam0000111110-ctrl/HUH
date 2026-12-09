// Second reader probe for #795 at 469ae1ea: tries to reach PAID on a row the two-person check
// cannot name an approver for, and checks the fallback cannot be cleared by a clawback+re-approve.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

async function storeWithHost() {
  let now = 1_750_000_000_000;
  const advance = () => { now += 25 * 60 * 60 * 1000; };
  const store = new MemoryLedgerStore({
    nowProvider: () => now,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), PAYOUT_SETTLEMENT_HOLD_HOURS: '0', FIRST_PURCHASE_BONUS_PERCENT: '0' }
  });
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'host_1', isHost: true, hostCommissionPercent: 60 });
  await store.submitAgeVerification({ uid: 'host_1', displayName: 'host', email: 'h@e.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'host_1', decision: 'APPROVED' });
  await store.submitAgeVerification({ uid: 'fan_1', displayName: 'fan', email: 'f@e.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'fan_1', decision: 'APPROVED' });
  await store.creditPlayPurchase({ uid: 'fan_1', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 5000, priceUsd: 20, purchaseToken: 'pt_payout_1' });
  await store.sendGiftAtomic({ senderUid: 'fan_1', recipientUid: 'host_1', giftId: 'gift_rocket', idempotencyKey: 'g1' });
  await store.sendGiftAtomic({ senderUid: 'fan_1', recipientUid: 'host_1', giftId: 'gift_rocket', idempotencyKey: 'g2' });
  const created = await store.createPayoutRequest({
    uid: 'host_1', amountCoins: 500, payoutMethod: 'BANK_TRANSFER',
    bankAccountHolder: 'holder', bankName: 'bank', ibanOrAccount: 'SA4420000001234567891234'
  });
  return { store, requestId: created.request.id, advance };
}

test('P1 an APPROVED row that records no approver at all is refused, not paid by one person', async () => {
  const { store, requestId, advance } = await storeWithHost();
  advance();
  await store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'APPROVED' });
  const row = store.payoutRequests.get(requestId);
  row.approvedByUid = null;
  row.reviewerUid = null; // no record of who approved: a hand-edited or imported row
  const before = (await store.getWalletSummary('host_1')).wallet;
  await assert.rejects(
    () => store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'PAID', paymentReference: 'NOBODY-1' }),
    (e) => e.code === 'PAYOUT_TWO_PERSON_REQUIRED'
  );
  const after = (await store.getWalletSummary('host_1')).wallet;
  assert.equal(after.reservedPayoutCoins, before.reservedPayoutCoins, 'and no money moved');
});

test('P2 after a clawback-shape reset the fallback reads the new approval, not the old one', async () => {
  const { store, requestId, advance } = await storeWithHost();
  advance();
  await store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'APPROVED' });
  const row = store.payoutRequests.get(requestId);
  // what the refund clawback leaves on a row it sends back to review: no reviewer, no approver
  row.status = 'PENDING_REVIEW';
  row.reviewerUid = null;
  row.approvedByUid = null;
  await store.reviewPayoutRequest({ reviewerUid: 'admin_2', requestId, decision: 'APPROVED' });
  assert.equal(row.approvedByUid, 'admin_2', 'the re-approval names its own actor');
  const paid = await store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'PAID', paymentReference: 'RE-1' });
  assert.equal(paid.request.status, 'PAID', 'a different person approved it, so the first admin may pay');
  assert.equal(paid.request.approvedByUid, 'admin_2');
});

test('P3 a paid legacy row cannot be paid twice, and the reserve moves once', async () => {
  const { store, requestId, advance } = await storeWithHost();
  advance();
  await store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'APPROVED' });
  store.payoutRequests.get(requestId).approvedByUid = null;
  const before = (await store.getWalletSummary('host_1')).wallet;
  await store.reviewPayoutRequest({ reviewerUid: 'admin_2', requestId, decision: 'PAID', paymentReference: 'OK-2' });
  await assert.rejects(
    () => store.reviewPayoutRequest({ reviewerUid: 'admin_2', requestId, decision: 'PAID', paymentReference: 'OK-3' }),
    (e) => e.code === 'PAYOUT_ALREADY_FINALIZED'
  );
  const after = (await store.getWalletSummary('host_1')).wallet;
  assert.equal(after.reservedPayoutCoins, before.reservedPayoutCoins - 500);
  assert.equal(after.hostEarningsCoins, before.hostEarningsCoins, 'no earnings bucket moved');
  assert.equal(after.subAgentsEarningsCoins, before.subAgentsEarningsCoins);
  assert.equal(store.ledger.filter((e) => e.uid === 'host_1' && e.entryType === 'WITHDRAWAL').length, 1, 'exactly one withdrawal');
});
