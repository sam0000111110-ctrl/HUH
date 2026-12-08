// PAID is only reachable from APPROVED.
//
// reviewPayoutRequest accepted PAID from any non-final state, so an operator could mark a request
// paid straight out of PENDING_REVIEW: the approval decision, the person who made it and its audit
// row were all skipped, while the money left the reserved bucket. The order is approve, then pay.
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
  await store.submitAgeVerification({
    uid: 'host_1', displayName: 'host', email: 'h@e.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1
  });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'host_1', decision: 'APPROVED' });
  await store.submitAgeVerification({
    uid: 'fan_1', displayName: 'fan', email: 'f@e.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1
  });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'fan_1', decision: 'APPROVED' });
  await store.creditPlayPurchase({ uid: 'fan_1', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 5000, priceUsd: 20, purchaseToken: 'pt_payout_1' });
  await store.sendGiftAtomic({ senderUid: 'fan_1', recipientUid: 'host_1', giftId: 'gift_rocket', idempotencyKey: 'gift_payout_1' });
  await store.sendGiftAtomic({ senderUid: 'fan_1', recipientUid: 'host_1', giftId: 'gift_rocket', idempotencyKey: 'gift_payout_2' });
  const created = await store.createPayoutRequest({
    uid: 'host_1', amountCoins: 500, payoutMethod: 'BANK_TRANSFER',
    bankAccountHolder: 'holder', bankName: 'bank', ibanOrAccount: 'SA4420000001234567891234'
  });
  return { store, requestId: created.request.id, created, advance };
}

test('PAID straight from PENDING_REVIEW is refused, and nothing moves', async () => {
  const { store, requestId, advance } = await storeWithHost();
  advance();
  const before = (await store.getWalletSummary('host_1')).wallet;

  await assert.rejects(
    () => store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'PAID', paymentReference: 'BANK-REF-1' }),
    (e) => e.code === 'PAYOUT_NOT_APPROVED' && e.statusCode === 409
  );

  const after = (await store.getWalletSummary('host_1')).wallet;
  assert.equal(after.reservedPayoutCoins, before.reservedPayoutCoins, 'the reserve is untouched');
  assert.equal(after.hostEarningsCoins, before.hostEarningsCoins);
  const request = store.payoutRequests.get(requestId);
  assert.equal(request.status, 'PENDING_REVIEW', 'the request is still waiting for a decision');
  assert.equal(store.ledger.filter((e) => e.referenceId === requestId && e.entryType === 'WITHDRAWAL_PAID').length, 0);
});

test('approve then pay still works', async () => {
  const { store, requestId, advance } = await storeWithHost();
  advance();

  const approved = await store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'APPROVED' });
  assert.equal(approved.request.status, 'APPROVED');
  assert.equal(approved.wallet.reservedPayoutCoins, 500, 'approval does not move the money');

  const paid = await store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'PAID', paymentReference: 'BANK-REF-2' });
  assert.equal(paid.request.status, 'PAID');
  assert.equal(paid.wallet.reservedPayoutCoins, 0, 'paying releases the reserve');
});

test('approve and reject from PENDING_REVIEW keep working', async () => {
  const a = await storeWithHost();
  a.advance();
  const approved = await a.store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId: a.requestId, decision: 'APPROVED' });
  assert.equal(approved.request.status, 'APPROVED');

  const b = await storeWithHost();
  b.advance();
  const rejected = await b.store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId: b.requestId, decision: 'REJECTED' });
  assert.equal(rejected.request.status, 'REJECTED');
  assert.equal(rejected.wallet.hostEarningsCoins, 720, 'the earnings come back to the host');
});

test('the self-approval refusal still comes first', async () => {
  const { store, requestId, advance } = await storeWithHost();
  advance();
  await assert.rejects(
    () => store.reviewPayoutRequest({ reviewerUid: 'host_1', requestId, decision: 'PAID', paymentReference: 'X' }),
    (e) => e.code === 'SELF_APPROVAL_FORBIDDEN'
  );
});
