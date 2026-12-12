import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { runMigrations } from '../src/migrator.js';

const dbUrl = process.env.AUDIT_PG_URL;

test('coin provenance accepts BIGINT subsets, but does not permit them above their balances', { skip: !dbUrl }, async () => {
  const name = `huh_provenance_${process.pid}`;
  const admin = new pg.Client({ connectionString: dbUrl });
  const url = new URL(dbUrl);
  url.pathname = `/${name}`;
  await admin.connect();
  let pool;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: url.href });
    await runMigrations(pool);
    await pool.query("INSERT INTO users (uid, referral_code) VALUES ('big', 'test-big')");
    const amount = '3000000000';
    await pool.query(`INSERT INTO wallet_accounts (uid, points_balance, free_coins_remaining,
      host_earnings_coins, host_earnings_withdrawable_coins, sub_agents_earnings_coins,
      sub_agents_earnings_withdrawable_coins) VALUES ('big', $1::bigint, $1::bigint, $1::bigint, $1::bigint, $1::bigint, $1::bigint)`, [amount]);
    await pool.query(`INSERT INTO ledger_holds (uid, hold_id, purpose, amount_coins, free_coins_held, idempotency_key)
      VALUES ('big', 'large_h', 'MATCH_HOLD', $1::bigint, $1::bigint, 'large_h')`, [amount]);
    const res = await pool.query(`SELECT w.free_coins_remaining, w.host_earnings_withdrawable_coins,
      w.sub_agents_earnings_withdrawable_coins, h.free_coins_held FROM wallet_accounts w JOIN ledger_holds h USING (uid)`);
    assert.deepEqual(Object.values(res.rows[0]), [amount, amount, amount, amount]);
    await assert.rejects(pool.query('UPDATE wallet_accounts SET free_coins_remaining = points_balance + 1'),
      (err) => err.code === '23514' && err.constraint === 'wallet_free_coins_within_balance');
  } finally {
    if (pool) await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${name}`);
    await admin.end();
  }
});
