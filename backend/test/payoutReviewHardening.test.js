// Two rules that only matter at review time, because both facts can change between the moment a
// request is created and the moment an operator acts on it:
//
//   1. the wallet's debt. A subscription refund landing while the request waits puts the account in
//      debt, and paying earnings out of it moves money the wrong way.
//   2. the bank reference. One transfer cannot be recorded against two requests.
//
// Both are read inside the same lock as the decision, not only where the request was created.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

async function storeWithHosts(count = 1) {
  let now = 1_750_000_000_000;
  const advance = () => { now += 25 * 60 * 60 * 1000; };
  const store = new MemoryLedgerStore({
    nowProvider: () => now,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), PAYOUT_SETTLEMENT_HOLD_HOURS: '0', FIRST_PURCHASE_BONUS_PERCENT: '0' }
  });
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'fan_1', isHost: false });
  await store.submitAgeVerification({
    uid: 'fan_1', displayName: 'fan', email: 'f@e.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1
  });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'fan_1', decision: 'APPROVED' });
  await store.creditPlayPurchase({ uid: 'fan_1', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 5000, priceUsd: 20, purchaseToken: 'pt_hardening' });

  const hosts = [];
  for (let i = 1; i <= count; i += 1) {
    const uid = `host_${i}`;
    await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: uid, isHost: true, hostCommissionPercent: 60 });
    await store.submitAgeVerification({
      uid, displayName: uid, email: `${uid}@e.com`, dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1
    });
    await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
    await store.sendGiftAtomic({ senderUid: 'fan_1', recipientUid: uid, giftId: 'gift_rocket', idempotencyKey: `gift_${uid}_1` });
    await store.sendGiftAtomic({ senderUid: 'fan_1', recipientUid: uid, giftId: 'gift_rocket', idempotencyKey: `gift_${uid}_2` });
    const created = await store.createPayoutRequest({
      uid, amountCoins: 500, payoutMethod: 'BANK_TRANSFER',
      bankAccountHolder: 'holder', bankName: 'bank', ibanOrAccount: 'SA4420000001234567891234'
    });
    hosts.push({ uid, requestId: created.request.id });
  }
  return { store, hosts, advance };
}

test('a refund that lands during review blocks the approval and the payment, and rejecting still unwinds it', async () => {
  const { store, hosts, advance } = await storeWithHosts();
  const [{ uid, requestId }] = hosts;
  advance();
  const before = (await store.getWalletSummary(uid)).wallet;

  // The refund lands after the request was created, so only the review-time read can see it.
  store.wallets.get(uid).debtCoins = 120;

  await assert.rejects(
    () => store.reviewPayoutRequest({ reviewerUid: 'admin_b', requestId, decision: 'APPROVED' }),
    (e) => e.code === 'PAYOUT_BLOCKED_BY_DEBT' && e.details?.debtCoins === 120,
    'an approval over a debt is refused, and the refusal carries the debt'
  );
  const stillPending = Array.from(store.payoutRequests.values()).find((r) => r.id === requestId);
  assert.equal(stillPending.status, 'PENDING_REVIEW', 'the refused approval changes nothing');

  // Rejecting is the way out: it restores the two buckets and leaves the debt alone.
  const rejected = await store.reviewPayoutRequest({ reviewerUid: 'admin_b', requestId, decision: 'REJECTED' });
  assert.equal(rejected.request.status, 'REJECTED');
  assert.equal(rejected.wallet.debtCoins, 120, 'the debt is still owed after the request is unwound');
  assert.equal(rejected.wallet.reservedPayoutCoins, 0, 'the reserve is released');
  assert.equal(
    rejected.wallet.hostEarningsCoins + rejected.wallet.subAgentsEarningsCoins,
    before.hostEarningsCoins + before.subAgentsEarningsCoins + before.reservedPayoutCoins,
    'the earnings come back whole, including what the request had reserved'
  );
});

test('one bank reference cannot pay two requests', async () => {
  const { store, hosts, advance } = await storeWithHosts(2);
  advance();
  for (const h of hosts) {
    await store.reviewPayoutRequest({ reviewerUid: 'admin_b', requestId: h.requestId, decision: 'APPROVED' });
  }
  const paid = await store.reviewPayoutRequest({
    reviewerUid: 'admin_b', requestId: hosts[0].requestId, decision: 'PAID', paymentReference: 'WIRE-DUPLICATE-1'
  });
  assert.equal(paid.request.status, 'PAID');

  await assert.rejects(
    () => store.reviewPayoutRequest({
      reviewerUid: 'admin_b', requestId: hosts[1].requestId, decision: 'PAID', paymentReference: '  WIRE-DUPLICATE-1  '
    }),
    (e) => e.code === 'PAYMENT_REFERENCE_ALREADY_USED' && e.details?.requestId === hosts[0].requestId,
    'the same reference on a second request is refused, and the refusal names the request that holds it'
  );

  const second = Array.from(store.payoutRequests.values()).find((r) => r.id === hosts[1].requestId);
  assert.equal(second.status, 'APPROVED', 'the second request is untouched and still payable');
  const wallet = (await store.getWalletSummary(hosts[1].uid)).wallet;
  assert.equal(wallet.reservedPayoutCoins, 500, 'its reserve is intact');

  const paidSecond = await store.reviewPayoutRequest({
    reviewerUid: 'admin_b', requestId: hosts[1].requestId, decision: 'PAID', paymentReference: 'WIRE-DUPLICATE-2'
  });
  assert.equal(paidSecond.request.status, 'PAID', 'a reference of its own pays it');
});
