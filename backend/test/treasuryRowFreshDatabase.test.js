// A fresh database could not send its first gift.
//
// With MONEY_ACCOUNT_READONLY on - a flag on the launch page in docs/FLAG_REGISTER.md - a money
// transaction may not create the accounts it touches. Every gift and every charge credits the platform
// treasury through `_moneyEnsure(client, { uid: PLATFORM_TREASURY_UID })`, and nothing created that
// row: not a migration, not the seed, not startup. The old upsert created it on the first charge a
// database ever took, which is why every database that had traded had it and nobody saw this. On a
// database built from the migrations alone, the first gift ever sent answered 409 ACCOUNT_NOT_FOUND.
// Measured on a clean seed on 18 December: 100% of gift sends and 100% of boost purchases failed, at
// every concurrency level.
//
// Migration 060 inserts the row, the migration runner refuses to serve when it is missing and the flag
// is on, and the first test below is the defect and its fix in one: a fresh schema, migrations only, no
// seed, the flag on, and a gift that succeeds.
//
// The rest of the file pins the two things that make that fix real rather than plausible:
//   * the migration is idempotent - a database that already has the row keeps every value it has;
//   * the row it writes is the row `_ensureUserTx` writes, compared column by column, so the two
//     cannot drift while both look right on their own.
//
// Runs only when AUDIT_PG_URL or DATABASE_URL is set, like the other database-backed tests; the two
// fake-client tests above run everywhere.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import pg from 'pg';
import { createLedgerStore, COINS_PER_USD } from '../src/ledgerStore.js';
import { PostgresLedgerStore } from '../src/ledger/postgresLedgerStore.js';
import { runMigrations, assertTreasuryRow } from '../src/migrator.js';
import { PLATFORM_TREASURY_UID, moneyAccountReadOnly } from '../src/ledger/sharedLedgerHelpers.js';
import { BOOST_ENTRY_TYPE, BOOST_PRICE_COINS } from '../src/boost.js';
import { closePoolAndDropDatabase } from './helpers/pgTeardown.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';
const here = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION_060 = path.join(here, '..', 'migrations', '060_platform_treasury_row.sql');
const SERVER = path.join(here, '..', 'src', 'server.js');

async function freshDatabase(prefix) {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const name = `${prefix}_${process.pid}_${Date.now().toString(36)}`;
  const url = new URL(URL_DB);
  url.pathname = `/${name}`;
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const pool = new pg.Pool({ connectionString: url.toString(), max: 4 });
  return { name, url: url.toString(), pool };
}

async function dropDatabase({ name, pool }) {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect().catch(() => {});
  await closePoolAndDropDatabase({ admin, pool, name });
  await admin.end().catch(() => {});
}

const treasury = async (pool) => {
  const res = await pool.query(
    `SELECT u.*, w.points_balance, w.platform_revenue_coins
       FROM users u JOIN wallet_accounts w USING (uid) WHERE u.uid = $1`,
    [PLATFORM_TREASURY_UID]
  );
  return res.rows[0] || null;
};

// --- no database: the flag and the assertion on their own -------------------

function fakeClient({ users = 1, wallets = 1 } = {}) {
  const queries = [];
  return {
    queries,
    async query(sql) {
      queries.push(String(sql).replace(/\s+/g, ' ').trim());
      return { rows: [{ user_rows: users, wallet_rows: wallets }] };
    }
  };
}

test('the flag is read in one place, and it is off unless it is set', () => {
  assert.equal(moneyAccountReadOnly({}), false);
  assert.equal(moneyAccountReadOnly({ MONEY_ACCOUNT_READONLY: '' }), false);
  assert.equal(moneyAccountReadOnly({ MONEY_ACCOUNT_READONLY: 'false' }), false);
  assert.equal(moneyAccountReadOnly({ MONEY_ACCOUNT_READONLY: 'no' }), false);
  assert.equal(moneyAccountReadOnly({ MONEY_ACCOUNT_READONLY: 'true' }), true);
  assert.equal(moneyAccountReadOnly({ MONEY_ACCOUNT_READONLY: '1' }), true);
  assert.equal(moneyAccountReadOnly({ MONEY_ACCOUNT_READONLY: ' TRUE ' }), true);
});

