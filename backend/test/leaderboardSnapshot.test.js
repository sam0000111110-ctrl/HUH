// The leaderboard's snapshot path, held to the three promises that make it safe to ship dark.
//
// 1. With the flag off, the store runs the statement it has always run, character for character.
//    The frozen copy below is the text as it stood before this change; if someone edits the
//    constant, this test fails rather than production changing quietly.
// 2. With the flag on, no aggregate runs on a request: the page and the caller's own row are two
//    index reads over the snapshot table, and nothing in the request touches daily_activity_counters.
// 3. A snapshot that is missing, empty or older than its maximum age is not served. The read falls
//    back to the live query, so a recompute that dies costs latency rather than correctness.
//
// Plus the recompute's own contract: one transaction, one advisory lock, and no second write path
// anywhere near the money.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PostgresLedgerStore } from '../src/ledgerStore.js';
import { pgSkipReason, pgTestUrl } from './helpers/pgTestConfig.js';
import {
  CREATOR_LEADERBOARD_SQL,
  LEADERBOARD_SNAPSHOT_DEFAULTS,
  LEADERBOARD_SNAPSHOT_LOCK_KEY,
  createLeaderboardSnapshotScheduler,
  readLeaderboardSnapshot,
  recomputeLeaderboardSnapshot,
  resolveLeaderboardSnapshotConfig
} from '../src/leaderboardSnapshot.js';

/** The statement as it stood before the snapshot existed. Do not edit this to make a test pass. */
const FROZEN_LEGACY_SQL = `WITH totals AS (
           SELECT w.uid,
                  GREATEST(
                    COALESCE((SELECT SUM(t2.coins_credited) FROM iap_transactions t2
                               WHERE t2.uid = w.uid AND NOT t2.is_voided), 0)
                    + COALESCE((SELECT SUM(g2.coins_credited) FROM subscription_grants g2
                                 WHERE g2.uid = w.uid
                                   AND NOT EXISTS (SELECT 1 FROM ledger_entries e2
                                                    WHERE e2.uid = w.uid
                                                      AND e2.idempotency_key = 'sub_clawback_' || g2.grant_key)), 0)
                  , 0)::bigint AS purchased,
                  GREATEST(COALESCE(w.total_points_spent, 0), 0)::bigint AS spent,
                  COALESCE(SUM(CASE WHEN d.activity_type = 'GIFT_SENT' THEN d.activity_count ELSE 0 END), 0)::bigint AS gifts_sent,
                  COALESCE(SUM(CASE WHEN d.activity_type = 'GIFT_RECEIVED' THEN d.activity_count ELSE 0 END), 0)::bigint AS gifts_received,
                  COALESCE(SUM(CASE WHEN d.activity_type = 'MATCH_COMPLETED' THEN d.activity_count ELSE 0 END), 0)::bigint AS calls_completed
             FROM wallet_accounts w
             LEFT JOIN daily_activity_counters d ON d.uid = w.uid
            GROUP BY w.uid, w.total_points_spent
         ), scored AS (
           SELECT t.uid,
                  LEAST($6::bigint,
                        t.purchased * $1::bigint + t.spent * $2::bigint + t.gifts_sent * $3::bigint
                        + t.gifts_received * $4::bigint + t.calls_completed * $5::bigint) AS score
             FROM totals t
             JOIN users u ON u.uid = t.uid
            WHERE t.uid <> $7
              AND u.deleted_at IS NULL
              AND u.status = 'ACTIVE'
              AND u.profile_visibility <> 'PRIVATE'
         ), ranked AS (
           SELECT s.uid, s.score,
                  ROW_NUMBER() OVER (ORDER BY s.score DESC, s.uid ASC) AS position,
                  COUNT(*) OVER () AS total_ranked
             FROM scored s
            WHERE s.score > 0
         )
         SELECT r.uid, r.score, r.position, r.total_ranked, u.display_name, u.country_code
           FROM ranked r
           JOIN users u ON u.uid = r.uid
          WHERE r.position <= $8 OR r.uid = $9
          ORDER BY r.position`;

const FRESH_META = { computed_at: new Date().toISOString(), rows_written: 3, duration_ms: 41 };
const PAGE_ROWS = [
  { uid: 'leader_1', score: '1200', rank_position: '1', display_name: 'Leader', country_code: 'EG' },
  { uid: 'leader_2', score: '900', rank_position: '2', display_name: 'Second', country_code: 'SA' }
];
const VIEWER_ROW = { uid: 'viewer_1', score: '300', rank_position: '3', display_name: 'Viewer', country_code: 'SA' };
const LEGACY_ROWS = [
  { uid: 'leader_1', score: '1200', position: '1', total_ranked: '3', display_name: 'Leader', country_code: 'EG' },
  { uid: 'viewer_1', score: '300', position: '3', total_ranked: '3', display_name: 'Viewer', country_code: 'SA' }
];

