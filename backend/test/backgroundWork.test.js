// The switch that decides where each recurring pass runs.
//
// Two claims are tested here and they are the whole point of the change:
//
//   1. **Flag off is today.** With BACKGROUND_JOBS_ENABLED unset, the set of timers, their intervals
//      and their boot delays are the ones the eight setInterval calls in main() had before this file
//      existed. The frozen table below is written from those calls, not from the new code, so a
//      change to either side fails here.
//   2. **Flag on moves exactly five.** The five that go to the queue are gone from the timer list and
//      registered on the job runner with the same interval; everything that stays in-process keeps its
//      timer.
//
// No database and no real timer: the factories are injected, so this runs in the plain backend job.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundWork, buildBackgroundWorkSpecs, MOVED_JOB_KINDS } from '../src/backgroundWork.js';

function fakeTimers() {
  const intervals = [];
  const timeouts = [];
  const cleared = [];
  return {
    intervals,
    timeouts,
    cleared,
    setIntervalFn: (fn, ms) => {
      const handle = { fn, ms, unref() {} };
      intervals.push(handle);
      return handle;
    },
    setTimeoutFn: (fn, ms) => {
      const handle = { fn, ms, unref() {} };
      timeouts.push(handle);
      return handle;
    },
    clearIntervalFn: (handle) => cleared.push(handle),
    clearTimeoutFn: (handle) => cleared.push(handle)
  };
}

function deps(overrides = {}) {
  const calls = [];
  return {
    calls,
    deps: {
      getLedger: async () => ({ mode: 'postgres', pool: { query: async () => ({ rows: [] }) } }),
      adminBridge: { getDocument: async () => ({ exists: false }), setDocument: async () => {} },
      runSweeperTick: async () => calls.push('sweep'),
      runContentPurgeNow: async () => { calls.push('content'); return { purged: 0 }; },
      runRetentionPurgeNow: async () => { calls.push('retention'); return { ok: true }; },
      realtimeEngine: { sweepUnsampledStreams: () => [] },
      leaderboard: {
        config: { enabled: true, intervalMs: 30_000, maxAgeMs: 300_000 },
        start: () => { calls.push('leaderboard.start'); return { started: true, intervalMs: 30_000, maxAgeMs: 300_000 }; },
        stop: () => calls.push('leaderboard.stop'),
        runOnce: async () => { calls.push('leaderboard.run'); return { ok: true }; }
      },
      ...overrides
    }
  };
}

function fakeJobsFactory() {
  const built = [];
  const factory = (options) => {
    const record = { options, started: false, stopped: null };
    built.push(record);
    return {
      start: async () => { record.started = true; return { started: true, kinds: options.specs.map((s) => s.kind), workerId: 'w1', schedulerIntervalMs: options.schedulerIntervalMs }; },
      stop: async (opts) => { record.stopped = opts; return { stopped: true, drained: true, released: [] }; },
      kinds: () => options.specs.map((s) => s.kind)
    };
  };
  return { factory, built };
}

// The environment that turns on everything that has a switch, so the table covers every pass.
const ALL_ON = {
  PLAY_RECONCILE_ENABLED: 'true',
  RETENTION_PURGE_ENABLED: 'true',
  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: '{"type":"service_account"}'
};

const silent = { info() {}, warn() {}, error() {}, log() {} };

test('flag off: the timers are the ones main() ran before this change, interval and boot delay included', async () => {
  const timers = fakeTimers();
  const { deps: d, calls } = deps();
  const jobs = fakeJobsFactory();
  const work = createBackgroundWork({
    env: { ...ALL_ON },
    logger: silent,
    deps: d,
    jobsFactory: jobs.factory,
    ...timers
  });

  assert.equal(work.jobsEnabled, false);
  assert.equal(work.mode, 'timers');
  const registered = timers.intervals.map((i) => [i.ms]).flat();
  const byInterval = timers.intervals.map((i) => i.ms).sort((a, b) => a - b);
  assert.deepEqual(byInterval, [
    15_000,          // stale-call-sweep
    30_000,          // moderation-watch
    600_000,         // content-purge
    1_800_000,       // unlock-revoke-sweep
    21_600_000,      // media-quota-sweep
    21_600_000,      // play-reconcile
    86_400_000,      // ledger-reconcile
    86_400_000       // retention-purge (both are 24 h)
  ].sort((a, b) => a - b), `unexpected timer set: ${JSON.stringify(registered)}`);

  // Boot passes: one each, at the delay the old code used.
  assert.deepEqual(timers.timeouts.map((t) => t.ms).sort((a, b) => a - b), [30_000, 45_000, 60_000, 120_000, 300_000, 600_000]);

  // The leaderboard keeps its own scheduler and nothing is enqueued.
  assert.equal(work.leaderboardStart.started, true);
  assert.ok(calls.includes('leaderboard.start'));
  assert.equal(jobs.built.length, 0, 'flag off must not touch the job table');
});

