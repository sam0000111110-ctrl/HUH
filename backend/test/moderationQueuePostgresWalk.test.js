// The moderation queue orders low-trust reports first, then newest. That order is a keyset walk, not
// a sort in memory: the store hands back a page and a cursor, and the next page is a WHERE clause.
// A keyset on (created_at, id) alone skips or repeats rows the moment the band changes inside a page,
// and no memory-store test can catch that, because the memory store filters an array it already has.
//
// So this walks the real queue in a real database: five open reports, low_trust on the second and
// fourth, timestamps interleaved, paged at a size that lands a boundary on the band change and at a
// size that straddles it. Runs only when AUDIT_PG_URL or DATABASE_URL is set, like the other
// database-backed tests; the postgres-money job is where it actually executes, and that job fails if
// a database-backed test skips instead of running.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PostgresLedgerStore } from '../src/ledgerStore.js';
import { decodeAdminCursor, nextAdminCursor } from '../src/adminPaging.js';
import { loadMigrations, runMigrations } from '../src/migrator.js';
import { closePoolAndDropDatabase } from './helpers/pgTeardown.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

const tierOf = (r) => (r.lowTrust ? 0 : 1);

// Oldest first, so the expected queue order is written out rather than derived: low-trust newest
// first (fourth, second), then ordinary newest first (fifth, third, first).
const FIXTURE = [
  { key: 'first', lowTrust: false, at: '2026-01-01T00:00:01.000Z' },
  { key: 'second', lowTrust: true, at: '2026-01-01T00:00:02.000Z' },
  { key: 'third', lowTrust: false, at: '2026-01-01T00:00:03.000Z' },
  { key: 'fourth', lowTrust: true, at: '2026-01-01T00:00:04.000Z' },
  { key: 'fifth', lowTrust: false, at: '2026-01-01T00:00:05.000Z' }
];
const EXPECTED_ORDER = ['fourth', 'second', 'fifth', 'third', 'first'];

async function walk(store, limit) {
  const seen = [];
  let cursor = null;
  for (let guard = 0; guard < 20; guard += 1) {
    const page = await store.listModerationReports('PENDING_REVIEW', { limit, cursor });
    if (!page.length) break;
    seen.push(...page);
    // The route mints the cursor and the next request decodes it, so the walk does the same.
    const encoded = nextAdminCursor(page, {
      limit, tsOf: (r) => r.createdAtMs, idOf: (r) => r.id, tierOf
    });
    cursor = encoded ? decodeAdminCursor(encoded) : null;
    if (!cursor) break;
  }
  return seen;
}

test('a real database walks the moderation queue across the low-trust band without skipping or repeating a row', { skip, timeout: 120_000 }, async () => {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const name = `huh_queue_walk_${process.pid}_${Date.now().toString(36)}`;
  const freshUrl = new URL(URL_DB);
  freshUrl.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: freshUrl.toString(), max: 8 });
    await runMigrations(pool);
    assert.ok(loadMigrations().length > 0);
    const store = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test' } });

    const idsByKey = {};
    for (const row of FIXTURE) {
      const filed = await store.createModerationReport({
        reportType: 'USER_PROFILE',
        reporterUid: `reporter_${row.key}`,
        targetUserId: `target_${row.key}`,
        reason: 'abuse',
        lowTrust: row.lowTrust
      });
      idsByKey[row.key] = filed.id;
      // created_at is what the queue orders by, so it is set here rather than left to NOW().
      await pool.query(`UPDATE moderation_reports SET created_at = $2::timestamptz WHERE id = $1`, [filed.id, row.at]);
    }

    // The flag survives the round trip: the ordering below is only meaningful if it does.
    const queued = await store.listModerationReports('PENDING_REVIEW', { limit: 50, cursor: null });
    assert.equal(queued.length, 5, 'all five open reports are on the queue');
    const lowTrustKeys = queued.filter((r) => r.lowTrust).map((r) => r.targetUserId).sort();
    assert.deepEqual(lowTrustKeys, ['target_fourth', 'target_second'], 'the two flagged reports read back as low-trust');

    for (const limit of [2, 3, 1]) {
      const seen = await walk(store, limit);
      const keys = seen.map((r) => Object.keys(idsByKey).find((k) => idsByKey[k] === r.id));
      assert.deepEqual(keys, EXPECTED_ORDER, `page size ${limit}: low-trust first, then newest first, with no row skipped`);
      assert.equal(new Set(keys).size, 5, `page size ${limit}: each report appears exactly once`);
    }
  } finally {
    await closePoolAndDropDatabase({ admin, pool, name }).catch((err) => { throw err; });
    await admin.end().catch(() => {});
  }
});
