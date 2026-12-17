// The charge that writes a PLATFORM_REVENUE row has two paths, and the flag decides which one runs.
// Off, it must be the old path down to the statements it issues - including the UPDATE that moves the
// treasury wallet row, which is the row this whole change exists to stop touching. A test that only
// compared "the sequence did not change" would pass if both sides lost that statement together, so the
// treasury UPDATE is asserted by name, not by shape.
//
// On, the charge must issue no treasury lock and no treasury update, record NULL rather than a number
// it did not read, and the snapshot must be able to rebuild the total from the ledger it wrote.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { runMigrations } from '../src/migrator.js';
import { PostgresLedgerStore } from '../src/ledgerStore.js';
import { closePoolAndDropDatabase } from './helpers/pgTeardown.js';
import { createPlatformRevenueSnapshot } from '../src/platformRevenueSnapshot.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';
const TREASURY = '__platform__';

const TREASURY_UPDATE =
  'UPDATE wallet_accounts SET platform_revenue_coins = platform_revenue_coins + $1, updated_at = NOW() WHERE uid = $2 RETURNING *';
const TREASURY_LOCK = 'SELECT * FROM wallet_accounts WHERE uid = $1 FOR UPDATE';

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
    await pool.query(`INSERT INTO users (uid, display_name) VALUES ($1, 'treasury') ON CONFLICT DO NOTHING`, [TREASURY]);
    await fn({ pool });
  } finally {
    await closePoolAndDropDatabase({ admin, pool, name }).catch((err) => { throw err; });
    await admin.end().catch(() => {});
  }
}

/** Runs one treasury credit, recording every statement it issues in order. */
async function charge({ pool, env, key = 'charge-1', amount = 5 }) {
  const store = new PostgresLedgerStore({ pool, env });
  const log = [];
  const client = await pool.connect();
  try {
    const rec = {
      query: (text, params) => {
        log.push({ text: String(text).replace(/\s+/g, ' ').trim(), params });
        return client.query(text, params);
      }
    };
    await client.query('BEGIN');
    await store._creditPlatformRevenueTx(rec, { amount, idempotencyKey: key, description: 'gift' });
    await client.query('COMMIT');
  } finally {
    client.release();
  }
  return log;
}

const texts = (log) => log.map((s) => s.text);

/** Every statement the charge can issue, by the thing it does. Anything unknown prints itself. */
function kind(text) {
  if (text.startsWith('INSERT INTO users')) return 'insert-users';
  if (text.startsWith('INSERT INTO wallet_accounts')) return 'ensure-wallet';
  if (text === 'SELECT * FROM users WHERE uid = $1 FOR UPDATE') return 'lock-user';
  if (text === TREASURY_LOCK) return 'lock-wallet';
  if (text.startsWith('INSERT INTO ledger_entries')) return 'insert-ledger';
  if (text === TREASURY_UPDATE) return 'update-treasury';
  return `other: ${text.slice(0, 40)}`;
}

test('flag off: the charge still moves the treasury row, statement for statement', { skip }, async () => {
  await withDatabase('prs_charge_off', async ({ pool }) => {
    const log = await charge({ pool, env: {} });
    const seq = texts(log);

    assert.deepEqual(seq.map(kind), [
      'insert-users',
      'ensure-wallet',
      'lock-user',
      'lock-wallet',
      'insert-ledger',
      'update-treasury'
    ], 'the flag-off path is the old path, in the old order');

    // Named, not inferred: this is the statement the flag exists to remove, and it has to be here
    // while the flag is off.
    assert.ok(
      seq.includes(TREASURY_UPDATE),
      'flag off must still run the treasury UPDATE: UPDATE wallet_accounts SET platform_revenue_coins = ...'
    );

    const insert = log.find((s) => s.text.startsWith('INSERT INTO ledger_entries'));
    assert.equal(insert.params[3], 5, 'flag off records the balance it read');

    const { rows } = await pool.query(
      `SELECT balance_after FROM ledger_entries WHERE idempotency_key = 'charge-1'`
    );
    assert.equal(Number(rows[0].balance_after), 5);
    const wallet = await pool.query(`SELECT platform_revenue_coins FROM wallet_accounts WHERE uid = $1`, [TREASURY]);
    assert.equal(Number(wallet.rows[0].platform_revenue_coins), 5);
  });
});

