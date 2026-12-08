import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

async function approve(store, uid) {
  await store.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
}

async function setup() {
  const store = new MemoryLedgerStore({
    nowProvider: () => 1_750_000_000_000,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), FIRST_PURCHASE_BONUS_PERCENT: '0', RANK_GIFT_DISCOUNT_ENABLED: 'false' }
  });
  for (const uid of ['seller_1', 'buyer_1']) await approve(store, uid);
  await store.creditPlayPurchase({ uid: 'buyer_1', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 5000, priceUsd: 20, purchaseToken: 'pt_refund_deleted' });
  return store;
}

// A refund paid into a deleted account is coins nobody can spend. The request must not sit in the
// queue either: it closes, with the reason, instead of waiting for an admin to keep trying.
test('a refund request from a buyer who then deleted their account closes cancelled', async () => {
  const store = await setup();
  const nowMs = store.now();
  // The queue row as the buyer's own request left it, and the purchase the ledger holds for it.
  store.paidMediaRefundRequests.set('refund_1', {
    id: 'refund_1', messageId: 'm1', buyerUid: 'buyer_1', sellerUid: 'seller_1',
    coins: 120, paidAtMs: nowMs - 1000, status: 'PENDING', createdAtMs: nowMs,
    decidedAtMs: null, reviewerUid: null, note: ''
  });
  await store.deleteUserAccount({ uid: 'buyer_1' });

  const balanceBefore = (await store.getWalletSummary('buyer_1')).wallet.pointsBalance;
  const decided = await store.decidePaidMediaRefund({ requestId: 'refund_1', reviewerUid: 'admin_a', approve: true });
  assert.equal(decided.request.status, 'CANCELLED', JSON.stringify(decided));
  assert.equal(decided.reason, 'BUYER_DELETED');
  assert.equal(decided.refund ?? null, null, 'nothing is paid into the deleted account');
  const balanceAfter = (await store.getWalletSummary('buyer_1')).wallet.pointsBalance;
  assert.equal(balanceAfter, balanceBefore, 'the deleted wallet was not credited');
});
