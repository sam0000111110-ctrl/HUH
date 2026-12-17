/**
 * The treasury total, kept as a figure the ledger can be summed into.
 *
 * Before this, every gift and boost read the treasury wallet row, added its own amount and wrote the
 * new total back. The row is one row, so those charges serialised on it: at 60 concurrent senders 14
 * of 6757 gifts lost the row for two seconds and answered 500 (docs/DEPLOY_RUNBOOK.md, "What the money
 * path carries"). The charge no longer touches the row, which means it can no longer read a running
 * total, so the total has to live somewhere else and be built from the ledger.
 *
 * What lives here is a cache with an owner:
 *
 * - `total_coins` in platform_revenue_totals is the cache.
 * - `sum(delta) where entry_type = 'PLATFORM_REVENUE'` is the authority. Nothing in this module may
 *   invent a number that the ledger does not sum to.
 * - A tick folds in only the rows that appeared since `last_entry_id`, so a 60 s interval costs one
 *   small indexed range read rather than a full aggregate.
 * - A scheduled rebuild recomputes the whole sum, and when it disagrees with the cache it writes the
 *   sum and counts the correction on platform_revenue_snapshot_drift_total in the same run. A repair
 *   that leaves no trace is not a repair.
 * - A cache older than maxAgeMs is not served at all: the reader falls back to summing the ledger,
 *   so a stopped tick degrades to slow-but-correct instead of fast-but-stale.
 *
 * Off by default (`PLATFORM_REVENUE_SNAPSHOT_ENABLED`), and while it is off nothing here starts and
 * the charge path keeps writing the balance it reads. Flag spellings are `'true'` or `'1'`.
 */

export const PLATFORM_REVENUE_SNAPSHOT_FLAG = 'PLATFORM_REVENUE_SNAPSHOT_ENABLED';

/** The counter a correction is recorded on, in the ledger_reconciliation_drift_total style. */
export const DRIFT_COUNTER = 'platform_revenue_snapshot_drift_total';

export const DEFAULT_INTERVAL_MS = 60_000;
export const DEFAULT_MAX_AGE_MS = 300_000;
export const DEFAULT_REBUILD_INTERVAL_MS = 900_000;

/** `'true'` or `'1'` turns it on. `'on'`, `'yes'` and every other spelling leave it off. */
export function platformRevenueSnapshotEnabled(env) {
  const flag = String(env?.[PLATFORM_REVENUE_SNAPSHOT_FLAG] ?? '').trim().toLowerCase();
  return flag === 'true' || flag === '1';
}

/** The advisory lock key, so two processes cannot rebuild or tick the same row at once. */
const SNAPSHOT_LOCK_KEY = 'platform_revenue_snapshot';

