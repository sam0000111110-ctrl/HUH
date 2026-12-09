// H138: the settlement hold is a number an operator should be able to set without a redeploy.
//
// Today the hold is the PAYOUT_SETTLEMENT_HOLD_HOURS env setting (default 48h), resolved once when
// the store is built, and the config column the app publishes as payoutHoldHours is a different
// number that nothing on the money path reads. These tests pin the resolution order the fix
// introduces - operator override, then the env setting, then 48 - and prove that an override of
// one hour actually makes an earning that is two hours old withdrawable.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';
import {
  MemoryLedgerStore,
  COINS_PER_USD,
  MAX_PAYOUT_HOLD_HOURS,
  resolvePayoutHoldMs
} from '../src/ledgerStore.js';

const BANK = { bankAccountHolder: 'A', bankName: 'B', ibanOrAccount: 'SA4420000001234567891234' };
let seq = 0;
const uid = (p) => `${p}_${process.pid}_${Date.now().toString(36)}_${++seq}`;

function clockStore(extraEnv = {}) {
  let nowMs = Date.UTC(2026, 11, 8, 0, 0, 0);
  const env = {
    ...process.env,
    FIRST_PURCHASE_BONUS_PERCENT: '0',
    RANK_GIFT_DISCOUNT_ENABLED: 'false',
    PAYOUT_SETTLEMENT_HOLD_HOURS: '',
    ...extraEnv
  };
  const store = new MemoryLedgerStore({ env, nowProvider: () => nowMs });
  seedLedgerAdminRolesSync(store, { audit_admin: 'SUPER_ADMIN' });
  return { store, advance: (ms) => { nowMs += ms; } };
}

async function adult(store, u) {
  await store.ensureUser({ uid: u, displayName: u });
  await store.submitAgeVerification({ uid: u, displayName: u, dob: '1990-01-01', acceptedTermsAt: Date.now(), acceptedPrivacyAt: Date.now() });
  await store.reviewAgeVerification({ reviewerUid: 'audit_admin', targetUid: u, decision: 'APPROVED' });
  return u;
}

/** A host holding at least `coins` of earnings, all credited at the store's current time. */
async function hostWithEarnings(store, coins) {
  const sender = await adult(store, uid('pho'));
  await store.creditPlayPurchase({
    uid: sender, packageId: 'com.ayer.pkg', productId: 'coins_pack', coinsCredited: coins * 3,
    priceUsd: (coins * 3) / COINS_PER_USD, purchaseToken: `tok_${sender}`, orderId: `ord_${sender}`,
    purchaseState: 1, acknowledged: true
  });
  const host = await adult(store, uid('phh'));
  await store.adminSetUserRolesAndCommission({
    reviewerAdminRole: 'SUPER_ADMIN',
    reviewerUid: 'system_auth_claims', targetUid: host, isHost: true,
    hostCommissionPercent: 60, agentCommissionPercent: 5
  });
  let made = 0;
  for (let i = 0; made < coins; i++) {
    await store.sendGiftAtomic({
      senderUid: sender, recipientUid: host, giftId: 'gift_diamond', coinsCost: 100,
      idempotencyKey: `hold_${host}_${i}`
    });
    const w = (await store.getWalletSummary(host)).wallet;
    made = w.hostEarningsCoins + w.subAgentsEarningsCoins;
  }
  return host;
}

test('resolvePayoutHoldMs: the override wins, then the env setting, then 48 hours', () => {
  assert.equal(resolvePayoutHoldMs({ env: {} }), 48 * 3600 * 1000);
  assert.equal(resolvePayoutHoldMs({ env: { PAYOUT_SETTLEMENT_HOLD_HOURS: '6' } }), 6 * 3600 * 1000);
  assert.equal(resolvePayoutHoldMs({ overrideHours: 2, env: { PAYOUT_SETTLEMENT_HOLD_HOURS: '6' } }), 2 * 3600 * 1000);
  assert.equal(resolvePayoutHoldMs({ overrideHours: 0, env: { PAYOUT_SETTLEMENT_HOLD_HOURS: '6' } }), 0);
});

test('memory store: with no override a two-hour-old earning is still inside the 48-hour hold', async () => {
  const { store, advance } = clockStore();
  const host = await hostWithEarnings(store, 600);
  advance(2 * 3600 * 1000);

  const { earningsAvailability } = await store.getWalletSummary(host);
  assert.equal(earningsAvailability.settlementHoldHours, 48, 'the env default of 48 hours is the hold in force');
  assert.equal(earningsAvailability.availableEarningsCoins, 0, 'an earning from two hours ago is not settled yet');

  await assert.rejects(
    () => store.createPayoutRequest({ uid: host, amountCoins: 500, ...BANK }),
    (err) => err.code === 'EARNINGS_SETTLING',
    'the payout path must apply the same hold the summary reports'
  );
});

test('memory store: an override of one hour makes the same earning withdrawable', async () => {
  const { store, advance } = clockStore();
  const host = await hostWithEarnings(store, 600);
  await store.updateEconomyConfig({ reviewerUid: 'audit_admin', payoutHoldHours: 1 });
  advance(2 * 3600 * 1000);

  const { earningsAvailability } = await store.getWalletSummary(host);
  assert.equal(earningsAvailability.settlementHoldHours, 1, 'the summary reports the hold the money path applies');
  assert.ok(earningsAvailability.availableEarningsCoins >= 500, `expected the earning to be available, got ${earningsAvailability.availableEarningsCoins}`);

  const { request } = await store.createPayoutRequest({ uid: host, amountCoins: 500, ...BANK });
  assert.equal(request.amountCoins, 500);
});

test('memory store: an override of zero disables the hold', async () => {
  const { store } = clockStore();
  const host = await hostWithEarnings(store, 600);
  await store.updateEconomyConfig({ reviewerUid: 'audit_admin', payoutHoldHours: 0 });

  const { earningsAvailability } = await store.getWalletSummary(host);
  assert.equal(earningsAvailability.settlementHoldHours, 0);
  const { request } = await store.createPayoutRequest({ uid: host, amountCoins: 500, ...BANK });
  assert.equal(request.amountCoins, 500);
});

test('memory store: the override is validated instead of stored as written', async () => {
  const { store } = clockStore();
  for (const bad of [1.5, -1, MAX_PAYOUT_HOLD_HOURS + 1, 'soon']) {
    await assert.rejects(
      () => store.updateEconomyConfig({ reviewerUid: 'audit_admin', payoutHoldHours: bad }),
      (err) => err.code === 'INVALID_PAYOUT_HOLD',
      `payoutHoldHours=${bad} must be refused`
    );
  }
  assert.equal((await store.getWalletSummary(await adult(store, uid('phv')))).earningsAvailability.settlementHoldHours, 48,
    'a refused value must not change the hold');
});

test('memory store: the env setting is the fallback and an override beats it', async () => {
  const { store } = clockStore({ PAYOUT_SETTLEMENT_HOLD_HOURS: '6' });
  const host = await hostWithEarnings(store, 600);
  assert.equal((await store.getWalletSummary(host)).earningsAvailability.settlementHoldHours, 6);

  await store.updateEconomyConfig({ reviewerUid: 'audit_admin', payoutHoldHours: 1 });
  assert.equal((await store.getWalletSummary(host)).earningsAvailability.settlementHoldHours, 1);
});