function makePool({ meta = FRESH_META, page = PAGE_ROWS, viewer = [VIEWER_ROW], insertRows = 3, lockGranted = true, metaRowOnWrite = true } = {}) {
  const seen = [];
  const client = {
    query: async (sql, params = []) => {
      const text = String(sql).trim();
      seen.push({ sql: text, params });
      if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [], rowCount: 0 };
      if (text.startsWith('SELECT pg_try_advisory_lock')) return { rows: [{ locked: lockGranted }], rowCount: 1 };
      if (text.startsWith('SELECT pg_advisory_unlock')) return { rows: [{ pg_advisory_unlock: true }], rowCount: 1 };
      if (text.startsWith('DELETE FROM leaderboard_snapshot')) return { rows: [], rowCount: 0 };
      if (text.includes('INSERT INTO leaderboard_snapshot_meta')) return { rows: [], rowCount: 1 };
      if (text.includes('INSERT INTO leaderboard_snapshot')) return { rows: [], rowCount: insertRows };
      if (text.includes('FROM leaderboard_snapshot_meta')) return { rows: metaRowOnWrite && meta ? [meta] : [], rowCount: meta ? 1 : 0 };
      if (text.includes('FROM leaderboard_snapshot s') && text.includes('s.uid = $1')) return { rows: viewer, rowCount: viewer.length };
      if (text.includes('FROM leaderboard_snapshot s')) return { rows: page, rowCount: page.length };
      if (text.includes('FROM rank_tiers')) return { rows: [], rowCount: 0 };
      if (text.includes('WITH totals AS')) return { rows: LEGACY_ROWS, rowCount: LEGACY_ROWS.length };
      return { rows: [], rowCount: 0 };
    },
    release: () => {}
  };
  return { seen, pool: { connect: async () => client, query: (sql, params) => client.query(sql, params), end: async () => {} } };
}

function makeStore(pool, env = {}) {
  return new PostgresLedgerStore({ pool, env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), ...env } });
}

test('the flag-off statement is the one the store has always run, character for character', async () => {
  assert.equal(CREATOR_LEADERBOARD_SQL, FROZEN_LEGACY_SQL);
  const { seen, pool } = makePool();
  // Explicitly off: the default is on since 2026-12-22, and this test is about what false does.
  const store = makeStore(pool, { LEADERBOARD_SNAPSHOT_ENABLED: 'false' });
  await store.getCreatorLeaderboard({ limit: 2, viewerUid: 'viewer_1' });

  const statement = seen.find((q) => q.sql.includes('WITH totals AS'));
  assert.ok(statement, 'the live leaderboard query ran');
  assert.equal(statement.sql, FROZEN_LEGACY_SQL);
  // Nothing from the snapshot is read or written when the flag is off.
  assert.equal(seen.some((q) => q.sql.includes('leaderboard_snapshot')), false);
  // The nine bound values are the same nine, in the same order, as before the snapshot existed.
  assert.equal(statement.params.length, 9);
  assert.equal(statement.params[7], 2);
  assert.equal(statement.params[8], 'viewer_1');
});

test('the flag defaults on, an explicit false restores the live query, and the interval is configuration', () => {
  // On by default since 2026-12-22: the owner turned it on after the audit measured the live board at
  // 604-754 ms of database time per request. A deployment that sets nothing gets the snapshot; one
  // that sets false gets the live query back, which is the statement frozen at the top of this file.
  assert.equal(LEADERBOARD_SNAPSHOT_DEFAULTS.enabled, true);
  assert.equal(resolveLeaderboardSnapshotConfig({}).enabled, true);
  assert.equal(resolveLeaderboardSnapshotConfig({ LEADERBOARD_SNAPSHOT_ENABLED: 'false' }).enabled, false);
  assert.equal(resolveLeaderboardSnapshotConfig({ LEADERBOARD_SNAPSHOT_ENABLED: '0' }).enabled, false);
  const configured = resolveLeaderboardSnapshotConfig({ LEADERBOARD_SNAPSHOT_ENABLED: 'true', LEADERBOARD_SNAPSHOT_INTERVAL_MS: '45000' });
  assert.equal(configured.enabled, true);
  assert.equal(configured.intervalMs, 45_000);
  // A maximum age at or below the interval would make every pass fall back; it is raised to three
  // intervals so two missed passes still serve.
  const tight = resolveLeaderboardSnapshotConfig({ LEADERBOARD_SNAPSHOT_ENABLED: 'true', LEADERBOARD_SNAPSHOT_INTERVAL_MS: '60000', LEADERBOARD_SNAPSHOT_MAX_AGE_MS: '30000' });
  assert.equal(tight.maxAgeMs, 180_000);
});