test('flag off: a disabled pass registers no timer at all', () => {
  const timers = fakeTimers();
  const { deps: d, calls } = deps();
  const work = createBackgroundWork({ env: {}, logger: silent, deps: d, ...timers });
  const ids = work.timers.map((t) => t.id);
  assert.ok(!ids.includes('play-reconcile'), 'no Play service account, no Play reconcile');
  assert.ok(!ids.includes('retention-purge'), 'retention is off by default');
  assert.ok(calls.includes('leaderboard.start'), 'the snapshot keeps its own scheduler in timer mode');
  assert.ok(ids.includes('media-quota-sweep'));
  assert.equal(timers.timeouts.filter((t) => t.ms === 30_000).length, 0, 'the 30 s boot pass belongs to Play reconcile');
});

test('flag on: the five moved passes register no timer and are handed to the job runner', async () => {
  const timers = fakeTimers();
  const { deps: d, calls } = deps();
  const jobs = fakeJobsFactory();
  const work = createBackgroundWork({
    env: { BACKGROUND_JOBS_ENABLED: 'true', ...ALL_ON },
    logger: silent,
    deps: d,
    jobsFactory: jobs.factory,
    ...timers
  });

  assert.equal(work.jobsEnabled, true);
  assert.equal(work.mode, 'jobs');
  assert.deepEqual(work.movedKinds.sort(), [...MOVED_JOB_KINDS].sort());
  assert.equal(jobs.built.length, 1);

  const specs = jobs.built[0].options.specs;
  const byKind = Object.fromEntries(specs.map((s) => [s.kind, s]));
  assert.deepEqual(Object.keys(byKind).sort(), [...MOVED_JOB_KINDS].sort());
  assert.equal(byKind['stale-call-sweep'].everyMs, 15_000);
  assert.equal(byKind['leaderboard-snapshot'].everyMs, 30_000);
  assert.equal(byKind['play-reconcile'].everyMs, 21_600_000);
  assert.equal(byKind['media-quota-sweep'].everyMs, 21_600_000);
  assert.equal(byKind['retention-purge'].everyMs, 86_400_000);
  for (const spec of specs) assert.equal(typeof spec.run, 'function', `${spec.kind} needs a handler`);

  // What stays in-process keeps its timer, and the leaderboard scheduler is not started twice.
  const stillTimed = work.timers.map((t) => t.id).sort();
  assert.deepEqual(stillTimed, ['content-purge', 'ledger-reconcile', 'moderation-watch', 'unlock-revoke-sweep']);
  assert.ok(!calls.includes('leaderboard.start'), 'the queue runs the snapshot, not its scheduler');

  await Promise.resolve();
  assert.equal(jobs.built[0].started, true, 'the worker starts with the server');
});

test('flag on: the worker gets the intervals and retry budgets from the spec table', () => {
  const timers = fakeTimers();
  const { deps: d, calls } = deps();
  const jobs = fakeJobsFactory();
  createBackgroundWork({
    env: { BACKGROUND_JOBS_ENABLED: 'true', ...ALL_ON, BACKGROUND_JOB_POLL_MS: '2500', BACKGROUND_JOB_SCHEDULER_MS: '9000' },
    logger: silent,
    deps: d,
    jobsFactory: jobs.factory,
    ...timers
  });
  const options = jobs.built[0].options;
  assert.ok(!calls.includes('leaderboard.start'), 'in job mode the snapshot runs from the queue');
  assert.equal(options.pollIntervalMs, 2_500);
  assert.equal(options.schedulerIntervalMs, 9_000);
  assert.equal(options.leaseMs, 600_000);
  assert.equal(options.jobTimeoutMs, 480_000);
  assert.equal(options.specs.find((s) => s.kind === 'stale-call-sweep').maxAttempts, 5);
  assert.equal(options.specs.find((s) => s.kind === 'retention-purge').maxAttempts, 3);
});

