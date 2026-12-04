import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

// This file pins exact purchase balances and gift splits, so it runs with the new
// economy levers off (first-purchase bonus, rank gift discount). Each has its own test.
// The bonus itself is covered by firstPurchaseBonus.test.js.
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';
import {
  fetchVoidedPurchaseTokens,
  playReconciliationConfigured,
  reconcileVoidedPurchases,
  resolveReconcileWindowDays
} from '../src/playReconciliation.js';

// A throwaway RSA key so the service-account JWT signing path is exercised for real.
const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const ENV = {
  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: JSON.stringify({
    client_email: 'svc@test.invalid',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    token_uri: 'https://oauth2.googleapis.com/token'
  })
};

function fakeFetch({ voided = [], status = 200 } = {}) {
  return async (url) => {
    if (String(url).includes('oauth2.googleapis.com/token')) {
      return { ok: true, json: async () => ({ access_token: 'token-1' }) };
    }
    return { ok: status === 200, status, json: async () => ({ voidedPurchases: voided }) };
  };
}

async function seedPurchase(ledger, purchaseToken, coins) {
  return ledger.creditPlayPurchase({
    uid: 'buyer_1',
    purchaseToken,
    orderId: `order_${purchaseToken}`,
    packageId: 'com.aistudio.ayer.live',
    productId: 'ayer_coins_100',
    coinsCredited: coins,
    priceUsd: 1.99,
    purchaseState: 0,
    acknowledged: true,
    obfuscatedExternalAccountId: 'buyer_1'
  });
}

test('reconciliation is skipped when Play is not configured', async () => {
  assert.equal(playReconciliationConfigured({}), false);
  const summary = await reconcileVoidedPurchases({ ledger: new MemoryLedgerStore({}), env: {} });
  assert.equal(summary.configured, false);
  assert.equal(summary.reason, 'PLAY_BILLING_NOT_CONFIGURED');
  assert.equal(summary.checked, 0);
});

test('the window is bounded', () => {
  assert.equal(resolveReconcileWindowDays({}), 7);
  assert.equal(resolveReconcileWindowDays({ PLAY_RECONCILE_WINDOW_DAYS: '3' }), 3);
  assert.equal(resolveReconcileWindowDays({ PLAY_RECONCILE_WINDOW_DAYS: '999' }), 30);
  assert.equal(resolveReconcileWindowDays({ PLAY_RECONCILE_WINDOW_DAYS: 'nonsense' }), 7);
});

test('voided tokens come back de-duplicated', async () => {
  const result = await fetchVoidedPurchaseTokens({
    env: ENV,
    fetchImpl: fakeFetch({ voided: [{ purchaseToken: 'a' }, { purchaseToken: 'a' }, { purchaseToken: 'b' }, {}] }),
    startTimeMs: Date.now() - 86_400_000,
    endTimeMs: Date.now()
  });
  assert.equal(result.configured, true);
  assert.deepEqual(result.tokens.sort(), ['a', 'b']);
});

test('a missed RTDN is healed by the sweep', async () => {
  const ledger = new MemoryLedgerStore({});
  await ledger.init();
  await seedPurchase(ledger, 'token_refunded', 100);
  await seedPurchase(ledger, 'token_kept', 100);

  const before = await ledger.getWalletSummary('buyer_1', 5);
  assert.equal(before.wallet.pointsBalance, 200);

  const summary = await reconcileVoidedPurchases({
    ledger,
    env: ENV,
    fetchImpl: fakeFetch({ voided: [{ purchaseToken: 'token_refunded' }, { purchaseToken: 'never_credited' }] })
  });
  assert.equal(summary.voided, 1);
  assert.equal(summary.unknown, 1);
  assert.equal(summary.failed, 0);

  const after = await ledger.getWalletSummary('buyer_1', 5);
  assert.equal(after.wallet.pointsBalance, 100);
});

test('a token the webhook already voided is not clawed back twice', async () => {
  const ledger = new MemoryLedgerStore({});
  await ledger.init();
  await seedPurchase(ledger, 'token_twice', 100);
  await ledger.processVoidedPurchase({ purchaseToken: 'token_twice', reason: 'RTDN_VOIDED' });
  const summary = await reconcileVoidedPurchases({
    ledger,
    env: ENV,
    fetchImpl: fakeFetch({ voided: [{ purchaseToken: 'token_twice' }] })
  });
  assert.equal(summary.alreadyVoided, 1);
  assert.equal(summary.voided, 0);
  const wallet = await ledger.getWalletSummary('buyer_1', 5);
  assert.equal(wallet.wallet.pointsBalance, 0);
});

test('a Play error is reported, not thrown', async () => {
  const summary = await reconcileVoidedPurchases({
    ledger: new MemoryLedgerStore({}),
    env: ENV,
    fetchImpl: fakeFetch({ status: 500 })
  });
  assert.equal(summary.ok, false);
  assert.match(summary.reason, /PLAY_VOIDED_PURCHASES_HTTP_500/);
});