test('with the flag on, a request reads the snapshot and runs no aggregate', async () => {
  const { seen, pool } = makePool();
  const store = makeStore(pool, { LEADERBOARD_SNAPSHOT_ENABLED: 'true' });
  const board = await store.getCreatorLeaderboard({ limit: 2, viewerUid: 'viewer_1' });

  assert.deepEqual(board.entries.map((e) => e.position), [1, 2]);
  assert.equal(board.totalRanked, 3);
  assert.equal(board.rankable, true);
  assert.equal(board.me.uid, 'viewer_1');
  assert.equal(board.me.position, 3);
  // The one thing this path must never do: aggregate the activity rows on a request.
  assert.equal(seen.some((q) => q.sql.includes('daily_activity_counters')), false);
  assert.equal(seen.some((q) => q.sql.includes('WITH totals AS')), false);
});

test('the caller row comes from the snapshot even when it is outside the page', async () => {
  const { seen, pool } = makePool({ page: [PAGE_ROWS[0]] });
  const store = makeStore(pool, { LEADERBOARD_SNAPSHOT_ENABLED: 'true' });
  const board = await store.getCreatorLeaderboard({ limit: 1, viewerUid: 'viewer_1' });
  assert.equal(board.entries.length, 1);
  assert.equal(board.me.uid, 'viewer_1');
  const viewerQuery = seen.find((q) => q.sql.includes('s.uid = $1'));
  assert.ok(viewerQuery, 'the viewer lookup ran');
  assert.deepEqual(viewerQuery.params, ['viewer_1']);
});

test('a stale snapshot is not served: the live query answers instead', async () => {
  const staleMeta = { computed_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(), rows_written: 3, duration_ms: 41 };
  const { seen, pool } = makePool({ meta: staleMeta });
  const store = makeStore(pool, { LEADERBOARD_SNAPSHOT_ENABLED: 'true', LEADERBOARD_SNAPSHOT_MAX_AGE_MS: '60000' });
  const board = await store.getCreatorLeaderboard({ limit: 2, viewerUid: 'viewer_1' });
  assert.ok(seen.some((q) => q.sql === FROZEN_LEGACY_SQL), 'fell back to the live statement');
  assert.equal(board.totalRanked, 3);
});

test('a missing or empty snapshot falls back rather than serving nothing', async () => {
  for (const meta of [null, { computed_at: new Date().toISOString(), rows_written: 0, duration_ms: 0 }]) {
    const { seen, pool } = makePool({ meta });
    const store = makeStore(pool, { LEADERBOARD_SNAPSHOT_ENABLED: 'true' });
    const board = await store.getCreatorLeaderboard({ limit: 2, viewerUid: null });
    assert.ok(seen.some((q) => q.sql === FROZEN_LEGACY_SQL), 'fell back to the live statement');
    assert.equal(board.totalRanked, 3);
  }
});

test('the read refuses a snapshot past its maximum age and says how old it was', async () => {
  const client = {
    query: async (sql) => {
      const text = String(sql).trim();
      if (text.includes('FROM leaderboard_snapshot_meta')) {
        return { rows: [{ computed_at: new Date(1_700_000_000_000).toISOString(), rows_written: 5, duration_ms: 10 }], rowCount: 1 };
      }
      throw new Error(`unexpected query: ${text}`);
    }
  };
  const result = await readLeaderboardSnapshot(client, { limit: 20, maxAgeMs: 60_000, nowMs: 1_700_000_300_000 });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'stale');
  assert.equal(result.ageMs, 300_000);
});

