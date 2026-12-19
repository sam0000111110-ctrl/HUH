/**
 * The queue itself: enqueue, claim, complete, fail, release, prune.
 *
 * Everything here is SQL against `background_jobs` (migration 061) and nothing here knows what a job
 * does. The delivery contract is at-least-once:
 *
 *   - `claim` takes rows with `FOR UPDATE SKIP LOCKED`, so two workers polling at the same moment take
 *     different rows instead of both taking the same one. That is the whole reason the claim is one
 *     statement and not a select followed by an update.
 *   - a claimed row is `running` with `locked_until` in the future. If the worker dies, nothing marks
 *     the row failed; the lease simply runs out and the next claim takes it again. That is the
 *     visibility timeout, and it is why a crash loses no work.
 *   - a failure puts the row back to `pending` with a later `run_at`, doubling each time up to a cap.
 *     Past `max_attempts` it becomes `dead` and stays there with its `last_error`: a dead-letter row is
 *     read by a person, not retried forever.
 *   - `release` is for a shutdown, not a failure: it returns the row to `pending` immediately and gives
 *     the attempt back, because an interrupted run did not fail.
 *
 * `attempts` is incremented when the row is claimed, not when it fails, so a job whose handler crashes
 * the whole process still burns an attempt and cannot loop forever.
 */

export const JOB_STATUS = Object.freeze({
  PENDING: 'pending',
  RUNNING: 'running',
  SUCCEEDED: 'succeeded',
  DEAD: 'dead'
});

export const DEFAULT_BACKOFF = Object.freeze({ baseMs: 30_000, factor: 2, maxMs: 30 * 60_000 });

/**
 * The delay before attempt N+1, where N is the attempt that just failed: 30 s, 60 s, 120 s ... capped.
 * Pure, so the retry schedule is testable without a clock or a database.
 */
export function backoffMsFor(attempts, { baseMs = DEFAULT_BACKOFF.baseMs, factor = DEFAULT_BACKOFF.factor, maxMs = DEFAULT_BACKOFF.maxMs } = {}) {
  const n = Math.max(1, Math.trunc(Number(attempts) || 1));
  const raw = baseMs * Math.pow(factor, n - 1);
  if (!Number.isFinite(raw)) return maxMs;
  return Math.max(0, Math.min(maxMs, Math.round(raw)));
}

function asLimit(value, fallback, max) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(max, Math.max(1, Math.trunc(n)));
}

function asMs(value, fallback, minimum = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(minimum, Math.trunc(n));
}

/**
 * @param {object} options
 * @param {(sql: string, params?: unknown[]) => Promise<{rows: object[]}>} options.query  a pool or client
 */
