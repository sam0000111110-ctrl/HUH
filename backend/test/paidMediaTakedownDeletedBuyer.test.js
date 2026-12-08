import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, PLATFORM_TREASURY_UID } from '../src/ledgerStore.js';

// A takedown whose buyer has since deleted their account: who ends up holding the coins?
//
// The BUYER_DELETED refusal used to sit before the seller clawback, so the whole refund was
// refused: the seller kept the coins for an image the platform removed, the platform booked a debt
// to a wallet nobody can sign into, and the sweep reported the purchase as still owed. The refusal
// is right for a buyer-initiated refund, where there is nothing to pay back into. On a takedown the
// buyer credit is skipped, the seller is still clawed back, and what is recovered goes to platform
// revenue.

async function setup() {
  const store = new MemoryLedgerStore({
    nowProvider: () => 1_750_000_000_000,
    env: {
      BANK_ENCRYPTION_KEY: 'k'.repeat(32),
      FIRST_PURCHASE_BONUS_PERCENT: '0',
      RANK_GIFT_DISCOUNT_ENABLED: 'false',
      PAYOUT_SETTLEMENT_HOLD_HOURS: '0'
    }
  });
  for (const uid of ['seller', 'buyer']) {
    await store.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
    await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
  }
  await store.creditPlayPurchase({ uid: 'buyer', packageId: 'p', productId: 'ayer_coins_100', coinsCredited: 500, priceUsd: 5, purchaseToken: 'pt_del_buyer_1' });
  await store.sendGiftAtomic({ senderUid: 'buyer', recipientUid: 'seller', giftId: 'media_m1', giftName: 'x', coinsCost: 100, idempotencyKey: 'unlock_m1_buyer', allowMediaUnlock: true });
  return store;
}

const money = async (store) => ({
  sellerHost: (await store.getWalletSummary('seller')).wallet.hostEarningsCoins,
  platform: store._ensureUserSync({ uid: PLATFORM_TREASURY_UID }).wallet.platformRevenueCoins,
  buyer: (await store.getWalletSummary('buyer')).wallet.pointsBalance
});

test('a live buyer is refunded and the seller pays for it', async () => {
  const store = await setup();
  const before = await money(store);

  const sweep = await store.refundTakenDownPaidMedia({ messageId: 'm1', sellerUid: 'seller' });
  const after = await money(store);

  assert.equal(sweep.refunds.length, 1);
  assert.equal(sweep.owedCoins, 0);
  assert.equal(after.sellerHost, before.sellerHost - 100);
  assert.equal(after.buyer, before.buyer + 100);
});

test('a deleted buyer still costs the seller, and what is recovered goes to platform revenue', async () => {
  const store = await setup();
  await store.deleteUserAccount({ uid: 'buyer' });
  const before = await money(store);

  const sweep = await store.refundTakenDownPaidMedia({ messageId: 'm1', sellerUid: 'seller' });
  const after = await money(store);

  assert.equal(sweep.owedCoins, 0, 'nothing is owed to an account nobody can sign into');
  assert.equal(sweep.skipped.length, 0, 'the refund is not refused any more');
  assert.equal(sweep.recovered.length, 1);
  assert.equal(sweep.recoveredCoins, 100);
  assert.equal(sweep.refunds[0].refundedCoins, 0, 'no coins are credited to the deleted wallet');
  assert.equal(sweep.refunds[0].buyerDeleted, true);
  assert.equal(after.sellerHost, before.sellerHost - 100, 'the seller does not keep the coins for removed content');
  assert.equal(after.buyer, before.buyer, 'the deleted wallet is untouched');
  assert.equal(after.platform, before.platform + 100, 'the recovered coins are platform revenue');
});

test('a buyer-initiated refund for a deleted buyer is still refused', async () => {
  const store = await setup();
  await store.deleteUserAccount({ uid: 'buyer' });

  const out = await store._refundOneBuyerSync({
    buyerUid: 'buyer', paid: 100, seller: 'seller', messageId: 'm1', cause: 'BUYER_APPROVED'
  });
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'BUYER_DELETED');
});

test('a second sweep of the same message does not claw the seller twice', async () => {
  const store = await setup();
  await store.deleteUserAccount({ uid: 'buyer' });
  const first = await store.refundTakenDownPaidMedia({ messageId: 'm1', sellerUid: 'seller' });
  assert.equal(first.recoveredCoins, 100);

  // A later sale puts earnings back on the seller's wallet. A re-confirmed violation, a retry, or an
  // admin running the sweep again must not claw those.
  await store.submitAgeVerification({ uid: 'buyer2', displayName: 'buyer2', email: 'b2@e.com', dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'buyer2', decision: 'APPROVED' });
  await store.creditPlayPurchase({ uid: 'buyer2', packageId: 'p', productId: 'ayer_coins_100', coinsCredited: 500, priceUsd: 5, purchaseToken: 'pt_del_buyer_3' });
  await store.sendGiftAtomic({ senderUid: 'buyer2', recipientUid: 'seller', giftId: 'media_m2', giftName: 'x', coinsCost: 100, idempotencyKey: 'unlock_m2_buyer2', allowMediaUnlock: true });
  const beforeSecond = await money(store);

  const second = await store.refundTakenDownPaidMedia({ messageId: 'm1', sellerUid: 'seller' });
  const afterSecond = await money(store);

  assert.equal(second.refunds.length, 0, 'nothing is refunded twice');
  assert.equal(second.recoveredCoins, 0);
  assert.equal(second.skipped.length, 1);
  assert.equal(second.skipped[0].reason, 'ALREADY_REFUNDED', 'the sweep says it was already done');
  assert.equal(afterSecond.sellerHost, beforeSecond.sellerHost, 'the second sale stays with the seller');
  assert.equal(afterSecond.platform, beforeSecond.platform, 'and the platform is not credited twice');
});
