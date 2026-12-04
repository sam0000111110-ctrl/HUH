// The paid-media ceiling is a trust limit, not a technical one: one unseen image from a
// stranger used to cost up to 5000 coins (about $32-45, eight top-tier gifts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_PAID_MEDIA_COINS, MemoryLedgerStore, SERVER_GIFT_CATALOG } from '../src/ledgerStore.js';

test('the paid-media ceiling is 1000 coins', () => {
  assert.equal(MAX_PAID_MEDIA_COINS, 1000);
  const topGift = Math.max(...Object.values(SERVER_GIFT_CATALOG).map((g) => g.coinsCost));
  assert.ok(MAX_PAID_MEDIA_COINS <= topGift * 2, 'a single image stays near the gift ceiling');
});

test('the server refuses to unlock an image priced above the ceiling', async () => {
  const ledger = new MemoryLedgerStore({ env: { FIRST_PURCHASE_BONUS_PERCENT: '0', RANK_GIFT_DISCOUNT_ENABLED: 'false' } });
  await ledger.init();
  for (const uid of ['seller_cap', 'buyer_cap']) {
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
  await ledger.creditPlayPurchase({
    uid: 'buyer_cap',
    packageId: 'pkg_7500',
    productId: 'ayer_coins_9300',
    coinsCredited: 9300,
    priceUsd: 59.99,
    purchaseToken: 'pt_cap_1'
  });
  await assert.rejects(
    () => ledger.sendGiftAtomic({
      senderUid: 'buyer_cap',
      recipientUid: 'seller_cap',
      giftId: 'media_cap_1',
      coinsCost: 1001,
      idempotencyKey: 'k_cap_over',
      allowMediaUnlock: true
    }),
    (err) => err.code === 'INVALID_MEDIA_PRICE'
  );
  const ok = await ledger.sendGiftAtomic({
    senderUid: 'buyer_cap',
    recipientUid: 'seller_cap',
    giftId: 'media_cap_2',
    coinsCost: 1000,
    idempotencyKey: 'k_cap_at',
    allowMediaUnlock: true
  });
  assert.equal(ok.coinsCost, 1000);
});