test('with the flag off the treasury row is not even read; with it on, a missing row is refused by name', async () => {
  const off = fakeClient({ users: 0, wallets: 0 });
  assert.deepEqual(await assertTreasuryRow(off, { requireTreasuryRow: false }), { checked: false });
  assert.equal(off.queries.length, 0, 'flag off: no query, so a boot is exactly what it was before this check');

  const on = fakeClient();
  assert.deepEqual(await assertTreasuryRow(on, { requireTreasuryRow: true }), { checked: true });
  assert.equal(on.queries.length, 1, 'one statement, both rows');

  const missingUser = fakeClient({ users: 0, wallets: 1 });
  await assert.rejects(
    () => assertTreasuryRow(missingUser, { requireTreasuryRow: true }),
    (err) => err.code === 'TREASURY_ROW_MISSING'
      && err.details.missing.join(',') === 'users'
      && /060_platform_treasury_row\.sql/.test(err.message),
    'a treasury with no account row is refused, and the message names the migration that creates it'
  );

  const missingWallet = fakeClient({ users: 1, wallets: 0 });
  await assert.rejects(
    () => assertTreasuryRow(missingWallet, { requireTreasuryRow: true }),
    (err) => err.code === 'TREASURY_ROW_MISSING' && err.details.missing.join(',') === 'wallet_accounts',
    'a treasury account with no wallet is the same 409 one statement later'
  );
});

// --- against a real PostgreSQL ---------------------------------------------

test('a database built from the migrations alone sends its first gift and buys its first boost with MONEY_ACCOUNT_READONLY on', { skip, timeout: 180_000 }, async () => {
  const db = await freshDatabase('huh_treasury_gift');
  let store = null;
  try {
    // The deploy path, on an empty database: the migrations and nothing else. No seed, no fixture.
    const run = await runMigrations(db.pool, { requireTreasuryRow: true });
    assert.equal(run.skipped.length, 0, 'every migration applies to an empty database');
    assert.deepEqual(run.treasury, { checked: true }, 'the migrations alone leave the treasury row the flag requires');

    const row = await treasury(db.pool);
    assert.ok(row, 'migration 060 inserts the treasury row');
    assert.equal(row.display_name, 'خزينة المنصة');
    assert.equal(row.admin_role, 'SUPER_ADMIN');
    assert.equal(row.is_admin, true);
    assert.equal(Number(row.platform_revenue_coins), 0, 'and it starts at zero');

    store = await createLedgerStore({
      ...process.env,
      DATABASE_URL: db.url,
      NODE_ENV: 'test',
      MONEY_ACCOUNT_READONLY: 'true',
      FIRST_PURCHASE_BONUS_PERCENT: '0',
      RANK_GIFT_DISCOUNT_ENABLED: 'false',
      PAYOUT_SETTLEMENT_HOLD_HOURS: '0'
    });
    assert.ok(store.pool, 'the test must run against the Postgres store, not the memory one');
    // `createLedgerStore` already ran `init()` - the migrations and the treasury check - so the store
    // existing at all is the flag-on boot succeeding against a database that only the migrations built.

    const adult = async (uid) => {
      await store.ensureUser({ uid, displayName: uid });
      await store.submitAgeVerification({ uid, displayName: uid, dob: '1990-01-01', acceptedTermsAt: Date.now(), acceptedPrivacyAt: Date.now() });
      await store.reviewAgeVerification({ reviewerUid: 'treasury_admin', targetUid: uid, decision: 'APPROVED' });
    };
    await adult('treasury_fan');
    await adult('treasury_host');
    await store.creditPlayPurchase({
      uid: 'treasury_fan', packageId: 'com.ayer.pkg', productId: 'coins_pack', coinsCredited: 1000,
      priceUsd: 1000 / COINS_PER_USD, purchaseToken: 'tok_treasury_fan', orderId: 'ord_treasury_fan', purchaseState: 1, acknowledged: true
    });
    await store.adminSetUserRolesAndCommission({
      reviewerAdminRole: 'SUPER_ADMIN', reviewerUid: 'system_auth_claims', targetUid: 'treasury_host',
      isHost: true, hostCommissionPercent: 60, agentCommissionPercent: 5
    });

    // The defect: this call answered 409 ACCOUNT_NOT_FOUND on main at 5771ecc, because the charge
    // credits the treasury and the treasury row did not exist.
    const beforeGift = Number((await treasury(db.pool)).platform_revenue_coins);
    const gift = await store.sendGiftAtomic({
      senderUid: 'treasury_fan', recipientUid: 'treasury_host', giftId: 'gift_diamond', coinsCost: 100, idempotencyKey: 'treasury_gift_1'
    });
    assert.ok(gift, 'the first gift on a fresh database succeeded');
    const afterGift = Number((await treasury(db.pool)).platform_revenue_coins);
    assert.ok(afterGift > beforeGift, `the gift credited the treasury: ${beforeGift} -> ${afterGift}`);
    const revenueRows = await db.pool.query(
      `SELECT count(*)::int AS n FROM ledger_entries WHERE uid = $1 AND entry_type = 'PLATFORM_REVENUE'`,
      [PLATFORM_TREASURY_UID]
    );
    assert.equal(revenueRows.rows[0].n, 1, 'and wrote the ledger row that records the move');

    // The boost is the same charge on a different route: `spendCoins` credits the treasury too.
    const beforeBoost = Number((await treasury(db.pool)).platform_revenue_coins);
    await store.spendCoins({
      uid: 'treasury_fan', amount: BOOST_PRICE_COINS, entryType: BOOST_ENTRY_TYPE, description: 'تعزيز', idempotencyKey: 'treasury_boost_1'
    });
    assert.equal(
      Number((await treasury(db.pool)).platform_revenue_coins),
      beforeBoost + BOOST_PRICE_COINS,
      'the boost credited the treasury in full'
    );
  } finally {
    if (store?.pool && store.pool !== db.pool) await store.pool.end().catch(() => {});
    await dropDatabase(db);
  }
});