export function createPlatformRevenueSnapshot({
  pool,
  logger = console,
  metrics = null,
  env = process.env,
  now = () => Date.now(),
  intervalMs = DEFAULT_INTERVAL_MS,
  maxAgeMs = DEFAULT_MAX_AGE_MS,
  rebuildIntervalMs = DEFAULT_REBUILD_INTERVAL_MS
} = {}) {
  if (!pool) throw new Error('createPlatformRevenueSnapshot needs a pool');
  let tickTimer = null;
  let rebuildTimer = null;
  let running = false;

  const sumSince = async (client, afterId) => {
    const { rows } = await client.query(
      `SELECT COALESCE(SUM(delta), 0)::bigint AS delta, COALESCE(MAX(id), 0)::bigint AS max_id
         FROM ledger_entries
        WHERE entry_type = 'PLATFORM_REVENUE' AND id > $1`,
      [afterId]
    );
    // MAX(id) over an empty range is 0, which is not a high-water mark: keep the old one.
    return { delta: Number(rows[0].delta), maxId: Math.max(Number(rows[0].max_id), afterId) };
  };

  const sumAll = async (client) => {
    const { rows } = await client.query(
      `SELECT COALESCE(SUM(delta), 0)::bigint AS total, COALESCE(MAX(id), 0)::bigint AS max_id
         FROM ledger_entries
        WHERE entry_type = 'PLATFORM_REVENUE'`
    );
    return { total: Number(rows[0].total), maxId: Number(rows[0].max_id) };
  };

  const readRow = async (client) => {
    const { rows } = await client.query(
      `SELECT total_coins, last_entry_id, updated_at FROM platform_revenue_totals WHERE id = 'treasury'`
    );
    if (!rows[0]) {
      await client.query(
        `INSERT INTO platform_revenue_totals (id, total_coins, last_entry_id, updated_at)
         VALUES ('treasury', 0, 0, NOW()) ON CONFLICT (id) DO NOTHING`
      );
      const again = await client.query(
        `SELECT total_coins, last_entry_id, updated_at FROM platform_revenue_totals WHERE id = 'treasury'`
      );
      return again.rows[0];
    }
    return rows[0];
  };

  const ageOf = (updatedAt) => {
    const at = updatedAt instanceof Date ? updatedAt.getTime() : Date.parse(updatedAt);
    return Number.isFinite(at) ? now() - at : Number.POSITIVE_INFINITY;
  };

  /**
   * A full rebuild. Sums the ledger, and when the cache disagrees writes the sum and counts the
   * correction in this same run, so the repair cannot be silent.
   */
  const rebuildWith = async (client) => {
    const stored = await readRow(client);
    const live = await sumAll(client);
    const cached = Number(stored.total_coins);
    if (live.total === cached && Number(stored.last_entry_id) === live.maxId) {
      return { corrected: false, total: live.total, drift: 0 };
    }
    const drift = live.total - cached;
    await client.query(
      `UPDATE platform_revenue_totals
          SET total_coins = $1, last_entry_id = $2, updated_at = NOW()
        WHERE id = 'treasury'`,
      [live.total, live.maxId]
    );
    metrics?.inc?.(DRIFT_COUNTER);
    logger.warn?.(
      { drift, cached, live: live.total },
      'platform revenue total disagreed with the ledger; corrected from the ledger'
    );
    return { corrected: true, total: live.total, drift };
  };

  /** Runs `work` under a single-flight advisory lock; returns null when another run holds it. */
  const withLock = async (work) => {
    const client = await pool.connect();
    try {
      const { rows } = await client.query('SELECT pg_try_advisory_lock(hashtext($1)) AS got', [SNAPSHOT_LOCK_KEY]);
      if (!rows[0].got) return null;
      try {
        return await work(client);
      } finally {
        await client.query('SELECT pg_advisory_unlock(hashtext($1))', [SNAPSHOT_LOCK_KEY]);
      }
    } finally {
      client.release();
    }
  };

  /**
   * One incremental pass: fold in the rows that appeared since the high-water mark.
   *
   * If the cache is older than maxAgeMs the incremental read is not enough to trust it, because the
   * rows it would skip are rows no tick ever saw. A stale cache rebuilds instead.
   */
  const tick = async () => withLock(async (client) => {
    const stored = await readRow(client);
    if (ageOf(stored.updated_at) > maxAgeMs) {
      const repaired = await rebuildWith(client);
      return { ...repaired, mode: 'rebuild-stale' };
    }
    const since = await sumSince(client, Number(stored.last_entry_id));
    if (since.maxId === Number(stored.last_entry_id)) {
      return { corrected: false, total: Number(stored.total_coins), drift: 0, mode: 'noop' };
    }
    const { rows } = await client.query(
      `UPDATE platform_revenue_totals
          SET total_coins = total_coins + $1, last_entry_id = $2, updated_at = NOW()
        WHERE id = 'treasury'
        RETURNING total_coins`,
      [since.delta, since.maxId]
    );
    return { corrected: false, total: Number(rows[0].total_coins), drift: 0, mode: 'incremental' };
  });

  /** The scheduled repair path. Same correction rule as a stale tick. */
  const rebuild = async () => withLock((client) => rebuildWith(client));

  /**
   * The figure a reader gets. Fresh cache, served as is; stale cache, summed from the ledger, so a
   * dead tick makes the read slower rather than wrong.
   */
  const total = async () => {
    const client = await pool.connect();
    try {
      const stored = await readRow(client);
      if (ageOf(stored.updated_at) <= maxAgeMs) {
        return { total: Number(stored.total_coins), source: 'snapshot', ageMs: ageOf(stored.updated_at) };
      }
      const live = await sumAll(client);
      return { total: live.total, source: 'live-sum', ageMs: ageOf(stored.updated_at) };
    } finally {
      client.release();
    }
  };

  const start = () => {
    if (!platformRevenueSnapshotEnabled(env)) {
      logger.info?.({ flag: PLATFORM_REVENUE_SNAPSHOT_FLAG }, 'platform revenue snapshot is off');
      return false;
    }
    if (running) return true;
    running = true;
    const guard = (fn, label) => () => {
      fn().catch((err) => logger.error?.({ err }, `platform revenue snapshot ${label} failed`));
    };
    tickTimer = setInterval(guard(tick, 'tick'), intervalMs);
    rebuildTimer = setInterval(guard(rebuild, 'rebuild'), rebuildIntervalMs);
    tickTimer.unref?.();
    rebuildTimer.unref?.();
    guard(tick, 'tick')();
    return true;
  };

  const stop = () => {
    if (tickTimer) clearInterval(tickTimer);
    if (rebuildTimer) clearInterval(rebuildTimer);
    tickTimer = null;
    rebuildTimer = null;
    running = false;
  };

  return { tick, rebuild, total, start, stop, isRunning: () => running };
}

export default createPlatformRevenueSnapshot;
