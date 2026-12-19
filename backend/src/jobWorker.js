/**
 * The loop that runs jobs: claim, run the handler, complete or fail.
 *
 * It is a loop in the same process as the API at launch, on purpose. The point of this change is
 * durability and keeping heavy passes off the request path's critical moments, not adding a second
 * service to operate; a worker container can take this same loop later by pointing it at the same
 * table, and nothing in this file assumes it is the only one running.
 *
 * Three behaviours are load-bearing:
 *
 *   - **Serialized by default.** One pass at a time, so a slow retention purge cannot stack behind its
 *     own interval the way a `setInterval` can when a pass outlives its period.
 *   - **Stopping stops claiming.** `stop()` clears the poll timer first, waits for the job in hand, and
 *     releases anything still running past the wait so another worker (or the next boot) can pick it up
 *     immediately instead of after the lease expires. A released job does not spend an attempt.
 *   - **A handler failure is data, not an exception.** It is recorded on the row with a backoff, and the
 *     loop carries on with the next job. An unknown kind is dead-lettered on the spot, because five
 *     retries will not teach the process a handler it does not have.
 */

import os from 'node:os';

function defaultWorkerId() {
  return `${os.hostname()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
}

function withTimeout(promise, timeoutMs, label) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  let timer = null;
  const timeout = new Promise((_, reject) => {
    // Unref'd like every other background timer: a job timeout must never be the reason a process that
    // has nothing else to do stays alive. The loop that owns the work is the thing holding the process.
    timer = setTimeout(() => reject(new Error(`JOB_TIMEOUT after ${timeoutMs} ms (${label})`)), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * @param {object} options
 * @param {object} options.queue                       createJobQueue(...)
 * @param {Record<string, (payload: object, job: object) => Promise<unknown>>} options.handlers
 * @param {number} [options.pollIntervalMs]            how often an idle worker asks for work
 * @param {number} [options.leaseMs]                   the visibility timeout granted at claim
 * @param {number} [options.batchSize]                 jobs claimed per pass (1 keeps passes serialized)
 * @param {number} [options.jobTimeoutMs]              a handler past this is failed, not waited on forever
 * @param {Function} [options.backoffMsFor]            the retry schedule, injectable for tests
 */
export function createJobWorker({
  queue,
  handlers = {},
  logger = console,
  metrics = null,
  workerId = defaultWorkerId(),
  pollIntervalMs = 5_000,
  leaseMs = 60_000,
  batchSize = 1,
  jobTimeoutMs = 10 * 60_000,
  backoffMsFor = null,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval
} = {}) {
  if (!queue || typeof queue.claim !== 'function') throw new Error('createJobWorker needs a queue');

  const inFlight = new Map();
  let timer = null;
  let pumping = null;
  let claimPending = false;
  let started = false;
  let stopping = false;
  let stopPromise = null;

  const handlerFor = (kind) => (typeof handlers[kind] === 'function' ? handlers[kind] : null);

  async function runJob(job) {
    const startedAt = Date.now();
    const handler = handlerFor(job.kind);
    if (!handler) {
      await queue.fail({
        id: job.id,
        workerId,
        error: `NO_HANDLER: no handler registered for job kind "${job.kind}"`,
        permanent: true
      });
      metrics?.inc?.('background_job_dead_total', { kind: job.kind });
      logger?.error?.('background_job_no_handler', { id: job.id, kind: job.kind });
      return { id: job.id, kind: job.kind, ok: false, reason: 'no_handler' };
    }

    try {
      await withTimeout(Promise.resolve().then(() => handler(job.payload || {}, job)), jobTimeoutMs, job.kind);
      await queue.complete({ id: job.id, workerId });
      metrics?.inc?.('background_job_succeeded_total', { kind: job.kind });
      logger?.info?.('background_job_succeeded', { id: job.id, kind: job.kind, durationMs: Date.now() - startedAt });
      return { id: job.id, kind: job.kind, ok: true, durationMs: Date.now() - startedAt };
    } catch (err) {
      const message = err?.message || String(err);
      const delay = typeof backoffMsFor === 'function' ? backoffMsFor(job.attempts) : undefined;
      const row = await queue.fail({ id: job.id, workerId, error: message, ...(delay === undefined ? {} : { backoffMs: delay }) });
      const dead = row?.status === 'dead';
      metrics?.inc?.(dead ? 'background_job_dead_total' : 'background_job_failed_total', { kind: job.kind });
      const line = {
        id: job.id,
        kind: job.kind,
        attempt: job.attempts,
        maxAttempts: job.max_attempts,
        status: row?.status || 'unknown',
        error: message
      };
      if (dead) logger?.error?.('background_job_dead', line);
      else logger?.warn?.('background_job_failed', line);
      return { id: job.id, kind: job.kind, ok: false, error: message, status: row?.status || 'unknown' };
    }
  }

  /** Claim a batch and run it. Public so a test can drive one pass without a timer. */
  async function runOnce({ limit = batchSize } = {}) {
    // A stopped worker claims nothing, and `claimPending` is set synchronously so stop() cannot see an
    // empty in-flight map while the claim is still in the air and release a job it is about to start.
    if (stopping) return [];
    claimPending = true;
    let jobs;
    try {
      jobs = await queue.claim({ workerId, limit, leaseMs });
    } finally {
      claimPending = false;
    }
    if (!jobs.length) return [];
    metrics?.inc?.('background_job_claimed_total', {}, jobs.length);
    const results = [];
    for (const job of jobs) {
      const promise = runJob(job);
      inFlight.set(job.id, { kind: job.kind, promise });
      try {
        results.push(await promise);
      } finally {
        inFlight.delete(job.id);
      }
    }
    return results;
  }

  /** One poll. Not re-entrant: a pass that is still running is not stacked by the next tick. */
  function pump() {
    if (stopping || pumping) return pumping || Promise.resolve([]);
    pumping = runOnce()
      .catch((err) => {
        logger?.error?.('background_job_poll_failed', { error: err?.message || String(err) });
        return [];
      })
      .finally(() => {
        pumping = null;
      });
    return pumping;
  }

  function start() {
    if (started) return { started: false, reason: 'already_started' };
    started = true;
    stopping = false;
    timer = setIntervalFn(pump, pollIntervalMs);
    if (typeof timer?.unref === 'function') timer.unref();
    // One pass straight away: a restart should not wait a whole poll interval to resume work that was
    // already due when the last process died.
    pump();
    return { started: true, workerId, pollIntervalMs, leaseMs, batchSize };
  }

  async function waitForIdle(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (claimPending || inFlight.size > 0) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return false;
      const running = [...(pumping ? [pumping] : []), ...[...inFlight.values()].map((entry) => entry.promise)];
      if (running.length === 0) {
        // A claim is in the air and there is nothing to await yet; give it a moment to land.
        await new Promise((resolve) => setTimeout(resolve, Math.min(remaining, 10)));
        continue;
      }
      await Promise.race([Promise.allSettled(running), new Promise((resolve) => setTimeout(resolve, Math.min(remaining, 50)))]);
    }
    return true;
  }

  /**
   * Stop claiming, then let the job in hand finish or hand it back.
   *
   * The release matters: without it, a job interrupted by a deploy sits `running` until its lease
   * expires, which is minutes of nothing happening for a pass that was fine. Released, the next
   * worker's very next poll takes it.
   */
  function stop({ timeoutMs = 5_000 } = {}) {
    if (stopPromise) return stopPromise;
    stopping = true;
    if (timer) clearIntervalFn(timer);
    timer = null;
    stopPromise = (async () => {
      const drained = await waitForIdle(timeoutMs);
      const released = [];
      for (const [id] of inFlight) {
        try {
          const row = await queue.release({ id, workerId });
          if (row) released.push(id);
        } catch (err) {
          logger?.warn?.('background_job_release_failed', { id, error: err?.message || String(err) });
        }
      }
      if (released.length) {
        metrics?.inc?.('background_job_released_total', {}, released.length);
        logger?.info?.('background_job_released', { ids: released, drained });
      }
      return { drained, released };
    })();
    return stopPromise;
  }

  return {
    workerId,
    start,
    runOnce,
    pump,
    stop,
    isRunning: () => Boolean(timer),
    inFlightCount: () => inFlight.size
  };
}
