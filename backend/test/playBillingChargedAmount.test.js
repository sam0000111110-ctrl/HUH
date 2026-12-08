import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { verifyGooglePlayProductPurchase } from '../src/playBillingVerifier.js';

process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const buy = (store, over) => store.creditPlayPurchase({
  uid: 'buyer_amount',
  packageId: 'coins_100',
  productId: 'ayer_coins_100',
  coinsCredited: 110,
  priceUsd: 0.99,
  purchaseToken: 'pt_amount_1',
  ...over
});

test('iap row: a catalog price is recorded as the catalog price, not as the amount charged', async () => {
  const store = new MemoryLedgerStore();
  await buy(store, {});
  const tx = await store.getIapTransaction('pt_amount_1');
  assert.equal(tx.amountMicros, 990000);
  assert.equal(tx.currencyCode, 'USD');
  assert.equal(tx.amountSource, 'catalog_usd');
});

test('iap row: a charge reported by the receipt is recorded in its own currency and marked as the charge', async () => {
  const store = new MemoryLedgerStore();
  await buy(store, { amountMicros: 61234567, currencyCode: 'egp' });
  const tx = await store.getIapTransaction('pt_amount_1');
  assert.equal(tx.amountMicros, 61234567);
  assert.equal(tx.currencyCode, 'EGP');
  assert.equal(tx.amountSource, 'google_play');
});

test('iap row: a half-reported charge does not become a charge', async () => {
  const store = new MemoryLedgerStore();
  await buy(store, { amountMicros: 61234567, currencyCode: null });
  const tx = await store.getIapTransaction('pt_amount_1');
  assert.equal(tx.amountMicros, 990000);
  assert.equal(tx.currencyCode, 'USD');
  assert.equal(tx.amountSource, 'catalog_usd');
});

test('verifier: whatever the receipt reports is passed through untouched', async () => {
  const env = { ANDROID_PACKAGE_NAME: 'com.aistudio.ayer.live' };
  const withPrice = await verifyGooglePlayProductPurchase({
    packageName: 'com.aistudio.ayer.live',
    productId: 'ayer_coins_100',
    purchaseToken: 'tok_1',
    env,
    customVerifier: async () => ({ orderId: 'GPA.1', purchaseState: 0, priceAmountMicros: '61234567', priceCurrencyCode: 'EGP' })
  });
  assert.equal(withPrice.chargedAmountMicros, 61234567);
  assert.equal(withPrice.chargedCurrencyCode, 'EGP');

  // purchases.products.get reports no price, so a receipt that says nothing must not produce one.
  const withoutPrice = await verifyGooglePlayProductPurchase({
    packageName: 'com.aistudio.ayer.live',
    productId: 'ayer_coins_100',
    purchaseToken: 'tok_2',
    env,
    customVerifier: async () => ({ orderId: 'GPA.2', purchaseState: 0 })
  });
  assert.equal(withoutPrice.chargedAmountMicros, null);
  assert.equal(withoutPrice.chargedCurrencyCode, null);
});
