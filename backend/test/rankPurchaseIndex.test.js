// The rank score and the leaderboard both sum an account's purchases with
//
//   SELECT SUM(coins_credited) FROM iap_transactions WHERE uid = $1 AND NOT is_voided
//
// and iap_transactions carried no index on `uid`, so each of those reads was a sequential scan of
// the whole table. `getUserRank` pays it once per call; `getCreatorLeaderboard` pays it once per
// account, which at 20,000 accounts with 60,000 purchases did not finish inside 120 seconds, and
// the server cancels a statement at 5 s, so that endpoint answered 500 to every caller.
//
// Migration 056 adds the index. Three things have to stay true for it to help: the migration
// creates it, a fresh database built from sql/schema.sql has it too (schemaDrift checks the index
// names, this file checks the shape), and the planner can use it for exactly the predicate the rank
// code writes. The last one is checked with a plan rather than a wall clock: a wall clock on a test
// database's handful of rows measures nothing, and would pass with the index dropped.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { runMigrations } from '../src/migrator.js';
import { pgSkipReason, pgTestUrl } from './helpers/pgTestConfig.js';

const backend = join(import.meta.dirname, '..');
const CREATE = /CREATE INDEX IF NOT EXISTS idx_iap_transactions_uid ON iap_transactions \(uid\)/;

test('migration 056 creates the uid index the rank score reads', () => {
  const sql = readFileSync(join(backend, 'migrations', '056_iap_transactions_uid_index.sql'), 'utf8');
  assert.match(sql, CREATE);
});

test('a fresh database from schema.sql gets the same index', () => {
  const schema = readFileSync(join(backend, 'sql', 'schema.sql'), 'utf8');
  assert.match(schema, CREATE);
});

test('the migrated database has the index and the planner uses it for the rank predicate', {
  skip: pgSkipReason(),
  timeout: 120_000
}, async () => {
  const pool = new pg.Pool({ connectionString: pgTestUrl() });
  try {
    await runMigrations(pool);

    const found = await pool.query(
      `SELECT indexdef FROM pg_indexes WHERE tablename = 'iap_transactions' AND indexname = 'idx_iap_transactions_uid'`
    );
    assert.equal(found.rowCount, 1, 'the migrations leave the index on iap_transactions');
    assert.match(found.rows[0].indexdef, /\(uid\)/);

    // A sequential scan is made expensive for this transaction only, so the planner has to reach
    // for an index if one can serve the predicate. That is what proves the index is usable for the
    // statement the rank code runs, rather than merely present under a name.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL enable_seqscan = off');
      const plan = await client.query(
        `EXPLAIN SELECT COALESCE((SELECT SUM(coins_credited) FROM iap_transactions WHERE uid = 'plan_probe' AND NOT is_voided), 0)::bigint AS packs`
      );
      await client.query('ROLLBACK');
      const text = plan.rows.map((row) => row['QUERY PLAN']).join('\n');
      assert.match(text, /idx_iap_transactions_uid/, `the rank predicate is served by the index:\n${text}`);
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
});