test('running the treasury migration again creates nothing and overwrites nothing', { skip, timeout: 180_000 }, async () => {
  const db = await freshDatabase('huh_treasury_idempotent');
  try {
    await runMigrations(db.pool);
    // A database that has traded: the balance is real money and the row has been edited since it was
    // created. An INSERT that "fixed" the row here would rewrite a figure the ledger reconciles.
    await db.pool.query(
      `UPDATE users SET display_name = 'treasury renamed by hand' WHERE uid = $1`,
      [PLATFORM_TREASURY_UID]
    );
    await db.pool.query(
      `UPDATE wallet_accounts SET platform_revenue_coins = 4321 WHERE uid = $1`,
      [PLATFORM_TREASURY_UID]
    );
    const before = await treasury(db.pool);

    const sql = readFileSync(MIGRATION_060, 'utf8');
    await db.pool.query(sql);
    await db.pool.query(sql);

    const after = await treasury(db.pool);
    assert.equal(after.display_name, before.display_name, 'the name the database had is the name it keeps');
    assert.equal(Number(after.platform_revenue_coins), 4321, 'and the balance is untouched');
    assert.equal(after.admin_role, before.admin_role);
    const counts = await db.pool.query(
      `SELECT (SELECT count(*) FROM users WHERE uid = $1)::int AS users,
              (SELECT count(*) FROM wallet_accounts WHERE uid = $1)::int AS wallets`,
      [PLATFORM_TREASURY_UID]
    );
    assert.deepEqual(counts.rows[0], { users: 1, wallets: 1 }, 'one row in each table, not two');
  } finally {
    await dropDatabase(db);
  }
});

