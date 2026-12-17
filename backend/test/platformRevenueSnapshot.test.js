// The treasury total is a cache over sum(delta) of PLATFORM_REVENUE ledger rows, so every claim it
// makes has to be checked against the ledger on a real server: a tick adds only what appeared since
// the high-water mark, a stale cache is rebuilt rather than trusted, a rebuild that finds a
// disagreement corrects it and counts the correction in the same run, and a reader never serves a
// cache older than its maximum age.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { runMigrations } from '../src/migrator.js';
import { closePoolAndDropDatabase } from './helpers/pgTeardown.js';
import {
  createPlatformRevenueSnapshot,
  platformRevenueSnapshotEnabled,
  DRIFT_COUNTER,
  PLATFORM_REVENUE_SNAPSHOT_FLAG
} from '../src/platformRevenueSnapshot.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';
const TREASURY = '__platform__';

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

async function revenue(pool, delta, key) {
  await pool.query(
    `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, description, metadata)
     VALUES (gen_random_uuid()::text, $1, 'PLATFORM_REVENUE', 'PLATFORM_REVENUE', $2, NULL, $3, 'gift', '{}'::jsonb)`,
    [TREASURY, delta, key]
  );
}

async function otherEntry(pool, delta, key) {
  await pool.query(
    `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, description, metadata)
     VALUES (gen_random_uuid()::text, $1, 'PURCHASE', 'POINTS', $2, $2, $3, 'pack', '{}'::jsonb)`,
    [TREASURY, delta, key]
  );
}

function snapshot(pool, overrides = {}) {
  const counted = [];
  const snap = createPlatformRevenueSnapshot({
    pool,
    metrics: { inc: (name) => counted.push(name) },
    logger: { info() {}, warn() {}, error() {} },
    ...overrides
  });
  return { snap, counted };
}

async function storedRow(pool) {
  const { rows } = await pool.query(
    `SELECT total_coins, last_entry_id FROM platform_revenue_totals WHERE id = 'treasury'`
  );
  return { total: Number(rows[0].total_coins), hwm: Number(rows[0].last_entry_id) };
}

test('a tick folds in only the rows that appeared since the high-water mark', { skip }, async () => {
  await withDatabase('prs_tick', async ({ pool }) => {
    await revenue(pool, 100, 'g1');
    await revenue(pool, 50, 'g2');
    await otherEntry(pool, 9999, 'p1'); // not treasury revenue, must never be counted
    const { snap, counted } = snapshot(pool);

    const first = await snap.tick();
    assert.equal(first.mode, 'incremental');
    assert.equal(first.total, 150);
    assert.deepEqual(counted, []);

    await revenue(pool, 25, 'g3');
    const second = await snap.tick();
    assert.equal(second.total, 175);
    assert.equal((await storedRow(pool)).total, 175);

    const third = await snap.tick();
    assert.equal(third.mode, 'noop', 'a tick with nothing new must not add anything');
    assert.equal(third.total, 175);
  });
});

test('a cache older than the maximum age is rebuilt instead of trusted', { skip }, async () => {
  await withDatabase('prs_stale', async ({ pool }) => {
    await revenue(pool, 400, 's1');
    const { snap } = snapshot(pool);
    await snap.tick();
    assert.equal((await storedRow(pool)).total, 400);

    await pool.query(
      `UPDATE platform_revenue_totals SET updated_at = NOW() - INTERVAL '10 minutes' WHERE id = 'treasury'`
    );
    await revenue(pool, 60, 's2');
    const stale = await snap.tick();
    assert.equal(stale.mode, 'rebuild-stale', 'a stale cache takes the rebuild path');
    assert.equal(stale.total, 460);
  });
});

test('a rebuild that finds a disagreement corrects it and counts the drift in the same run', { skip }, async () => {
  await withDatabase('prs_drift', async ({ pool }) => {
    await revenue(pool, 300, 'd1');
    await revenue(pool, 200, 'd2');
    const { snap, counted } = snapshot(pool);
    await snap.tick();

    // A cache that lost a row: exactly the failure this table exists to survive.
    await pool.query(`UPDATE platform_revenue_totals SET total_coins = 300 WHERE id = 'treasury'`);

    const repaired = await snap.rebuild();
    assert.equal(repaired.corrected, true);
    assert.equal(repaired.drift, 200);
    assert.equal(repaired.total, 500);
    assert.deepEqual(counted, [DRIFT_COUNTER], 'the correction is counted, not silent');
    assert.equal((await storedRow(pool)).total, 500, 'and written in the same run');

    const clean = await snap.rebuild();
    assert.equal(clean.corrected, false);
    assert.deepEqual(counted, [DRIFT_COUNTER], 'a rebuild that agrees counts nothing');
  });
});

test('a run the schedule missed is repaired by the next rebuild', { skip }, async () => {
  await withDatabase('prs_missed', async ({ pool }) => {
    await revenue(pool, 70, 'm1');
    const { snap } = snapshot(pool);
    await snap.tick();
    // Two gifts land while no tick runs.
    await revenue(pool, 70, 'm2');
    await revenue(pool, 70, 'm3');
    assert.equal((await storedRow(pool)).total, 70, 'the cache is behind, as a missed run leaves it');

    const repaired = await snap.rebuild();
    assert.equal(repaired.corrected, true);
    assert.equal(repaired.total, 210);
    assert.equal((await storedRow(pool)).hwm, (await storedRow(pool)).hwm);
    const { rows } = await pool.query(`SELECT MAX(id)::bigint AS m FROM ledger_entries`);
    assert.equal((await storedRow(pool)).hwm, Number(rows[0].m), 'the high-water mark catches up too');
  });
});

test('a reader never serves a cache older than the maximum age', { skip }, async () => {
  await withDatabase('prs_read', async ({ pool }) => {
    await revenue(pool, 120, 'r1');
    const { snap } = snapshot(pool);
    await snap.tick();

    const fresh = await snap.total();
    assert.equal(fresh.source, 'snapshot');
    assert.equal(fresh.total, 120);

    await pool.query(
      `UPDATE platform_revenue_totals SET updated_at = NOW() - INTERVAL '10 minutes' WHERE id = 'treasury'`
    );
    await revenue(pool, 30, 'r2');
    const stale = await snap.total();
    assert.equal(stale.source, 'live-sum', 'a stale cache is summed, not served');
    assert.equal(stale.total, 150);
  });
});

test('the flag is off unless it says true or 1, and off means nothing starts', { skip }, async () => {
  assert.equal(platformRevenueSnapshotEnabled({}), false);
  assert.equal(platformRevenueSnapshotEnabled({ [PLATFORM_REVENUE_SNAPSHOT_FLAG]: 'on' }), false);
  assert.equal(platformRevenueSnapshotEnabled({ [PLATFORM_REVENUE_SNAPSHOT_FLAG]: 'yes' }), false);
  assert.equal(platformRevenueSnapshotEnabled({ [PLATFORM_REVENUE_SNAPSHOT_FLAG]: 'true' }), true);
  assert.equal(platformRevenueSnapshotEnabled({ [PLATFORM_REVENUE_SNAPSHOT_FLAG]: '1' }), true);

  await withDatabase('prs_flag', async ({ pool }) => {
    const off = createPlatformRevenueSnapshot({ pool, env: {}, logger: { info() {} } });
    assert.equal(off.start(), false);
    assert.equal(off.isRunning(), false);
    off.stop();
  });
});
