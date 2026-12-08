// Step 1a: the provenance subsets exist on the wallet in both stores and default to zero, so nothing
// about behaviour changes until 1b starts writing them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MemoryLedgerStore, PostgresLedgerStore } from '../src/ledgerStore.js';

const SUBSET_KEYS = ['freeCoinsRemaining', 'hostEarningsWithdrawableCoins', 'subAgentsEarningsWithdrawableCoins'];

test('a new memory wallet carries the three subsets at zero', async () => {
  const store = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  const { wallet } = store._ensureUserSync({ uid: 'u_provenance_1a' });
  for (const key of SUBSET_KEYS) assert.equal(wallet[key], 0, `${key} starts at zero`);
});

test('_mapWallet maps the three subset columns', () => {
  const row = {
    uid: 'u', points_balance: 40, debt_coins: 0, held_coins: 0, host_earnings_coins: 30,
    sub_agents_earnings_coins: 10, reserved_payout_coins: 0, platform_revenue_coins: 0,
    total_accumulated_points: 40, total_points_spent: 0, last_daily_claim_ms: 0,
    free_coins_remaining: 25, host_earnings_withdrawable_coins: 12, sub_agents_earnings_withdrawable_coins: 4,
  };
  const wallet = PostgresLedgerStore.prototype._mapWallet.call({}, row);
  assert.equal(wallet.freeCoinsRemaining, 25);
  assert.equal(wallet.hostEarningsWithdrawableCoins, 12);
  assert.equal(wallet.subAgentsEarningsWithdrawableCoins, 4);
});

test('migration 021 adds the subsets and the cross-column CHECKs', () => {
  const sql = readFileSync(new URL('../migrations/021_coin_provenance.sql', import.meta.url), 'utf8');
  for (const col of ['free_coins_remaining', 'host_earnings_withdrawable_coins', 'sub_agents_earnings_withdrawable_coins']) {
    assert.ok(sql.includes(`ADD COLUMN IF NOT EXISTS ${col}`), `${col} is added idempotently`);
  }
  assert.ok(sql.includes('ADD COLUMN IF NOT EXISTS free_coins_held'));
  // The cross-column CHECKs belong in the migration, not only in reconcileLedger.
  assert.ok(sql.includes('free_coins_remaining <= points_balance'));
  assert.ok(sql.includes('host_earnings_withdrawable_coins <= host_earnings_coins'));
  assert.ok(sql.includes('sub_agents_earnings_withdrawable_coins <= sub_agents_earnings_coins'));
  assert.ok(sql.includes('free_coins_held <= amount_coins'));
});
