// H135: the payout floor and the coin-to-dollar rate live in the economy config, are published to
// the app through the pricing view, and were not enforced on the payout path - it used the module
// constants. These tests change the config and check that the money follows it.
//
// The Postgres half runs only when AUDIT_PG_URL or DATABASE_URL is set, like the other money tests.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLedgerStore, MemoryLedgerStore, COINS_PER_USD, MIN_PAYOUT_COINS } from '../src/ledgerStore.js';
import { seedLedgerAdminRoles, seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

const URL = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL ? false : 'no Postgres configured (set AUDIT_PG_URL)';
const env = {
  ...process.env,
  DATABASE_URL: URL,
  FIRST_PURCHASE_BONUS_PERCENT: '0',
  RANK_GIFT_DISCOUNT_ENABLED: 'false',
  PAYOUT_SETTLEMENT_HOLD_HOURS: '0'
};
let seq = 0;
const uid = (p) => `${p}_${process.pid}_${Date.now().toString(36)}_${++seq}`;
const BANK = { bankAccountHolder: 'A', bankName: 'B', ibanOrAccount: 'SA4420000001234567891234' };

async function adult(store, u) {
  await store.ensureUser({ uid: u, displayName: u });
  await store.submitAgeVerification({ uid: u, displayName: u, dob: '1990-01-01', acceptedTermsAt: Date.now(), acceptedPrivacyAt: Date.now() });
  await store.reviewAgeVerification({ reviewerUid: 'audit_admin', targetUid: u, decision: 'APPROVED' });
  return u;
}

async function withCoins(store, u, coins) {
  await adult(store, u);
  await store.creditPlayPurchase({
    uid: u, packageId: 'com.ayer.pkg', productId: 'coins_pack', coinsCredited: coins,
    priceUsd: coins / COINS_PER_USD, purchaseToken: `tok_${u}`, orderId: `ord_${u}`, purchaseState: 1, acknowledged: true
  });
  return u;
}

/** A host holding at least `coins` of withdrawable earnings, all settled. */
async function hostWithEarnings(store, coins) {
  const sender = await withCoins(store, uid('pcs'), coins * 3);
  const host = await adult(store, uid('pch'));
  await store.adminSetUserRolesAndCommission({
    reviewerAdminRole: 'SUPER_ADMIN', reviewerUid: 'system_auth_claims', targetUid: host, isHost: true, hostCommissionPercent: 60, agentCommissionPercent: 5 });
  let made = 0;
  for (let i = 0; made < coins; i++) {
    await store.sendGiftAtomic({ senderUid: sender, recipientUid: host, giftId: 'gift_diamond', coinsCost: 100, idempotencyKey: `pcfg_${host}_${i}` });
    const w = (await store.getWalletSummary(host)).wallet;
    made = w.hostEarningsCoins + w.subAgentsEarningsCoins;
  }
  return host;
}

test('memory store: the payout floor and rate come from the economy config', async () => {
  const store = new MemoryLedgerStore({ env });
  seedLedgerAdminRolesSync(store, { audit_admin: 'SUPER_ADMIN' });
  store.economyConfig = { ...store.economyConfig, minPayoutCoins: 100, coinsPerUsd: 500 };
  const host = await hostWithEarnings(store, 400);

  // 200 coins is above the configured floor of 100 and below the module constant of 500.
  const { request } = await store.createPayoutRequest({ uid: host, amountCoins: 200, ...BANK });
  assert.equal(request.amountCoins, 200);
  assert.equal(
    request.usdEquivalentCents,
    Math.floor((200 * 100) / 500),
    'the configured rate of 500 coins per dollar must price the payout, not the constant of 250'
  );

  await assert.rejects(
    () => store.createPayoutRequest({ uid: host, amountCoins: 99, ...BANK }),
    (err) => err.code === 'MIN_PAYOUT_NOT_MET' || err.message?.includes('MIN_PAYOUT_NOT_MET') || /الحد الأدنى/.test(err.message || ''),
    'below the configured floor must be refused'
  );
});

test('postgres store: the payout floor and rate come from the economy config', { skip }, async () => {
  const store = await createLedgerStore(env);
  await seedLedgerAdminRoles(store, { audit_admin: 'SUPER_ADMIN' });
  const before = (await store.pool.query('SELECT min_payout_coins, coins_per_usd FROM economy_config WHERE id = 1')).rows[0] || null;
  // A freshly migrated database has no economy_config row at all, and the store then runs on the
  // defaults - so a plain UPDATE silently changed nothing and the store kept the constant floor.
  await store.pool.query(
    `INSERT INTO economy_config (id, min_payout_coins, coins_per_usd) VALUES (1, 100, 500)
     ON CONFLICT (id) DO UPDATE SET min_payout_coins = 100, coins_per_usd = 500`
  );
  try {
    const host = await hostWithEarnings(store, 400);
    const { request } = await store.createPayoutRequest({ uid: host, amountCoins: 200, ...BANK });
    assert.equal(request.usdEquivalentCents, Math.floor((200 * 100) / 500));
    await assert.rejects(
      () => store.createPayoutRequest({ uid: host, amountCoins: 99, ...BANK }),
      (err) => /الحد الأدنى|MIN_PAYOUT_NOT_MET/.test(`${err.code || ''} ${err.message || ''}`),
      'below the configured floor must be refused'
    );
  } finally {
    if (before) {
      await store.pool.query('UPDATE economy_config SET min_payout_coins = $1, coins_per_usd = $2 WHERE id = 1', [
        Number(before.min_payout_coins ?? MIN_PAYOUT_COINS),
        Number(before.coins_per_usd ?? COINS_PER_USD)
      ]);
    } else {
      await store.pool.query('DELETE FROM economy_config WHERE id = 1');
    }
  }
});
