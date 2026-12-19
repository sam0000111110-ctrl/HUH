/**
 * Recurring work on the job table: one scheduler that enqueues what is due, one worker that runs it.
 *
 * The scheduler is not the source of truth for "when did this last run" - the table is. A tick asks a
 * single question per kind: is there a live row, or a success newer than this kind's interval? If not,
 * insert one. That is why a restart does not skip a pass and why two processes running this scheduler
 * cannot enqueue the same pass twice: the NOT EXISTS and the partial unique index on the dedupe key
 * are the same decision made once, in the database.
 *
 * The worker is `jobWorker.js`; this file only decides what kinds exist and how often they are due.
 */

import { createJobQueue } from './jobQueue.js';
import { createJobWorker } from './jobWorker.js';

const DEFAULT_PRUNE_SUCCEEDED_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_PRUNE_DEAD_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * @param {object} options
 * @param {() => Promise<{query: Function}|null>} options.getPool  the pool the API already uses
 * @param {Array<{kind: string, everyMs: number, run: Function, maxAttempts?: number, leaseMs?: number}>} options.specs
 */
export function createBackgroundJobs({
  getPool = null,
  specs = [],
  logger = console,
  metrics = null,
  pollIntervalMs = 5_000,
  schedulerIntervalMs = 15_000,
  batchSize = 1,
  leaseMs = 60_000,
  jobTimeoutMs = 10 * 60_000,
  pruneEveryMs = 60 * 60 * 1000,
  pruneSucceededOlderThanMs = DEFAULT_PRUNE_SUCCEEDED_MS,
  pruneDeadOlderThanMs = DEFAULT_PRUNE_DEAD_MS,
  workerId = undefined,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  now = () => Date.now(),
  queueFactory = createJobQueue,
  workerFactory = createJobWorker
} = {}) {
  const recurring = specs.filter((spec) => spec && typeof spec.run === 'function' && spec.kind);
  let queue = null;
  let worker = null;
  let schedulerTimer = null;
  let started = false;
  let stopping = false;
  let lastPrunedAt = 0;

  const handlers = Object.fromEntries(recurring.map((spec) => [spec.kind, spec.run]));

  async function enqueueDue() {
    const enqueued = [];
    for (const spec of recurring) {
      const row = await queue.enqueueIfDue({
        kind: spec.kind,
        intervalMs: spec.everyMs,
        maxAttempts: spec.maxAttempts ?? 3
      });
      if (row) enqueued.push({ id: row.id, kind: row.kind });
    }
    return enqueued;
  }

  async function pruneIfDue() {
    const at = now();
    if (lastPrunedAt && at - lastPrunedAt < pruneEveryMs) return null;
    lastPrunedAt = at;
    try {
      return await queue.prune({ succeededOlderThanMs: pruneSucceededOlderThanMs, deadOlderThanMs: pruneDeadOlderThanMs });
    } catch (err) {
      logger?.warn?.('background_job_prune_failed', { error: err?.message || String(err) });
      return null;
    }
  }

  /** One scheduler pass: enqueue every kind that is due, then prune finished rows once an hour. */
  async function runSchedulerOnce() {
    if (!queue) return { enqueued: [], pruned: null };
    if (stopping) return { enqueued: [], pruned: null };
    const enqueued = await enqueueDue();
    if (enqueued.length) metrics?.inc?.('background_job_enqueued_total', {}, enqueued.length);
    const pruned = await pruneIfDue();
    return { enqueued, pruned };
  }

  async function start() {
    if (started) return { started: false, reason: 'already_started' };
    let pool = null;
    try {
      pool = typeof getPool === 'function' ? await getPool() : null;
    } catch (err) {
      logger?.error?.('background_jobs_pool_failed', { error: err?.message || String(err) });
      return { started: false, reason: 'pool_failed' };
    }
    if (!pool || typeof pool.query !== 'function') {
      // An in-memory deployment has no queue, the same way it has no ledger. The timers that were not
      // moved keep running; the moved ones are logged and skipped rather than pretending.
      logger?.warn?.('background_jobs_no_pool', { reason: 'no Postgres pool; the moved passes do not run' });
      return { started: false, reason: 'no_pool' };
    }

    queue = queueFactory({ query: (sql, params) => pool.query(sql, params) });
    worker = workerFactory({
      queue,
      handlers,
      logger,
      metrics,
      ...(workerId ? { workerId } : {}),
      pollIntervalMs,
      leaseMs,
      batchSize,
      jobTimeoutMs
    });
    worker.start();
    schedulerTimer = setIntervalFn(() => {
      runSchedulerOnce().catch((err) => logger?.error?.('background_job_scheduler_failed', { error: err?.message || String(err) }));
    }, schedulerIntervalMs);
    if (typeof schedulerTimer?.unref === 'function') schedulerTimer.unref();
    // The first pass is immediate: after a restart, a pass that was due while the process was down is
    // due now, not one scheduler interval from now.
    runSchedulerOnce().catch((err) => logger?.error?.('background_job_scheduler_failed', { error: err?.message || String(err) }));
    started = true;
    stopping = false;
    return {
      started: true,
      kinds: recurring.map((spec) => spec.kind),
      pollIntervalMs,
      schedulerIntervalMs,
      workerId: worker.workerId
    };
  }

  /** Stop the scheduler first, then let the worker finish or release what it holds. */
  async function stop({ timeoutMs = 5_000 } = {}) {
    stopping = true;
    if (schedulerTimer) clearIntervalFn(schedulerTimer);
    schedulerTimer = null;
    if (!worker) return { stopped: false, reason: 'not_started' };
    const result = await worker.stop({ timeoutMs });
    return { stopped: true, ...result };
  }

  return {
    start,
    stop,
    runSchedulerOnce,
    get worker() { return worker; },
    get queue() { return queue; },
    kinds: () => recurring.map((spec) => spec.kind)
  };
}