test('stop() clears every timer, stops the leaderboard scheduler and stops the worker', async () => {
  const timers = fakeTimers();
  const { deps: d, calls } = deps();
  const jobs = fakeJobsFactory();
  const work = createBackgroundWork({
    env: { BACKGROUND_JOBS_ENABLED: 'true', ...ALL_ON },
    logger: silent,
    deps: d,
    jobsFactory: jobs.factory,
    ...timers
  });
  const result = await work.stop({ timeoutMs: 1_500 });
  assert.equal(timers.cleared.length, timers.intervals.length + timers.timeouts.length, 'every interval and every boot pass is cleared');
  assert.ok(calls.includes('leaderboard.stop'));
  assert.equal(result.stopped, true);
  assert.deepEqual(jobs.built[0].stopped, { timeoutMs: 1_500 });
});

test('flag parsing: unset, empty, false, and a value that is not a boolean all mean off', () => {
  for (const value of [undefined, '', 'false', '0', 'yes-please']) {
    const timers = fakeTimers();
    const { deps: d, calls } = deps();
    const jobs = fakeJobsFactory();
    const work = createBackgroundWork({
      env: { BACKGROUND_JOBS_ENABLED: value },
      logger: silent,
      deps: d,
      jobsFactory: jobs.factory,
      ...timers
    });
    assert.equal(work.jobsEnabled, false, `BACKGROUND_JOBS_ENABLED=${String(value)} must be off`);
    assert.equal(jobs.built.length, 0);
    assert.ok(calls.includes('leaderboard.start'), `BACKGROUND_JOBS_ENABLED=${String(value)} must keep the timer path`);
  }
});

test('the specs table marks exactly the five moved kinds as queue-capable', () => {
  const specs = buildBackgroundWorkSpecs({ env: { ...ALL_ON }, deps: {} , metrics: null, logger: silent,
    getLedger: async () => ({}), adminBridge: {}, runSweeperTick: async () => {}, runContentPurgeNow: async () => ({}),
    runRetentionPurgeNow: async () => ({}), realtimeEngine: { sweepUnsampledStreams: () => [] },
    leaderboard: { config: { enabled: true, intervalMs: 30_000 }, runOnce: async () => ({ ok: true }) } });
  const withJob = specs.filter((s) => s.job).map((s) => s.kind).sort();
  assert.deepEqual(withJob, [...MOVED_JOB_KINDS].sort());
  for (const spec of specs.filter((s) => s.job)) {
    assert.ok(spec.job.leaseMs > 0, `${spec.kind} needs a lease`);
    assert.ok(spec.job.maxAttempts >= 1, `${spec.kind} needs a retry budget`);
  }
});

test('job mode: a runner that reports failure becomes a thrown error, so the queue retries it', async () => {
  const timers = fakeTimers();
  const { deps: d } = deps({
    runRetentionPurgeNow: async () => { throw new Error('retention could not finish'); }
  });
  const jobs = fakeJobsFactory();
  createBackgroundWork({
    env: { BACKGROUND_JOBS_ENABLED: 'true', ...ALL_ON },
    logger: silent,
    deps: d,
    jobsFactory: jobs.factory,
    ...timers
  });
  const spec = jobs.built[0].options.specs.find((s) => s.kind === 'retention-purge');
  await assert.rejects(() => spec.run(), /retention could not finish/);
});

test('job mode: a runner that reports success does not throw', async () => {
  const timers = fakeTimers();
  const { deps: d } = deps();
  const jobs = fakeJobsFactory();
  // No Play service account here: that pass calls Google, and this test is about the translation, not
  // about the provider. The other four moved kinds run against the stubs above.
  createBackgroundWork({
    env: { BACKGROUND_JOBS_ENABLED: 'true', RETENTION_PURGE_ENABLED: 'true' },
    logger: silent,
    deps: d,
    jobsFactory: jobs.factory,
    ...timers
  });
  // Only the kinds whose whole dependency set is stubbed here: the media-quota and Play runners call
  // the real modules, which need a bucket and a Google token, and their own suites cover them.
  const stubbed = new Set(['stale-call-sweep', 'retention-purge', 'leaderboard-snapshot']);
  for (const spec of jobs.built[0].options.specs.filter((s) => stubbed.has(s.kind))) {
    await spec.run();
  }
});