test('the row the migration writes is the row _ensureUserTx writes for the treasury uid', { skip, timeout: 180_000 }, async () => {
  const db = await freshDatabase('huh_treasury_parity');
  let store = null;
  try {
    await runMigrations(db.pool);
    const fromMigration = await treasury(db.pool);
    assert.ok(fromMigration);

    // The row the code would write, on the same database: the migration's row has to be that row, or
    // the two disagree the moment someone compares them and nobody notices until a charge refuses.
    store = await createLedgerStore({ ...process.env, DATABASE_URL: db.url, NODE_ENV: 'test' });
    await db.pool.query(`DELETE FROM wallet_accounts WHERE uid = $1`, [PLATFORM_TREASURY_UID]);
    await db.pool.query(`DELETE FROM users WHERE uid = $1`, [PLATFORM_TREASURY_UID]);
    const client = await db.pool.connect();
    let fromCode;
    try {
      await client.query('BEGIN');
      await store._ensureUserTx(client, { uid: PLATFORM_TREASURY_UID });
      fromCode = await treasury(client);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
    assert.ok(fromCode, 'the code created the row inside the transaction it rolled back');

    // Every column except the two timestamps, which are NOW() on both sides and cannot be equal.
    const columns = Object.keys(fromMigration).filter((c) => c !== 'created_at' && c !== 'updated_at');
    const diff = columns.filter((c) => String(fromMigration[c]) !== String(fromCode[c]))
      .map((c) => `${c}: migration=${JSON.stringify(fromMigration[c])} code=${JSON.stringify(fromCode[c])}`);
    assert.deepEqual(diff, [], `migration 060 disagrees with _ensureUserTx:\n  ${diff.join('\n  ')}`);
  } finally {
    if (store?.pool && store.pool !== db.pool) await store.pool.end().catch(() => {});
    await dropDatabase(db);
  }
});

test('the startup check refuses to serve a database with no treasury row while the flag is on', { skip, timeout: 180_000 }, async () => {
  const db = await freshDatabase('huh_treasury_boot');
  const pools = [];
  try {
    await runMigrations(db.pool);
    await db.pool.query(`DELETE FROM wallet_accounts WHERE uid = $1`, [PLATFORM_TREASURY_UID]);
    await db.pool.query(`DELETE FROM users WHERE uid = $1`, [PLATFORM_TREASURY_UID]);

    // The store directly, with a pool this test owns: `createLedgerStore` runs `init()` itself and
    // throws before it returns, which leaves the pool it made unreachable and the database unable to
    // drop. The check under test is `init()`'s, so the store is what the test builds.
    const flaggedPool = new pg.Pool({ connectionString: db.url, max: 2 });
    pools.push(flaggedPool);
    const flagged = new PostgresLedgerStore({ pool: flaggedPool, env: { ...process.env, MONEY_ACCOUNT_READONLY: 'true' } });
    await assert.rejects(
      () => flagged.init(),
      (err) => err.code === 'TREASURY_ROW_MISSING' && /060_platform_treasury_row\.sql/.test(err.message),
      'with the flag on and no treasury row, the store does not initialise at all'
    );

    // The same database, the flag off: the old path still creates the row itself, so a boot behaves
    // exactly as it did before this check existed. A fix that refused here would have changed the
    // default configuration, which is the one thing this flag must not do.
    const unflaggedPool = new pg.Pool({ connectionString: db.url, max: 2 });
    pools.push(unflaggedPool);
    const unflagged = new PostgresLedgerStore({ pool: unflaggedPool, env: { ...process.env, MONEY_ACCOUNT_READONLY: '' } });
    const init = await unflagged.init();
    assert.deepEqual(init.migrations.treasury, { checked: false });
  } finally {
    for (const p of pools) await p.end().catch(() => {});
    await dropDatabase(db);
  }
});

test('a server booted with the flag on and no treasury row exits instead of serving', { skip, timeout: 120_000 }, async () => {
  const db = await freshDatabase('huh_treasury_server');
  let child = null;
  try {
    await runMigrations(db.pool);
    await db.pool.query(`DELETE FROM wallet_accounts WHERE uid = $1`, [PLATFORM_TREASURY_UID]);
    await db.pool.query(`DELETE FROM users WHERE uid = $1`, [PLATFORM_TREASURY_UID]);

    child = spawn(process.execPath, [SERVER], {
      env: {
        ...process.env,
        PORT: '0',
        NODE_ENV: 'development',
        DATA_FILE: '',
        DATABASE_URL: db.url,
        MONEY_ACCOUNT_READONLY: 'true',
        // Deliberately unset: the treasury check is fatal on its own. A boot that only exits when
        // somebody remembered a second flag is a boot that serves a broken money path by default.
        BOOT_EXIT_ON_STORE_FAILURE: '',
        LIVEKIT_URL: 'wss://test.livekit.local',
        LIVEKIT_API_KEY: 'lk_test_key',
        LIVEKIT_API_SECRET: 'lk-test',
        ALLOW_DEV_AUTH: 'false'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let output = '';
    child.stdout.on('data', (d) => { output += String(d); });
    child.stderr.on('data', (d) => { output += String(d); });
    const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
    const result = await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve(null), 20_000))]);
    assert.ok(result, `the process was still running 20 s after a missing treasury row: that is the defect this check closes. Output: ${output.slice(-800)}`);
    assert.notEqual(result.code, 0, `the process must not exit 0 when the treasury row is missing; it exited ${result.code}`);
    assert.match(output, /treasury_row_missing/, `the fatal line is missing. Output: ${output.slice(-800)}`);
    assert.match(output, /060_platform_treasury_row\.sql/, 'the line does not say which migration creates the row');
    assert.equal(result.signal, null, 'the process exited on its own, not because the test killed it');
    // The port does open for the few hundred milliseconds the store takes to initialise - every store
    // failure behaves that way, because the listen does not wait for the store - and `/ready` fails on
    // the same promise while it is open. What this test pins is the part that changes: the process
    // exits instead of staying up with a money path that answers 409 to every charge.
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await dropDatabase(db);
  }
});
