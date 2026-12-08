import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createLedgerStore,
  DAILY_BONUS_COINS,
  DAILY_FREE_REWARD_CAP_COINS,
  DEFAULT_ECONOMY_CONFIG,
  SERVER_MISSION_CATALOG
} from '../src/ledgerStore.js';

const URL = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL ? false : 'no Postgres configured (set AUDIT_PG_URL)';

test('the daily free cap is 30 and the economy default carries it', () => {
  assert.equal(DAILY_FREE_REWARD_CAP_COINS, 30);
  assert.equal(DEFAULT_ECONOMY_CONFIG.dailyFreeRewardCapCoins, DAILY_FREE_REWARD_CAP_COINS);
});

test('the daily bonus and the three missions share one cap', () => {
  const missionTotal = Object.values(SERVER_MISSION_CATALOG)
    .reduce((sum, mission) => sum + mission.rewardCoins, 0);
  assert.equal(missionTotal, 23);
  assert.equal(DAILY_BONUS_COINS, 10);
  // Pinned on purpose: the bonus is drawn from the same cap as the missions, so
  // bonus + missions (33) still exceeds the cap (30) for a user who does everything.
  // Raising the cap above 33 is an owner decision, not a silent code change.
  assert.equal(DAILY_BONUS_COINS + missionTotal, 33);
});

// H136: the Postgres table defaulted the cap to 25 while the code says 30, and saving the
// commission config - which used to leave the cap column out of its INSERT - put every deployment
// on that default. These two tests pin the column default to the constant and make sure a
// commission save carries the value that was already in force.
test('the economy_config column default matches the constant', { skip }, async () => {
  const store = await createLedgerStore({ ...process.env, DATABASE_URL: URL });
  const r = await store.pool.query(
    `SELECT column_default FROM information_schema.columns
      WHERE table_name = 'economy_config' AND column_name = 'daily_free_reward_cap_coins'`
  );
  const columnDefault = Number(String(r.rows[0]?.column_default || '').replace(/[^0-9]/g, ''));
  assert.equal(columnDefault, DAILY_FREE_REWARD_CAP_COINS, 'the table default must be the documented cap');
});

test('saving the commission config keeps the daily free cap that was in force', { skip }, async () => {
  const store = await createLedgerStore({ ...process.env, DATABASE_URL: URL });
  await store.pool.query(
    `INSERT INTO economy_config (id, host_commission_percent, agent_commission_percent)
     VALUES (1, 50, 20) ON CONFLICT (id) DO NOTHING`
  );
  const before = (await store.pool.query(`SELECT * FROM economy_config WHERE id = 1`)).rows[0];
  await store.pool.query(`UPDATE economy_config SET daily_free_reward_cap_coins = 42 WHERE id = 1`);
  try {
    await store.updateEconomyConfig({ reviewerUid: 'cap_parity_test', hostCommissionPercent: 55, agentCommissionPercent: 20 });
    const after = (await store.pool.query(`SELECT * FROM economy_config WHERE id = 1`)).rows[0];
    assert.equal(
      Number(after.daily_free_reward_cap_coins),
      42,
      'a commission save must not reset the free-coin cap to the column default'
    );
  } finally {
    await store.pool.query(`UPDATE economy_config SET daily_free_reward_cap_coins = $1 WHERE id = 1`, [
      Number(before?.daily_free_reward_cap_coins ?? DAILY_FREE_REWARD_CAP_COINS)
    ]);
  }
});