test('one recompute runs one transaction, writes the rows, records the age, and holds the lock', async () => {
  const { seen, pool } = makePool({ insertRows: 3 });
  const result = await recomputeLeaderboardSnapshot({ pool, nowProvider: () => 1_700_000_000_000 });
  assert.equal(result.ok, true);
  assert.equal(result.rowsWritten, 3);
  assert.equal(result.computedAtMs, 1_700_000_000_000);

  const order = seen.map((q) => q.sql.split('\n')[0].trim());
  assert.equal(order[0].startsWith('SELECT pg_try_advisory_lock'), true);
  assert.deepEqual(order.slice(1, 5), ['BEGIN', 'DELETE FROM leaderboard_snapshot', 'INSERT INTO leaderboard_snapshot (uid, score, rank_position, computed_at)', 'INSERT INTO leaderboard_snapshot_meta (id, computed_at, rows_written, duration_ms)']);
  assert.equal(order[5], 'COMMIT');
  assert.equal(order[6].startsWith('SELECT pg_advisory_unlock'), true);
  // The lock is the constant two instances must share, not something derived per process.
  assert.deepEqual(seen[0].params, [LEADERBOARD_SNAPSHOT_LOCK_KEY]);
  // The run timestamp is written onto every row, so a reader can date the whole table.
  const insert = seen.find((q) => q.sql.includes('INSERT INTO leaderboard_snapshot ('));
  assert.equal(insert.params[insert.params.length - 1], 1_700_000_000_000);
});

test('a recompute that cannot take the lock skips instead of writing', async () => {
  const { seen, pool } = makePool({ lockGranted: false });
  const result = await recomputeLeaderboardSnapshot({ pool });
  assert.equal(result.skipped, 'locked_elsewhere');
  assert.equal(result.rowsWritten, 0);
  assert.equal(seen.some((q) => q.sql.startsWith('DELETE FROM leaderboard_snapshot')), false);
});

test('the scheduler is inert with the flag off, and single-flight when it is on', async () => {
  const off = makePool();
  // Explicitly off: the default is on since 2026-12-22, and this half is about what false does.
  const offScheduler = createLeaderboardSnapshotScheduler({ getPool: async () => off.pool, env: { LEADERBOARD_SNAPSHOT_ENABLED: 'false' } });
  const offStart = offScheduler.start();
  assert.equal(offStart.started, false);
  assert.equal(offStart.reason, 'disabled');
  offScheduler.stop();
  assert.equal(off.seen.length, 0);

  const on = makePool();
  let releaseFirst = null;
  const gate = new Promise((resolve) => { releaseFirst = resolve; });
  const gatedPool = {
    connect: async () => {
      const client = await on.pool.connect();
      return {
        query: async (sql, params) => {
          if (String(sql).includes('WITH totals AS')) await gate;
          return client.query(sql, params);
        },
        release: client.release
      };
    },
    query: (s, p) => on.pool.query(s, p),
    end: async () => {}
  };
  const scheduler = createLeaderboardSnapshotScheduler({ getPool: async () => gatedPool, env: { LEADERBOARD_SNAPSHOT_ENABLED: 'true' } });
  const first = scheduler.runOnce();
  await new Promise((resolve) => setTimeout(resolve, 5));
  const second = await scheduler.runOnce();
  assert.equal(second.skipped, 'in_flight');
  releaseFirst();
  const firstResult = await first;
  assert.equal(firstResult.ok, true);
  assert.equal(scheduler.lastState().rowsWritten, 3);
});

test('the gift path never writes the snapshot: the money path is untouched', async () => {
  const { seen, pool } = makePool();
  const store = makeStore(pool, { LEADERBOARD_SNAPSHOT_ENABLED: 'true' });
  // The gift write goes through sendGiftAtomic, which needs a full ledger; what this asserts is the
  // narrower thing: no statement it issues names the snapshot tables.
  await store.sendGiftAtomic({
    senderUid: 'sender_1',
    recipientUid: 'recipient_1',
    giftId: 'gift_rose',
    idempotencyKey: 'k1'
  }).catch(() => null);
  assert.equal(seen.some((q) => q.sql.includes('leaderboard_snapshot')), false);
});

// The default is the part that decides what production does, so it is tested without any environment
// at all: a deployment that sets nothing must serve the board from the snapshot.
test('with no environment set, the board is served from the snapshot and runs no aggregate', async () => {
  const { seen, pool } = makePool();
  const store = makeStore(pool, {});
  const board = await store.getCreatorLeaderboard({ limit: 2, viewerUid: 'viewer_1' });
  assert.deepEqual(board.entries.map((e) => e.uid), ['leader_1', 'leader_2']);
  assert.ok(seen.some((q) => q.sql.includes('FROM leaderboard_snapshot s')), 'the page comes from the snapshot table');
  assert.ok(!seen.some((q) => q.sql.includes('WITH totals AS')), 'no aggregate runs on the request');
});

