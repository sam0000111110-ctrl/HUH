/**
 * Every recurring pass this service runs, in one table, with one switch that decides where each runs.
 *
 * Before this file the schedule was eight `setInterval` calls inside `main()`: five passes that touch
 * the database, one in-memory moderation watch, one in-memory cost meter (that one stays in
 * `server.js` because it samples room state this process holds) and the leaderboard's own scheduler.
 * Nothing survived a restart mid-pass, and a heavy pass ran beside request handling with no record
 * that it had started.
 *
 * With `BACKGROUND_JOBS_ENABLED=true`, five of them move to the durable queue (migration 061):
 *
 *   stale-call-sweep      every 15 s   bills and ends abandoned calls
 *   play-reconcile        every 6 h    asks Google for voided purchases and claws the coins back
 *   retention-purge       every 24 h   deletes records past their window (off until Sam turns it on)
 *   media-quota-sweep     every 6 h    counts objects per account, flags the over-quota ones
 *   leaderboard-snapshot  every 30 s   writes the derived leaderboard table the read path serves
 *
 * What does not move, and why:
 *
 *   - **moderation watch**: it reads the in-memory room registry of this process. There is nothing in
 *     Postgres to claim; a job would run somewhere the rooms are not.
 *   - **livekit cost meter**: same reason, and it lives in `server.js` beside the engines it samples.
 *   - **ledger reconcile**: the pass streams the whole ledger through the store instance this process
 *     already holds, and it is the one job whose value depends on running where that store lives. It is
 *     the next candidate once the worker is its own container with its own store.
 *   - **content purge**: already durable - the queue of rows it drains is in Firestore, and this timer
 *     only decides when to drain it.
 *   - **unlock revoke sweep**: database-driven and would move cleanly; it was not in the approved set
 *     for this change, and it is the simplest next addition.
 *
 * With the flag unset or false, every pass runs on exactly the timer it ran on before, with the same
 * interval, the same boot delay and the same log line. `test/backgroundWork.test.js` holds that table.
 *
 * One rule the runners follow so that both modes stay honest: a runner does its own logging and its own
 * metrics exactly as it always did, and returns `{ ok }` instead of throwing. The timer mode then has
 * nothing to catch, and the job mode turns `ok: false` into a retry - the same failure, handled by
 * whichever mechanism is running it, with the operator's log line identical in both.
 */

import { reconcileLedgerFrom } from './reconcileLedger.js';
import { reconcileVoidedPurchases, playReconciliationConfigured } from './playReconciliation.js';
import { runMediaQuotaSweep } from './mediaQuota.js';
import { sweepPendingPaidMediaRevocations } from './paidMediaRefundRevoke.js';
import { resolveRetentionConfig } from './retentionPurge.js';
import { createBackgroundJobs } from './backgroundJobs.js';

export const BACKGROUND_JOBS_FLAG = 'BACKGROUND_JOBS_ENABLED';

/** The five kinds that move to the queue. A test asserts this list against the specs. */
export const MOVED_JOB_KINDS = Object.freeze([
  'stale-call-sweep',
  'play-reconcile',
  'retention-purge',
  'media-quota-sweep',
  'leaderboard-snapshot'
]);

export function parseBoolFlag(value, defaultValue = false) {
  if (value === undefined || value === null || String(value).trim() === '') return defaultValue;
  return String(value).trim().toLowerCase() === 'true';
}

