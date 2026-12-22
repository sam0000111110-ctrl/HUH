/**
 * The creator leaderboard, served from a scheduled snapshot instead of an aggregate per request.
 *
 * Why: measured on the seeded database (20,000 accounts, 1.8M activity rows), the leaderboard's own
 * query takes about 950 ms of CPU, and 946 ms of that is the HashAggregate over the joined activity
 * rows. The index on `iap_transactions(uid)` (migration 056) removed the rest. At 10 concurrent the
 * endpoint answered every request but at p95 4,014 ms against a 400 ms line; at 50 concurrent it
 * crossed the 5 s statement timeout again and half the requests failed. No index removes a 1.8M-row
 * aggregate that runs on every request, so the aggregate stops running on requests at all: one
 * background pass writes (uid, score, position) for every account into a small table, and the read
 * path is an index scan over 20,000 rows.
 *
 * What this file deliberately does NOT do: touch the money path. Nothing here is written when a gift
 * is charged or a boost is bought. If it were, every charge would pay for a board nobody needs to the
 * second, and a charge that committed while its total did not would be a ledger defect rather than a
 * cache miss. The snapshot is derived data, written only by the recompute, and losing it costs a
 * recompute, not a coin.
 *
 * Staleness is a first-class part of the design, because a snapshot that quietly stops updating is
 * worse than a slow query:
 *
 *   - the flag is on by default since 2026-12-22 (LEADERBOARD_SNAPSHOT_ENABLED); set it to false and
 *     this module is not reachable: the store runs `CREATOR_LEADERBOARD_SQL`, byte for byte the
 *     statement it ran before this file existed;
 *   - the snapshot lives in a table, not in process memory, so a restart does not empty it;
 *   - every row carries `computed_at` and a one-row meta table carries the run's timestamp, row count
 *     and duration, so the read path can answer "how old is this" in one lookup;
 *   - a snapshot older than `LEADERBOARD_SNAPSHOT_MAX_AGE_MS` is not served. The read falls back to
 *     the live query and logs the fallback, so a recompute that dies degrades to the old latency
 *     instead of serving yesterday's board;
 *   - an empty or missing snapshot (the window right after boot, before the first pass) falls back
 *     the same way;
 *   - one recompute at a time: an in-process guard for this instance and a Postgres advisory lock
 *     across instances, so two replicas cannot write the table at once.
 */
import { DEFAULT_RANK_WEIGHTS, RANK_LIMITS } from './ranks.js';
import { PLATFORM_TREASURY_UID } from './ledger/sharedLedgerHelpers.js';

/**
 * The leaderboard statement as it was before the snapshot, character for character.
 *
 * This constant exists so the flag-off path can be proved identical rather than asserted to be: the
 * store binds it directly, and `test/leaderboardSnapshot.test.js` holds it against a frozen copy of
 * the text. Editing the flag-off query therefore fails a test instead of changing production quietly.
 */
