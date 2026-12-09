// Probe for #795 at 3bf80c90: the two-person rule against a row that was already APPROVED when
// migration 037 added the column. The first two cases are the desired behaviour and fail today;
// they go green when the migration backfills approved_by (or the check falls back to reviewer_uid
// for an APPROVED row). The last two are current behaviour that must not change.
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

test('a row approved before the column existed is not payable by its own approver', async () => {
  const { store, requestId, advance } = await storeWithHost();
  advance();
  await store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'APPROVED' });
  store.payoutRequests.get(requestId).approvedByUid = null; // what 037 leaves on an old row
  const before = (await store.getWalletSummary('host_1')).wallet;
  await assert.rejects(
    () => store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'PAID', paymentReference: 'LEGACY-1' }),
    (e) => e.code === 'PAYOUT_TWO_PERSON_REQUIRED'
  );
  const after = (await store.getWalletSummary('host_1')).wallet;
  assert.equal(after.reservedPayoutCoins, before.reservedPayoutCoins, 'and no money moved');
});

test('a second approval is a duplicate that changes nothing, so admin_1 still cannot pay', async () => {
  const { store, requestId, advance } = await storeWithHost();
  advance();
  await store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'APPROVED' });
  store.payoutRequests.get(requestId).approvedByUid = null;
  const second = await store.reviewPayoutRequest({ reviewerUid: 'admin_2', requestId, decision: 'APPROVED' });
  assert.equal(second.duplicate, true, 'the second approval takes the duplicate path');
  // What makes this case mean something: the row still names admin_1. The refusal below comes from
  // admin_1 being the approver, not from admin_2 having replaced it.
  const row = store.payoutRequests.get(requestId);
  assert.equal(row.reviewerUid, 'admin_1', 'the row still names admin_1 as its last decision');
  assert.equal(row.approvedByUid, null, 'and the duplicate approval recorded no approver of its own');
  await assert.rejects(
    () => store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'PAID', paymentReference: 'LEGACY-2' }),
    (e) => e.code === 'PAYOUT_TWO_PERSON_REQUIRED'
  );
});

test('precedence today: an approver who is also in debt is refused for the two-person rule', async () => {
  const { store, requestId, advance } = await storeWithHost();
  advance();
  await store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'APPROVED' });
  store.wallets.get('host_1').debtCoins = 50;
  await assert.rejects(
    () => store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'PAID', paymentReference: 'X-1' }),
    (e) => e.code === 'PAYOUT_TWO_PERSON_REQUIRED'
  );
});

test('a legitimate second reviewer pays, and the reserve is released exactly once', async () => {
  const { store, requestId, advance } = await storeWithHost();
  advance();
  await store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'APPROVED' });
  const before = (await store.getWalletSummary('host_1')).wallet;
  const paid = await store.reviewPayoutRequest({ reviewerUid: 'admin_2', requestId, decision: 'PAID', paymentReference: 'OK-1' });
  const after = (await store.getWalletSummary('host_1')).wallet;
  assert.equal(paid.request.status, 'PAID');
  assert.equal(paid.request.approvedByUid, 'admin_1', 'the row still names who approved');
  assert.equal(after.reservedPayoutCoins, before.reservedPayoutCoins - 500);
  assert.equal(store.ledger.filter((e) => e.referenceId === 'OK-1' && e.entryType === 'WITHDRAWAL').length, 1);
});
