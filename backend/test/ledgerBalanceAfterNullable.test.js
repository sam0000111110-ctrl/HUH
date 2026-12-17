// Migration 058 relaxes ledger_entries.balance_after for one entry type and keeps it strict for every
// other. The charge that writes a PLATFORM_REVENUE row stops holding the treasury's wallet row, so it
// can no longer record an exact running balance, and a number that looks exact in an audit column and is
// wrong by up to the recompute interval is worse than an honest NULL.
//
// These cases hold the rule on a real server: NULL is allowed only for PLATFORM_REVENUE, every other
// type still needs a non-negative balance, and nothing renders a treasury row as a balance of zero.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PostgresLedgerStore } from '../src/ledgerStore.js';
import { runMigrations } from '../src/migrator.js';
import { closePoolAndDropDatabase } from './helpers/pgTeardown.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';
const TREASURY = 'PLATFORM_TREASURY';

async function withDatabase(prefix, fn) {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const name = `${prefix}_${process.pid}_${Date.now().toString(36)}`;
  const freshUrl = new URL(URL_DB);
  freshUrl.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: freshUrl.toString(), max: 4 });
    await runMigrations(pool);
    await fn({ pool });
  } finally {
    await closePoolAndDropDatabase({ admin, pool, name }).catch((err) => { throw err; });
    await admin.end().catch(() => {});
  }
}

async function insertEntry(pool, { uid = TREASURY, entryType, balanceAfter, key }) {
  return pool.query(
    `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, description, metadata)
     VALUES (gen_random_uuid()::text, $1, $2, $3, 5, $4, $5, 'test', '{}'::jsonb)`,
    [uid, entryType, entryType, balanceAfter, key]
  );
}

test('a PLATFORM_REVENUE row may record no balance at all', { skip }, async () => {
  await withDatabase('ledger_null_ok', async ({ pool }) => {
    await pool.query(`INSERT INTO users (uid, display_name) VALUES ($1, 'treasury') ON CONFLICT DO NOTHING`, [TREASURY]);
    await insertEntry(pool, { entryType: 'PLATFORM_REVENUE', balanceAfter: null, key: 'rev_null_1' });
    const res = await pool.query(`SELECT balance_after FROM ledger_entries WHERE idempotency_key = 'rev_null_1'`);
    assert.equal(res.rows[0].balance_after, null, 'stored as NULL, not as zero');
  });
});

test('every other entry type still has to record a non-negative balance', { skip }, async () => {
  await withDatabase('ledger_null_other', async ({ pool }) => {
    await pool.query(`INSERT INTO users (uid, display_name) VALUES ('u1', 'u1') ON CONFLICT DO NOTHING`);
    await assert.rejects(
      () => insertEntry(pool, { uid: 'u1', entryType: 'GIFT_SENT', balanceAfter: null, key: 'gift_null_1' }),
      (e) => e.code === '23514',
      'a gift row with no balance is refused by the constraint'
    );
    await assert.rejects(
      () => insertEntry(pool, { uid: 'u1', entryType: 'GIFT_SENT', balanceAfter: -1, key: 'gift_neg_1' }),
      (e) => e.code === '23514',
      'and so is a negative one'
    );
    await insertEntry(pool, { uid: 'u1', entryType: 'GIFT_SENT', balanceAfter: 0, key: 'gift_zero_1' });
  });
});

test('a negative treasury balance is still refused', { skip }, async () => {
  await withDatabase('ledger_null_neg', async ({ pool }) => {
    await pool.query(`INSERT INTO users (uid, display_name) VALUES ($1, 'treasury') ON CONFLICT DO NOTHING`, [TREASURY]);
    await assert.rejects(
      () => insertEntry(pool, { entryType: 'PLATFORM_REVENUE', balanceAfter: -5, key: 'rev_neg_1' }),
      (e) => e.code === '23514'
    );
  });
});

test('the wallet summary reports a treasury row with no balance as null, not as zero', { skip }, async () => {
  await withDatabase('ledger_null_payload', async ({ pool }) => {
    const store = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test', BANK_ENCRYPTION_KEY: 'k'.repeat(32) } });
    await store.ensureUser({ uid: TREASURY, displayName: 'treasury' });
    await insertEntry(pool, { entryType: 'PLATFORM_REVENUE', balanceAfter: null, key: 'rev_payload_1' });
    const summary = await store.getWalletSummary(TREASURY, 10);
    const row = summary.transactions.find((t) => t.idempotencyKey === 'rev_payload_1');
    assert.ok(row, 'the row is in the summary');
    assert.equal(row.balanceAfter, null, 'Number(null) is 0, which would show a treasury row a balance of zero');
  });
});