function envInt(env, name, fallback, minimum) {
  const raw = env?.[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(minimum, Math.round(n));
}

/** A default-on switch: only the literal "false" turns it off, which is what the old inline reads did. */
function flagOff(value) {
  return String(value || 'true').toLowerCase() === 'false';
}

/**
 * The named counters a pass reports, and nothing else.
 *
 * These log lines used to print `JSON.stringify(summary)`, and a summary is returned by a function this
 * file hands `env` to - so the line could carry whatever else the pass put in its result, and a
 * public CI log is not the place to find out. CodeQL flags exactly that shape (`js/clear-text-logging`).
 * So the line is built from an explicit allowlist: numbers and booleans as they are, arrays as their
 * length, and every other value dropped rather than printed. A count is what an operator acts on; a
 * reason string that matters is logged by the module that produced it, with the code it chose.
 */
function counters(summary, names) {
  const out = {};
  for (const name of names) {
    const value = summary?.[name];
    if (typeof value === 'number' || typeof value === 'boolean') out[name] = value;
    else if (Array.isArray(value)) out[name] = value.length;
    else if (value !== undefined && value !== null) out[name] = 'omitted';
  }
  return out;
}

/**
 * Build the schedule. Pure: no timers, no database, no I/O, so a test can assert it row by row.
 *
 * Each spec is {id, kind?, everyMs, bootDelayMs, enabled, run, failureLog, throttleFailureLog?,
 * job?}. `job` is present only on the five the queue can run, and carries the retry budget.
 */
export function buildBackgroundWorkSpecs({
  env = {},
  metrics = null,
  logger = console,
  getLedger = null,
  adminBridge = null,
  runSweeperTick = null,
  runContentPurgeNow = null,
  runRetentionPurgeNow = null,
  realtimeEngine = null,
  leaderboard = null
} = {}) {
  const specs = [];

  // ---- the stale-call sweeper: every 15 s, always on. Billing depends on it.
  //
  // This one throws rather than returning `{ ok }`, because the two callers want different things from
  // the same failure: the timer counts consecutive failures and throttles the log line (a sweeper
  // failing for an hour must not print once every 15 seconds), and the job table records the error and
  // retries with a backoff.
  if (typeof runSweeperTick === 'function') {
    specs.push({
      id: 'stale-call-sweep',
      kind: 'stale-call-sweep',
      everyMs: 15_000,
      bootDelayMs: 0,
      enabled: true,
      run: () => runSweeperTick(),
      failureLog: (err, n) => `[ayer-calls-backend] sweeper tick failed (${n} in a row): ${err?.message || err}`,
      throttleFailureLog: true,
      job: { maxAttempts: 5, leaseMs: 60_000 }
    });
  }

  // ---- moderation watch: in-memory room registry, stays a timer whatever the flag says.
  if (realtimeEngine && typeof realtimeEngine.sweepUnsampledStreams === 'function') {
    const watchIntervalMs = Math.max(15_000, envInt(env, 'STREAM_MODERATION_WATCH_INTERVAL_MS', 30_000, 15_000));
    const graceMs = Math.max(30_000, envInt(env, 'STREAM_MODERATION_GRACE_MS', 180_000, 30_000));
    specs.push({
      id: 'moderation-watch',
      everyMs: watchIntervalMs,
      bootDelayMs: 0,
      enabled: true,
      run: async () => {
        try {
          for (const row of realtimeEngine.sweepUnsampledStreams({ graceMs })) {
            metrics?.inc?.('stream_moderation_unsampled_total');
            console.error(
              `[ayer-calls-backend] stream ${row.streamId} (host ${row.hostUid}) has been live `
              + `${Math.round(row.unsampledForMs / 1000)}s with no moderation sample and `
              + `${row.sampleCount} sample(s) so far: it is live and unchecked`
            );
          }
          return { ok: true };
        } catch (err) {
          console.error(`[ayer-calls-backend] moderation watch failed: ${err?.message || err}`);
          return { ok: false, error: err?.message || String(err) };
        }
      },
      failureLog: (err) => `[ayer-calls-backend] moderation watch failed: ${err?.message || err}`
    });
  }

  // ---- Play voided-purchase reconcile: asks Google directly so a refund does not depend on an RTDN.
  if (typeof getLedger === 'function') {
    const playConfigured = playReconciliationConfigured(env) && !flagOff(env.PLAY_RECONCILE_ENABLED);
    const playIntervalMs = Math.max(60_000, envInt(env, 'PLAY_RECONCILE_INTERVAL_MS', 6 * 60 * 60 * 1000, 60_000));
    specs.push({
      id: 'play-reconcile',
      kind: 'play-reconcile',
      everyMs: playIntervalMs,
      bootDelayMs: 30_000,
      enabled: playConfigured,
      run: async () => {
        try {
          const ledgerForReconcile = await getLedger();
          const summary = await reconcileVoidedPurchases({ ledger: ledgerForReconcile, env });
          if (summary.voided > 0 || summary.failed > 0 || !summary.ok) {
            // A warning line nobody reads is not a report; the counter is what an alert can watch.
            if (!summary.ok || summary.failed > 0) metrics?.inc?.('play_reconcile_failed_total');
            console.warn(`[ayer-calls-backend] play reconcile: ${JSON.stringify(counters(summary, ['ok', 'configured', 'tokens', 'voided', 'failed']))}`);
          }
          return { ok: summary.ok !== false, error: summary.ok === false ? (summary.error || 'PLAY_RECONCILE_INCOMPLETE') : null };
        } catch (err) {
          metrics?.inc?.('play_reconcile_failed_total');
          console.warn(`[ayer-calls-backend] play reconcile failed: ${err?.message || 'UNKNOWN'}`);
          return { ok: false, error: err?.message || 'UNKNOWN' };
        }
      },
      failureLog: (err) => `[ayer-calls-backend] play reconcile failed: ${err?.message || 'UNKNOWN'}`,
      job: { maxAttempts: 3, leaseMs: 5 * 60_000 }
    });
  }

  // ---- ledger conservation, daily. Left in-process: see the header.
  if (typeof getLedger === 'function' && !flagOff(env.LEDGER_RECONCILE_ENABLED)) {
    const ledgerIntervalMs = Math.max(60_000, envInt(env, 'LEDGER_RECONCILE_INTERVAL_MS', 24 * 60 * 60 * 1000, 60_000));
    specs.push({
      id: 'ledger-reconcile',
      everyMs: ledgerIntervalMs,
      bootDelayMs: 5 * 60 * 1000,
      enabled: true,
      run: async () => {
        try {
          const ledgerForReconcile = await getLedger();
          // Streamed in batches, so a large ledger does not have to fit in memory (P5-05). An
          // incomplete pass is reported as incomplete and never as a clean ledger: it used to be
          // caught and logged while the drift metric stayed flat, so "no drift" and "the check did not
          // finish" looked identical from outside.
          const report = await reconcileLedgerFrom(ledgerForReconcile, {
            batchSize: Number(env.LEDGER_RECONCILE_BATCH_SIZE || 500),
            ...(await ledgerForReconcile.reconcilePlatformRevenueOptions?.() ?? {})
          });
          if (!report.complete) {
            metrics?.inc?.('ledger_reconciliation_incomplete_total');
            logger?.error?.('ledger_reconciliation_incomplete', { error: report.error || 'UNKNOWN' });
            return { ok: false, error: report.error || 'INCOMPLETE' };
          }
          if (!report.ok) {
            metrics?.inc?.('ledger_reconciliation_drift_total');
            logger?.error?.('ledger_reconciliation_drift', {
              discrepancyCount: report.discrepancyCount,
              first: report.discrepancies[0] || null
            });
          }
          return { ok: true };
        } catch (err) {
          metrics?.inc?.('ledger_reconciliation_failed_total');
          logger?.error?.('ledger_reconciliation_failed', { error: err?.message || 'UNKNOWN' });
          return { ok: false, error: err?.message || 'UNKNOWN' };
        }
      },
      failureLog: (err) => `[ayer-calls-backend] ledger reconcile failed: ${err?.message || 'UNKNOWN'}`
    });
  }

  // ---- content purge: drains the durable Firestore queue of deleted-account leftovers.
  if (typeof runContentPurgeNow === 'function' && !flagOff(env.CONTENT_PURGE_ENABLED)) {
    const purgeIntervalMs = Math.max(60_000, envInt(env, 'CONTENT_PURGE_INTERVAL_MS', 10 * 60 * 1000, 60_000));
    specs.push({
      id: 'content-purge',
      everyMs: purgeIntervalMs,
      bootDelayMs: 45_000,
      enabled: true,
      run: async () => {
        try {
          const summary = await runContentPurgeNow({ limit: 50 });
          if (summary.purged > 0 || summary.failed > 0 || summary.deferred > 0 || summary.errors > 0) {
            console.warn(`[ayer-calls-backend] content purge: ${JSON.stringify(counters(summary, ['purged', 'failed', 'deferred', 'needsHuman', 'errors']))}`);
          }
          return { ok: true };
        } catch (err) {
          console.warn(`[ayer-calls-backend] content purge failed: ${err?.message || 'UNKNOWN'}`);
          return { ok: false, error: err?.message || 'UNKNOWN' };
        }
      },
      failureLog: (err) => `[ayer-calls-backend] content purge failed: ${err?.message || 'UNKNOWN'}`
    });
  }

  // ---- retention enforcement. Off until Sam turns it on, and dry by default when it is on: a pass
  // logs what it would delete and removes nothing until RETENTION_PURGE_DRY_RUN=false.
  const retentionConfig = resolveRetentionConfig(env);
  if (typeof runRetentionPurgeNow === 'function' && retentionConfig.enabled) {
    const retentionIntervalMs = Math.max(60 * 60 * 1000, envInt(env, 'RETENTION_PURGE_INTERVAL_MS', 24 * 60 * 60 * 1000, 60 * 60 * 1000));
    specs.push({
      id: 'retention-purge',
      kind: 'retention-purge',
      everyMs: retentionIntervalMs,
      bootDelayMs: 60_000,
      enabled: true,
      run: async () => {
        try {
          const summary = await runRetentionPurgeNow({});
          console.warn(`[ayer-calls-backend] retention purge: ${JSON.stringify(counters(summary, ['parked', 'parkedAccounts', 'anonymisedPayouts', 'deletedAccounts', 'deletedCalls', 'deletedStreams']))}`);
          // An account that cannot be deleted is a question for a person: the financial record is kept
          // and the account is detached from it, or the row is parked. Either way it is not a number to
          // leave in a log line nobody reads, so it gets its own error line and a metric.
          if (Number(summary?.parked || 0) > 0) {
            metrics?.inc?.('huh_retention_accounts_parked_total', {}, Number(summary.parked));
            logger?.error?.('retention_accounts_parked', {
              parked: Number(summary.parked),
              accounts: summary.parkedAccounts || []
            });
          }
          if (Number(summary?.anonymisedPayouts || 0) > 0) {
            metrics?.inc?.('huh_retention_payouts_detached_total', {}, Number(summary.anonymisedPayouts));
          }
          return { ok: true, summary };
        } catch (err) {
          console.warn(`[ayer-calls-backend] retention purge failed: ${err?.message || 'UNKNOWN'}`);
          return { ok: false, error: err?.message || 'UNKNOWN' };
        }
      },
      failureLog: (err) => `[ayer-calls-backend] retention purge failed: ${err?.message || 'UNKNOWN'}`,
      job: { maxAttempts: 3, leaseMs: 30 * 60_000 }
    });
  }

  // ---- per-account media quota. Deletion stays off unless MEDIA_QUOTA_DELETE=true.
  if (typeof getLedger === 'function' && adminBridge && !flagOff(env.MEDIA_QUOTA_ENABLED)) {
    const quotaIntervalMs = Math.max(60 * 60 * 1000, envInt(env, 'MEDIA_QUOTA_INTERVAL_MS', 6 * 60 * 60 * 1000, 60 * 60 * 1000));
    const quotaObjects = Number(env.MEDIA_QUOTA_MAX_OBJECTS || '') || undefined;
    const quotaBytes = Number(env.MEDIA_QUOTA_MAX_BYTES || '') || undefined;
    const quotaDeliveredPaidObjects = Number(env.MEDIA_QUOTA_DELIVERED_PAID_OBJECTS || '') || undefined;
    const quotaDeliveredPaidBytes = Number(env.MEDIA_QUOTA_DELIVERED_PAID_BYTES || '') || undefined;
    specs.push({
      id: 'media-quota-sweep',
      kind: 'media-quota-sweep',
      everyMs: quotaIntervalMs,
      bootDelayMs: 10 * 60 * 1000,
      enabled: true,
      run: async () => {
        try {
          const summary = await runMediaQuotaSweep({
            adminBridge,
            ledger: await getLedger(),
            deleteEnabled: String(env.MEDIA_QUOTA_DELETE || 'false').toLowerCase() === 'true',
            maxObjects: quotaObjects,
            maxBytes: quotaBytes,
            deliveredPaidMaxObjects: quotaDeliveredPaidObjects,
            deliveredPaidMaxBytes: quotaDeliveredPaidBytes
          });
          if (summary.overQuota > 0 || summary.errors?.length || summary.ok === false) {
            console.warn(`[ayer-calls-backend] media quota: ${JSON.stringify(counters(summary, ['ok', 'accounts', 'overQuota', 'deleted', 'deletedBytes', 'flagged', 'errors']))}`);
          }
          return { ok: summary.ok !== false, error: summary.ok === false ? ((summary.errors || []).join('; ') || 'INCOMPLETE') : null };
        } catch (err) {
          console.warn(`[ayer-calls-backend] media quota sweep failed: ${err?.message || 'UNKNOWN'}`);
          return { ok: false, error: err?.message || 'UNKNOWN' };
        }
      },
      failureLog: (err) => `[ayer-calls-backend] media quota sweep failed: ${err?.message || 'UNKNOWN'}`,
      job: { maxAttempts: 3, leaseMs: 15 * 60_000 }
    });
  }

  // ---- unlock revoke sweep: finishes the delivered-copy revocations a refund could not delete.
  if (adminBridge && !flagOff(env.UNLOCK_REVOKE_SWEEP_ENABLED)) {
    const unlockRevokeIntervalMs = Math.max(5 * 60 * 1000, envInt(env, 'UNLOCK_REVOKE_SWEEP_INTERVAL_MS', 30 * 60 * 1000, 5 * 60 * 1000));
    const unlockRevokeBatch = Number(env.UNLOCK_REVOKE_SWEEP_BATCH || '') || 50;
    specs.push({
      id: 'unlock-revoke-sweep',
      everyMs: unlockRevokeIntervalMs,
      bootDelayMs: 2 * 60 * 1000,
      enabled: true,
      run: async () => {
        try {
          const summary = await sweepPendingPaidMediaRevocations({ adminBridge, batchSize: unlockRevokeBatch });
          if (summary.stillPending > 0 || summary.failed > 0 || summary.errors?.length || summary.ok === false) {
            console.warn(`[ayer-calls-backend] unlock revoke sweep: ${JSON.stringify(counters(summary, ['ok', 'queued', 'scanned', 'retried', 'removed', 'failed', 'stillPending', 'errors']))}`);
          }
          return { ok: true };
        } catch (err) {
          console.warn(`[ayer-calls-backend] unlock revoke sweep failed: ${err?.message || 'UNKNOWN'}`);
          return { ok: false, error: err?.message || 'UNKNOWN' };
        }
      },
      failureLog: (err) => `[ayer-calls-backend] unlock revoke sweep failed: ${err?.message || 'UNKNOWN'}`
    });
  }

  // ---- the leaderboard snapshot: its own scheduler owns the timer, so it is a spec with a marker.
  if (leaderboard && typeof leaderboard.runOnce === 'function') {
    const intervalMs = Number(leaderboard.config?.intervalMs) || 30_000;
    specs.push({
      id: 'leaderboard-snapshot',
      kind: 'leaderboard-snapshot',
      everyMs: intervalMs,
      bootDelayMs: 0,
      enabled: Boolean(leaderboard.config?.enabled),
      leaderboardScheduler: true,
      run: async () => {
        const result = await leaderboard.runOnce();
        // runOnce reports its own errors instead of throwing. A skip is not a failure; a real one is a
        // retry in the job table and a line from the module on the timer, which is what it has always
        // been.
        const failed = Boolean(
          result && result.ok === false
          && result.skipped !== 'in_flight' && result.skipped !== 'locked_elsewhere' && result.skipped !== 'disabled'
        );
        return { ok: !failed, error: failed ? (result.error || result.skipped || 'LEADERBOARD_SNAPSHOT_FAILED') : null };
      },
      failureLog: (err) => `[ayer-calls-backend] leaderboard snapshot failed: ${err?.message || 'UNKNOWN'}`,
      job: { maxAttempts: 3, leaseMs: 10 * 60_000 }
    });
  }

  return specs;
}

/**
 * Start the passes. Flag off: the timers, exactly as before. Flag on: the five move to the queue and
 * the rest keep their timers.
 *
 * Returns handles and one `stop()` that stops every timer, the leaderboard scheduler and the worker.
 */
export function createBackgroundWork({
  env = {},
  logger = console,
  metrics = null,
  getPool = null,
  deps = {},
  setIntervalFn = setInterval,
  setTimeoutFn = setTimeout,
  clearIntervalFn = clearInterval,
  clearTimeoutFn = clearTimeout,
  jobsFactory = createBackgroundJobs
} = {}) {
  const jobsEnabled = parseBoolFlag(env.BACKGROUND_JOBS_ENABLED, false);
  const specs = buildBackgroundWorkSpecs({ env, metrics, logger, ...deps });
  const handles = [];
  let jobs = null;
  let stopped = false;
  let stopPromise = null;

  // The timer path's safety net. A runner that returns `{ ok: false }` has already logged its own
  // failure, so this only ever fires for something a runner did not catch - and in the sweeper's case
  // it is the counter that keeps a persistent fault from printing every 15 seconds.
  const runSafely = (spec) => {
    let failures = 0;
    return async () => {
      try {
        await spec.run();
        failures = 0;
      } catch (err) {
        failures += 1;
        const n = failures;
        const shouldLog = spec.throttleFailureLog ? n === 1 || n % 20 === 0 : true;
        if (shouldLog) console.error(spec.failureLog(err, n));
      }
    };
  };

  const startTimer = (spec) => {
    const run = runSafely(spec);
    // The wrapper carries the pass's id as its function name. Two things read it: a stack trace that
    // should say which pass it was, and the accelerated startup harness, which scales the named boot
    // jobs instead of every timer in the process (`test/fixtures/startupJobs.mjs`).
    Object.defineProperty(run, 'name', { value: spec.id, configurable: true });
    const timer = setIntervalFn(run, spec.everyMs);
    if (typeof timer?.unref === 'function') timer.unref();
    let boot = null;
    if (spec.bootDelayMs > 0) {
      boot = setTimeoutFn(run, spec.bootDelayMs);
      if (typeof boot?.unref === 'function') boot.unref();
    }
    handles.push({ id: spec.id, everyMs: spec.everyMs, timer, boot });
  };

  const moved = [];
  for (const spec of specs) {
    if (!spec.enabled) continue;
    if (jobsEnabled && spec.job) {
      moved.push(spec);
      continue;
    }
    // The leaderboard's timer mode is its own scheduler, started below; its job mode is the queue.
    if (spec.leaderboardScheduler) continue;
    startTimer(spec);
  }

  let leaderboardStart = { started: false, reason: 'not_configured' };
  if (!jobsEnabled && deps.leaderboard && typeof deps.leaderboard.start === 'function') {
    leaderboardStart = deps.leaderboard.start();
  }

  if (jobsEnabled) {
    jobs = jobsFactory({
      getPool,
      logger,
      metrics,
      specs: moved.map((spec) => ({
        kind: spec.kind,
        everyMs: spec.everyMs,
        // A runner reports failure as data; the queue retries on a thrown error. This is the one place
        // the two are translated, so no runner has to know which mechanism is running it.
        run: async () => {
          const result = await spec.run();
          if (result && result.ok === false) throw new Error(result.error || `${spec.kind} reported failure`);
          return result;
        },
        maxAttempts: spec.job.maxAttempts ?? 3
      })),
      pollIntervalMs: envInt(env, 'BACKGROUND_JOB_POLL_MS', 5_000, 1_000),
      schedulerIntervalMs: envInt(env, 'BACKGROUND_JOB_SCHEDULER_MS', 15_000, 1_000),
      leaseMs: envInt(env, 'BACKGROUND_JOB_LEASE_MS', 10 * 60_000, 30_000),
      jobTimeoutMs: envInt(env, 'BACKGROUND_JOB_TIMEOUT_MS', 8 * 60_000, 10_000)
    });
    jobs.start().then((result) => {
      if (result.started) {
        console.log(`[ayer-calls-backend] background jobs: worker ${result.workerId} running ${result.kinds.join(', ')}; scheduler every ${result.schedulerIntervalMs} ms`);
      } else {
        console.warn(`[ayer-calls-backend] background jobs: not started (${result.reason})`);
      }
    }).catch((err) => {
      console.warn(`[ayer-calls-backend] background jobs: failed to start: ${err?.message || err}`);
    });
  }

  const stop = ({ timeoutMs = 5_000 } = {}) => {
    if (stopPromise) return stopPromise;
    stopped = true;
    for (const handle of handles) {
      if (handle.timer) clearIntervalFn(handle.timer);
      if (handle.boot) clearTimeoutFn(handle.boot);
      handle.timer = null;
      handle.boot = null;
    }
    if (deps.leaderboard && typeof deps.leaderboard.stop === 'function') deps.leaderboard.stop();
    stopPromise = (async () => {
      const jobStop = jobs ? await jobs.stop({ timeoutMs }) : null;
      return { stopped: true, timers: handles.map((h) => h.id), jobs: jobStop };
    })();
    return stopPromise;
  };

  return {
    jobsEnabled,
    mode: jobsEnabled ? 'jobs' : 'timers',
    specs,
    movedKinds: moved.map((spec) => spec.kind),
    timers: handles.map((h) => ({ id: h.id, everyMs: h.everyMs })),
    leaderboardStart,
    get jobs() { return jobs; },
    stop,
    beginStop: () => { stop().catch(() => {}); },
    isStopped: () => stopped
  };
}