export function createJobQueue({ query } = {}) {
  if (typeof query !== 'function') throw new Error('createJobQueue needs a query function');

  /**
   * Add a job. Returns the row, or null when a live job with the same dedupe key already exists.
   *
   * `ON CONFLICT DO NOTHING` with no target covers the partial unique index, which is what makes two
   * schedulers racing on the same recurring kind insert exactly one row.
   */
  async function enqueue({ kind, payload = {}, runAt = null, maxAttempts = 5, dedupeKey = null } = {}) {
    const name = String(kind || '').trim();
    if (!name) throw new Error('enqueue needs a kind');
    const res = await query(
      `INSERT INTO background_jobs (kind, payload, run_at, max_attempts, dedupe_key)
       VALUES ($1, $2::jsonb, COALESCE($3::timestamptz, now()), $4, $5)
       ON CONFLICT DO NOTHING
       RETURNING id, kind, status, run_at, attempts, max_attempts, dedupe_key`,
      [name, JSON.stringify(payload ?? {}), runAt, asLimit(maxAttempts, 5, 100), dedupeKey ? String(dedupeKey) : null]
    );
    return res.rows[0] || null;
  }

  /**
   * Take up to `limit` due jobs for this worker, or none.
   *
   * The two halves of the WHERE are the two ways a job is claimable: it is pending and due, or it is
   * running with an expired lease (its worker died). Both are ordered by run_at so a retry does not
   * starve behind fresh work.
   */
  async function claim({ workerId, limit = 1, leaseMs = 60_000 } = {}) {
    const who = String(workerId || '').trim();
    if (!who) throw new Error('claim needs a workerId');
    const res = await query(
      `WITH due AS (
         SELECT id
           FROM background_jobs
          WHERE (status = 'pending' AND run_at <= now())
             OR (status = 'running' AND locked_until IS NOT NULL AND locked_until < now())
          ORDER BY run_at ASC, id ASC
          FOR UPDATE SKIP LOCKED
          LIMIT $2
       )
       UPDATE background_jobs AS j
          SET status = 'running',
              attempts = j.attempts + 1,
              locked_by = $1,
              locked_until = now() + ($3::double precision * interval '1 millisecond'),
              updated_at = now()
         FROM due
        WHERE j.id = due.id
       RETURNING j.id, j.kind, j.payload, j.attempts, j.max_attempts, j.run_at, j.locked_until`,
      [who, asLimit(limit, 1, 100), asMs(leaseMs, 60_000, 1_000)]
    );
    return res.rows;
  }

  /** Mark a claimed job done. Scoped to this worker's claim, so a stale worker cannot finish a stolen row. */
  async function complete({ id, workerId } = {}) {
    const res = await query(
      `UPDATE background_jobs
          SET status = 'succeeded',
              locked_by = NULL,
              locked_until = NULL,
              last_error = NULL,
              finished_at = now(),
              updated_at = now()
        WHERE id = $1 AND locked_by = $2 AND status = 'running'
        RETURNING id, kind, status, attempts`,
      [id, String(workerId || '')]
    );
    return res.rows[0] || null;
  }

  /**
   * Record a failure. Back to pending with a backoff, or dead once the attempts are spent.
   *
   * `permanent: true` is for a failure no retry can fix (an unknown kind, a payload the handler cannot
   * read): the row goes straight to dead so the queue does not spend five attempts proving it.
   */
  async function fail({ id, workerId, error = null, backoffMs = null, permanent = false } = {}) {
    const delay = backoffMs === null ? DEFAULT_BACKOFF.baseMs : asMs(backoffMs, DEFAULT_BACKOFF.baseMs, 0);
    const res = await query(
      `UPDATE background_jobs
          SET status = CASE WHEN $5::boolean OR attempts >= max_attempts THEN 'dead' ELSE 'pending' END,
              run_at = CASE WHEN $5::boolean OR attempts >= max_attempts THEN run_at
                            ELSE now() + ($4::double precision * interval '1 millisecond') END,
              last_error = $3,
              locked_by = NULL,
              locked_until = NULL,
              finished_at = CASE WHEN $5::boolean OR attempts >= max_attempts THEN now() ELSE NULL END,
              updated_at = now()
        WHERE id = $1 AND locked_by = $2 AND status = 'running'
        RETURNING id, kind, status, attempts, max_attempts, last_error`,
      [id, String(workerId || ''), error === null ? null : String(error).slice(0, 4000), delay, Boolean(permanent)]
    );
    return res.rows[0] || null;
  }

  /**
   * Give a claimed job back without spending an attempt: the worker is stopping, not failing.
   * Attempts is decremented because it was incremented at claim time.
   */
  async function release({ id, workerId } = {}) {
    const res = await query(
      `UPDATE background_jobs
          SET status = 'pending',
              attempts = GREATEST(attempts - 1, 0),
              locked_by = NULL,
              locked_until = NULL,
              updated_at = now()
        WHERE id = $1 AND locked_by = $2 AND status = 'running'
        RETURNING id, kind, status, attempts`,
      [id, String(workerId || '')]
    );
    return res.rows[0] || null;
  }

  /** Delete finished rows by age, so the table stays a queue rather than a log. Returns the counts. */
  async function prune({ succeededOlderThanMs = 7 * 24 * 60 * 60 * 1000, deadOlderThanMs = 30 * 24 * 60 * 60 * 1000 } = {}) {
    const res = await query(
      `DELETE FROM background_jobs
        WHERE (status = 'succeeded' AND finished_at < now() - ($1::double precision * interval '1 millisecond'))
           OR (status = 'dead' AND finished_at < now() - ($2::double precision * interval '1 millisecond'))
        RETURNING status`,
      [asMs(succeededOlderThanMs, 0, 0), asMs(deadOlderThanMs, 0, 0)]
    );
    const counts = { succeeded: 0, dead: 0 };
    for (const row of res.rows) counts[row.status] = (counts[row.status] || 0) + 1;
    return counts;
  }

  /**
   * Enqueue a recurring kind when nothing live exists and the last success is older than its interval.
   *
   * One statement, so the check and the insert cannot interleave with another scheduler: the NOT EXISTS
   * sees a pending row the other scheduler just inserted, and the unique index refuses the rest.
   */
  async function enqueueIfDue({ kind, intervalMs, maxAttempts = 3, payload = {} } = {}) {
    const name = String(kind || '').trim();
    if (!name) throw new Error('enqueueIfDue needs a kind');
    const res = await query(
      `INSERT INTO background_jobs (kind, payload, run_at, max_attempts, dedupe_key)
       SELECT $1, $2::jsonb, now(), $3, $1
        WHERE NOT EXISTS (
          SELECT 1 FROM background_jobs
           WHERE kind = $1
             AND (status IN ('pending', 'running')
                  OR (status = 'succeeded' AND finished_at > now() - ($4::double precision * interval '1 millisecond')))
        )
       ON CONFLICT DO NOTHING
       RETURNING id, kind, status, run_at`,
      [name, JSON.stringify(payload ?? {}), asLimit(maxAttempts, 3, 100), asMs(intervalMs, 60_000, 0)]
    );
    return res.rows[0] || null;
  }

  /** Counts by status, for a test and for the operator who asks "is the queue draining". */
  async function counts() {
    const res = await query(`SELECT status, count(*)::int AS n FROM background_jobs GROUP BY status`);
    const out = { pending: 0, running: 0, succeeded: 0, dead: 0 };
    for (const row of res.rows) out[row.status] = Number(row.n) || 0;
    return out;
  }

  /** The newest dead rows, for the operator and for a test that asserts what a dead letter says. */
  async function recentDead({ limit = 20 } = {}) {
    const res = await query(
      `SELECT id, kind, payload, attempts, max_attempts, last_error, finished_at
         FROM background_jobs
        WHERE status = 'dead'
        ORDER BY finished_at DESC NULLS LAST, id DESC
        LIMIT $1`,
      [asLimit(limit, 20, 500)]
    );
    return res.rows;
  }

  return { enqueue, claim, complete, fail, release, prune, enqueueIfDue, counts, recentDead };
}