export const CREATOR_LEADERBOARD_SQL = `WITH totals AS (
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

/**
 * The same arithmetic over the same rows, for the background pass: every ranked account, not a page.
 *
 * $1..$5 rank weights, $6 the score ceiling, $7 the treasury uid, $8 the run timestamp written onto
 * every row so a reader can tell how old the whole snapshot is.
 */
export const CREATOR_LEADERBOARD_ALL_SQL = `INSERT INTO leaderboard_snapshot (uid, score, rank_position, computed_at)
         WITH totals AS (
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
                  ROW_NUMBER() OVER (ORDER BY s.score DESC, s.uid ASC) AS rank_position
             FROM scored s
            WHERE s.score > 0
         )
         SELECT r.uid, r.score, r.rank_position, to_timestamp($8::double precision/1000) AS computed_at
           FROM ranked r
          ORDER BY r.rank_position`;

/** The page: the top N positions, read through idx_leaderboard_snapshot_position. */
export const LEADERBOARD_SNAPSHOT_PAGE_SQL = `SELECT s.uid, s.score, s.rank_position, u.display_name, u.country_code
   FROM leaderboard_snapshot s
   JOIN users u ON u.uid = s.uid
  WHERE s.rank_position <= $1
  ORDER BY s.rank_position`;

/** The caller's own row: a primary-key lookup, so it is never missing from a page they are not on. */
export const LEADERBOARD_SNAPSHOT_VIEWER_SQL = `SELECT s.uid, s.score, s.rank_position, u.display_name, u.country_code
   FROM leaderboard_snapshot s
   JOIN users u ON u.uid = s.uid
  WHERE s.uid = $1`;

/** How old the snapshot is and how many accounts it holds. One row, one lookup. */
export const LEADERBOARD_SNAPSHOT_META_SQL = `SELECT computed_at, rows_written, duration_ms
   FROM leaderboard_snapshot_meta WHERE id = 1`;

/**
 * The advisory lock one recompute holds while it writes.
 *
 * Arbitrary but fixed: two instances of this service have to name the same number to exclude each
 * other, so it is a constant rather than a hash of anything that could change.
 */
export const LEADERBOARD_SNAPSHOT_LOCK_KEY = 7426394851;

export const LEADERBOARD_SNAPSHOT_DEFAULTS = Object.freeze({
  // ON by default. It shipped dark, was measured, and was turned on by the owner on 2026-12-22: the
  // live board is 604-754 ms of database time per request at 2M ledger rows, and the load run behind
  // docs/FLAG_REGISTER.md recorded p95 4,014 ms at 10 concurrent and 31 server errors at 50 with the
  // live query, against p95 47 ms and 0 errors with the snapshot.
  //
  // `LEADERBOARD_SNAPSHOT_ENABLED=false` restores the live query exactly, not approximately: the
  // flag-off path binds CREATOR_LEADERBOARD_SQL, whose text a test holds frozen. A deployment that
  // sets nothing gets the snapshot; one that sets false gets today's behaviour back.
  enabled: true,
  intervalMs: 30_000,
  maxAgeMs: 300_000
});

function envInt(env, name, fallback, minimum) {
  const raw = env?.[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(minimum, Math.round(parsed));
}

function envFlag(env, name, fallback) {
  const raw = String(env?.[name] ?? '').trim().toLowerCase();
  if (raw === '') return fallback;
  return raw === 'true' || raw === '1' || raw === 'yes' || raw === 'on';
}

/**
 * The interval is configuration, not a constant: the recompute's cost depends on how many accounts
 * and activity rows a deployment has, and the right interval for one is not the right interval for
 * the other.
 *
 * `maxAgeMs` must be longer than the interval, or one missed pass would make every read fall back.
 * A value at or below the interval is raised to three intervals, which survives two missed passes.
 */
export function resolveLeaderboardSnapshotConfig(env = {}) {
  const intervalMs = envInt(env, 'LEADERBOARD_SNAPSHOT_INTERVAL_MS', LEADERBOARD_SNAPSHOT_DEFAULTS.intervalMs, 1_000);
  const requestedMaxAge = envInt(env, 'LEADERBOARD_SNAPSHOT_MAX_AGE_MS', LEADERBOARD_SNAPSHOT_DEFAULTS.maxAgeMs, 1_000);
  const maxAgeMs = requestedMaxAge > intervalMs ? requestedMaxAge : intervalMs * 3;
  return {
    enabled: envFlag(env, 'LEADERBOARD_SNAPSHOT_ENABLED', LEADERBOARD_SNAPSHOT_DEFAULTS.enabled),
    intervalMs,
    maxAgeMs
  };
}

function rankWeightParams(rankWeights) {
  const w = rankWeights || DEFAULT_RANK_WEIGHTS;
  return [
    Number(w.purchasedCoins) || 0,
    Number(w.spentCoins) || 0,
    Number(w.giftSent) || 0,
    Number(w.giftReceived) || 0,
    Number(w.callCompleted) || 0,
    RANK_LIMITS.maxScore,
    PLATFORM_TREASURY_UID
  ];
}

/**
 * One recompute: the heavy query once, then the table replaced inside one transaction.
 *
 * The DELETE and the INSERT are in the same transaction, so a reader sees the old snapshot or the
 * new one and never an empty table in between. The advisory lock is taken on the same connection
 * that does the work and released in `finally`, so a crash inside the pass cannot leave it held for
 * the life of the process.
 */
export async function recomputeLeaderboardSnapshot({
  pool,
  nowProvider = () => Date.now(),
  rankWeights = DEFAULT_RANK_WEIGHTS,
  lockKey = LEADERBOARD_SNAPSHOT_LOCK_KEY
} = {}) {
  const client = await pool.connect();
  let locked = false;
  try {
    const lockRes = await client.query('SELECT pg_try_advisory_lock($1::bigint) AS locked', [lockKey]);
    locked = lockRes?.rows?.[0]?.locked === true;
    if (!locked) {
      return { ok: true, skipped: 'locked_elsewhere', rowsWritten: 0, durationMs: 0, computedAtMs: null };
    }
    await client.query('BEGIN');
    const computedAtMs = nowProvider();
    await client.query('DELETE FROM leaderboard_snapshot');
    const inserted = await client.query(CREATOR_LEADERBOARD_ALL_SQL, [...rankWeightParams(rankWeights), computedAtMs]);
    const rowsWritten = Number(inserted.rowCount || 0);
    const durationMs = Math.max(0, nowProvider() - computedAtMs);
    await client.query(
      `INSERT INTO leaderboard_snapshot_meta (id, computed_at, rows_written, duration_ms)
       VALUES (1, to_timestamp($1::double precision/1000), $2, $3)
       ON CONFLICT (id) DO UPDATE SET
         computed_at = EXCLUDED.computed_at,
         rows_written = EXCLUDED.rows_written,
         duration_ms = EXCLUDED.duration_ms`,
      [computedAtMs, rowsWritten, durationMs]
    );
    await client.query('COMMIT');
    return { ok: true, skipped: null, rowsWritten, durationMs, computedAtMs };
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // A rollback that fails changes nothing: the transaction is already gone.
    }
    throw err;
  } finally {
    if (locked) {
      try {
        await client.query('SELECT pg_advisory_unlock($1::bigint)', [lockKey]);
      } catch {
        // The connection is released next; a lost unlock dies with the session.
      }
    }
    client.release();
  }
}

/**
 * Read the snapshot, or say why it cannot be served.
 *
 * Returns `{ ok: false, reason }` for empty, missing and stale snapshots. The caller decides what to
 * do; in this codebase it falls back to the live query, because a slow correct answer beats a fast
 * wrong one.
 */
export async function readLeaderboardSnapshot(client, { limit, viewerUid = null, maxAgeMs, nowMs = Date.now() }) {
  const metaRes = await client.query(LEADERBOARD_SNAPSHOT_META_SQL);
  const meta = metaRes.rows?.[0] || null;
  if (!meta) return { ok: false, reason: 'missing' };
  const computedAtMs = meta.computed_at ? new Date(meta.computed_at).getTime() : 0;
  const totalRanked = Number(meta.rows_written) || 0;
  if (!(computedAtMs > 0) || totalRanked <= 0) return { ok: false, reason: 'empty' };
  const ageMs = Math.max(0, nowMs - computedAtMs);
  if (ageMs > maxAgeMs) return { ok: false, reason: 'stale', ageMs, computedAtMs, totalRanked };
  const pageRes = await client.query(LEADERBOARD_SNAPSHOT_PAGE_SQL, [limit]);
  const meRes = viewerUid ? await client.query(LEADERBOARD_SNAPSHOT_VIEWER_SQL, [viewerUid]) : { rows: [] };
  return {
    ok: true,
    rows: pageRes.rows || [],
    meRow: (meRes.rows || [])[0] || null,
    totalRanked,
    ageMs,
    computedAtMs,
    durationMs: Number(meta.duration_ms) || 0
  };
}

/**
 * The background pass.
 *
 * `runOnce` is single-flight in this process and exclusive across processes through the advisory
 * lock, so an interval that fires while the last pass is still running skips rather than stacking.
 * `start()` runs one pass shortly after boot (the window before it is served by the live query) and
 * then on the configured interval. Every timer is unref'd so a short-lived process is not kept alive
 * by the board.
 */
export function createLeaderboardSnapshotScheduler({
  pool = null,
  getPool = null,
  env = process.env,
  logger = null,
  nowProvider = () => Date.now(),
  rankWeights = DEFAULT_RANK_WEIGHTS,
  // The first pass starts as soon as the scheduler does. A cold server therefore serves the live
  // query only until its first snapshot commits - correct and slow, never empty - and the pass runs
  // in the background rather than in front of the listener. The old default waited five seconds,
  // which left a restarted instance answering the board the expensive way for that whole window.
  bootDelayMs = 0
} = {}) {
  const config = resolveLeaderboardSnapshotConfig(env);
  let intervalTimer = null;
  let bootTimer = null;
  let inFlight = false;
  let last = { ok: null, at: null, rowsWritten: null, durationMs: null, skipped: null, error: null };

  const log = (level, msg, fields = {}) => {
    if (!logger || typeof logger[level] !== 'function') return;
    try {
      logger[level](msg, fields);
    } catch {
      // A logger must never be the reason a recompute fails.
    }
  };

  // The pool is resolved per pass rather than held: the server creates it lazily on first use, and
  // an in-memory deployment has none, which is a skip rather than a failure.
  const resolvePool = async () => {
    if (typeof getPool === 'function') return await getPool();
    return pool || null;
  };

  const runOnce = async () => {
    if (!config.enabled) return { ok: false, skipped: 'disabled' };
    if (inFlight) return { ok: false, skipped: 'in_flight' };
    inFlight = true;
    const startedAt = nowProvider();
    try {
      const resolvedPool = await resolvePool();
      if (!resolvedPool) {
        last = { ok: false, at: startedAt, rowsWritten: null, durationMs: null, skipped: 'no_pool', error: null };
        return { ok: false, skipped: 'no_pool' };
      }
      const result = await recomputeLeaderboardSnapshot({ pool: resolvedPool, nowProvider, rankWeights });
      last = {
        ok: true,
        at: startedAt,
        rowsWritten: result.rowsWritten,
        durationMs: result.durationMs,
        skipped: result.skipped || null,
        error: null
      };
      if (result.skipped === 'locked_elsewhere') {
        log('warn', 'leaderboard_snapshot_skipped', { reason: result.skipped });
      } else {
        log('info', 'leaderboard_snapshot_written', {
          rowsWritten: result.rowsWritten,
          durationMs: result.durationMs
        });
      }
      return result;
    } catch (err) {
      last = { ok: false, at: startedAt, rowsWritten: null, durationMs: null, skipped: null, error: err?.message || String(err) };
      log('error', 'leaderboard_snapshot_failed', { error: last.error });
      return { ok: false, error: last.error };
    } finally {
      inFlight = false;
    }
  };

  const start = () => {
    if (!config.enabled) return { started: false, reason: 'disabled' };
    if (intervalTimer) return { started: false, reason: 'already_started' };
    bootTimer = setTimeout(() => {
      runOnce().catch(() => {});
    }, Math.max(0, bootDelayMs));
    if (typeof bootTimer.unref === 'function') bootTimer.unref();
    intervalTimer = setInterval(() => {
      runOnce().catch(() => {});
    }, config.intervalMs);
    if (typeof intervalTimer.unref === 'function') intervalTimer.unref();
    return { started: true, intervalMs: config.intervalMs, maxAgeMs: config.maxAgeMs };
  };

  const stop = () => {
    if (bootTimer) clearTimeout(bootTimer);
    if (intervalTimer) clearInterval(intervalTimer);
    bootTimer = null;
    intervalTimer = null;
  };

  return { config, start, stop, runOnce, lastState: () => last };
}