test('the scheduler writes a snapshot as soon as it starts, not after a delay', async () => {
  const { seen, pool } = makePool();
  const scheduler = createLeaderboardSnapshotScheduler({ pool, env: {}, logger: null, nowProvider: () => Date.now() });
  assert.equal(scheduler.config.enabled, true, 'the default configuration is on');
  const started = scheduler.start();
  assert.equal(started.started, true);
  // One macrotask: the boot pass is scheduled with a zero delay, so it runs on the next turn.
  await new Promise((resolve) => setTimeout(resolve, 25));
  scheduler.stop();
  assert.ok(seen.some((q) => q.sql.startsWith('DELETE FROM leaderboard_snapshot')), 'the boot pass ran without waiting for the interval');
  assert.ok(seen.some((q) => q.sql.includes('INSERT INTO leaderboard_snapshot_meta')), 'and recorded how old it is');
});

test('the writer and the live query rank the same accounts in the same order', { skip: pgSkipReason(), timeout: 150_000 }, async () => {
  const pg = (await import('pg')).default;
  const { runMigrations } = await import('../src/migrator.js');
  const base = pgTestUrl();
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  const name = `huh_lb_${process.pid}_${Date.now().toString(36)}`;
  const url = new URL(base);
  url.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: url.toString(), max: 4 });
    await runMigrations(pool);

    // Five accounts with deliberately different scores, including a tie broken by uid and an account
    // with a score of zero that must not be ranked at all.
    const accounts = [
      { uid: 'lb_a', spent: 900, giftsSent: 5, purchased: 0 },
      { uid: 'lb_b', spent: 900, giftsSent: 0, purchased: 0 },
      { uid: 'lb_c', spent: 100, giftsSent: 0, purchased: 2000 },
      { uid: 'lb_d', spent: 0, giftsSent: 0, purchased: 0 },
      { uid: 'lb_e', spent: 50, giftsSent: 12, purchased: 0 }
    ];
    for (const a of accounts) {
      await pool.query(`INSERT INTO users (uid, display_name, country_code) VALUES ($1, $2, 'EG')`, [a.uid, a.uid.toUpperCase()]);
      await pool.query(`INSERT INTO wallet_accounts (uid, total_points_spent) VALUES ($1, $2)`, [a.uid, a.spent]);
      if (a.giftsSent > 0) {
        await pool.query(
          `INSERT INTO daily_activity_counters (uid, day_key, activity_type, activity_count) VALUES ($1, '2026-12-22', 'GIFT_SENT', $2)`,
          [a.uid, a.giftsSent]
        );
      }
      if (a.purchased > 0) {
        await pool.query(
          `INSERT INTO iap_transactions (purchase_token, uid, package_id, product_id, coins_credited, purchase_state, verification_source)
           VALUES ($1, $2, 'com.aistudio.ayer.live', 'coins_100', $3, 0, 'PLAY')`,
          [`tok_${a.uid}`, a.uid, a.purchased]
        );
      }
    }

    const liveStore = new PostgresLedgerStore({ pool, env: { LEADERBOARD_SNAPSHOT_ENABLED: 'false' } });
    const live = await liveStore.getCreatorLeaderboard({ limit: 10, viewerUid: 'lb_e' });

    const written = await recomputeLeaderboardSnapshot({ pool });
    assert.ok(written.rowsWritten > 0, 'the pass wrote rows');

    const snapshotStore = new PostgresLedgerStore({ pool, env: {} });
    const served = await snapshotStore.getCreatorLeaderboard({ limit: 10, viewerUid: 'lb_e' });

    assert.equal(served.totalRanked, live.totalRanked, 'the same number of accounts is ranked');
    assert.deepEqual(
      served.entries.map((e) => ({ uid: e.uid, score: e.score, position: e.position })),
      live.entries.map((e) => ({ uid: e.uid, score: e.score, position: e.position })),
      'the snapshot ranks exactly what the live query ranks, in the same order'
    );
    assert.deepEqual(
      served.me ? { uid: served.me.uid, position: served.me.position, score: served.me.score } : null,
      live.me ? { uid: live.me.uid, position: live.me.position, score: live.me.score } : null,
      'and the caller row beside the page is the same row'
    );
    assert.ok(!served.entries.some((e) => e.uid === 'lb_d'), 'a zero score is not ranked by either path');
  } finally {
    if (pool) await pool.end().catch(() => {});
    const closer = new pg.Client({ connectionString: base });
    await closer.connect().catch(() => {});
    await closer.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch((err) => { console.error(err.message); });
    await closer.end().catch(() => {});
    await admin.end().catch(() => {});
  }
});