test('flag on: no treasury lock, no treasury update, and an honest NULL', { skip }, async () => {
  await withDatabase('prs_charge_on', async ({ pool }) => {
    const env = { PLATFORM_REVENUE_SNAPSHOT_ENABLED: 'true' };
    const log = await charge({ pool, env });
    const seq = texts(log);

    assert.ok(!seq.includes(TREASURY_UPDATE), 'the flag-on path must not run the treasury UPDATE');
    assert.ok(!seq.includes(TREASURY_LOCK), 'and must not lock the treasury wallet row');
    assert.ok(
      !seq.some((s) => s.includes('wallet_accounts')),
      'nothing in the flagged charge touches a wallet row'
    );

    const insert = log.find((s) => s.text.startsWith('INSERT INTO ledger_entries'));
    assert.ok(insert.text.includes(",$3,NULL,$4,"), 'the row records NULL rather than a number it did not read');
    assert.equal(insert.params.length, 8, 'and binds no balance at all');

    const { rows } = await pool.query(
      `SELECT balance_after FROM ledger_entries WHERE idempotency_key = 'charge-1'`
    );
    assert.equal(rows[0].balance_after, null);
  });
});

test('flag on: the snapshot rebuilds the total from what the charge wrote', { skip }, async () => {
  await withDatabase('prs_charge_snapshot', async ({ pool }) => {
    const env = { PLATFORM_REVENUE_SNAPSHOT_ENABLED: 'true' };
    await charge({ pool, env, key: 'g1', amount: 5 });
    await charge({ pool, env, key: 'g2', amount: 7 });
    // A repeated key must not count twice, exactly as the wallet update never did.
    await charge({ pool, env, key: 'g2', amount: 7 });

    const snap = createPlatformRevenueSnapshot({
      pool,
      env,
      metrics: { inc() {} },
      logger: { info() {}, warn() {}, error() {} }
    });
    const rebuilt = await snap.rebuild();
    assert.equal(rebuilt.total, 12, 'the ledger the charge wrote is the total');

    const ticked = await snap.tick();
    assert.equal(ticked.total, 12);
  });
});

test('a reversal clamps against the ledger when the flag is on, not the column it no longer moves', { skip }, async () => {
  await withDatabase('prs_reversal', async ({ pool }) => {
    const on = { PLATFORM_REVENUE_SNAPSHOT_ENABLED: 'true' };
    await charge({ pool, env: on, key: 'rev-on', amount: 5 });
    const walletOn = await pool.query(`SELECT platform_revenue_coins FROM wallet_accounts WHERE uid = $1`, [TREASURY]);
    assert.equal(Number(walletOn.rows[0]?.platform_revenue_coins ?? 0), 0, 'the flagged charge moved no column');

    const storeOn = new PostgresLedgerStore({ pool, env: on });
    const clientOn = await pool.connect();
    try {
      assert.equal(await storeOn._reversablePlatformRevenueTx(clientOn), 5, 'the ledger says the treasury holds 5');
    } finally {
      clientOn.release();
    }

    // The same helper on the old path reads the column the charge still moves.
    await withDatabase('prs_reversal_off', async ({ pool: pool2 }) => {
      await charge({ pool: pool2, env: {}, key: 'rev-off', amount: 5 });
      const storeOff = new PostgresLedgerStore({ pool: pool2, env: {} });
      const clientOff = await pool2.connect();
      try {
        assert.equal(await storeOff._reversablePlatformRevenueTx(clientOff), 5, 'off, the column holds the same 5');
      } finally {
        clientOff.release();
      }
    });
  });
});
