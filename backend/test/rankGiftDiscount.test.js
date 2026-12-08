// Rank had no reward: it rendered as a chip and bought the account nothing. Each tier above
// the first now takes 2% off the listed gift price, up to 10%, and a paid image (another
// user's price) never gets the platform's discount.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { giftDiscountPercentForIndex } from '../src/ranks.js';

process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'true';

async function approveAdult(ledger, uid) {
  await ledger.submitAgeVerification({
    uid,
    displayName: uid,
    email: `${uid}@example.com`,
    dob: '1995-05-12',
    acceptedTermsAt: 1000,
    acceptedPrivacyAt: 1000
  });
  await ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: uid, decision: 'APPROVED' });
}

async function freshLedger() {
  const ledger = new MemoryLedgerStore({
    env: { FIRST_PURCHASE_BONUS_PERCENT: '0', RANK_GIFT_DISCOUNT_ENABLED: 'true' }
  });
  await ledger.init();
  await approveAdult(ledger, 'seller_1');
  return ledger;
}

test('the discount is 2% per tier above the first, capped at 10%', () => {
  assert.equal(giftDiscountPercentForIndex(0), 0);
  assert.equal(giftDiscountPercentForIndex(1), 2);
  assert.equal(giftDiscountPercentForIndex(2), 4);
  assert.equal(giftDiscountPercentForIndex(5), 10);
  assert.equal(giftDiscountPercentForIndex(9), 10);
  assert.equal(giftDiscountPercentForIndex(-3), 0);
});

test('a first-tier account pays the list price', async () => {
  const ledger = await freshLedger();
  await approveAdult(ledger, 'bronze_1');
  await ledger.claimDailyBonus({ uid: 'bronze_1', deviceId: 'dev_bronze_1' });
  const rank = await ledger.getUserRank('bronze_1');
  assert.equal(rank.tier, 'BRONZE');
  assert.equal(rank.giftDiscountPercent, 0);

  const gift = await ledger.sendGiftAtomic({
    senderUid: 'bronze_1',
    recipientUid: 'seller_1',
    giftId: 'gift_rose',
    coinsCost: 5,
    idempotencyKey: 'k_bronze'
  });
  assert.equal(gift.coinsCost, 5);
  assert.equal(gift.giftDiscountPercent, 0);
  const summary = await ledger.getWalletSummary('bronze_1');
  assert.equal(summary.wallet.pointsBalance, 5);
});

test('a second-tier account pays 2% less, and the ledger says so', async () => {
  const ledger = await freshLedger();
  await approveAdult(ledger, 'silver_1');
  await ledger.creditPlayPurchase({
    uid: 'silver_1',
    packageId: 'pkg_1000',
    productId: 'ayer_coins_1000',
    coinsCredited: 1000,
    priceUsd: 9.99,
    purchaseToken: 'pt_rank_1'
  });
  const rank = await ledger.getUserRank('silver_1');
  assert.equal(rank.tier, 'SILVER');
  assert.equal(rank.giftDiscountPercent, 2);

  const gift = await ledger.sendGiftAtomic({
    senderUid: 'silver_1',
    recipientUid: 'seller_1',
    giftId: 'gift_rocket',
    coinsCost: 600,
    idempotencyKey: 'k_silver'
  });
  assert.equal(gift.listCoinsCost, 600);
  assert.equal(gift.giftDiscountPercent, 2);
  assert.equal(gift.coinsCost, 588);
  const summary = await ledger.getWalletSummary('silver_1');
  assert.equal(summary.wallet.pointsBalance, 1000 - 588);
  const giftEntry = summary.transactions.find((e) => e.entryType === 'GIFT_SENT');
  assert.match(giftEntry.description, /خصم رتبة 2%/);
});

test('a paid image is another user price, so it is never discounted', async () => {
  const ledger = await freshLedger();
  await approveAdult(ledger, 'silver_2');
  await ledger.creditPlayPurchase({
    uid: 'silver_2',
    packageId: 'pkg_1000',
    productId: 'ayer_coins_1000',
    coinsCredited: 1000,
    priceUsd: 9.99,
    purchaseToken: 'pt_rank_2'
  });
  const unlock = await ledger.sendGiftAtomic({
    senderUid: 'silver_2',
    recipientUid: 'seller_1',
    giftId: 'media_unlock',
    coinsCost: 300,
    idempotencyKey: 'k_media',
    allowMediaUnlock: true
  });
  assert.equal(unlock.giftDiscountPercent, 0);
  assert.equal(unlock.coinsCost, 300);
});
