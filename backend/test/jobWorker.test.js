// The loop's behaviour, against a fake queue: what it does with a success, a failure, an unknown kind,
// a handler that never returns, and a shutdown in the middle of a job.
//
// The database half of the contract (claim under concurrency, the visibility timeout, the dead letter)
// is in jobQueuePostgres.test.js, because a fake cannot block the way SKIP LOCKED does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createJobWorker } from '../src/jobWorker.js';
import { backoffMsFor } from '../src/jobQueue.js';

function fakeQueue(initial = []) {
  const rows = initial.map((row) => ({ max_attempts: 3, attempts: 1, payload: {}, ...row }));
  const state = { claims: 0, claimed: [], completed: [], failed: [], released: [] };
  const queue = {
    claim: async ({ limit = 1 } = {}) => {
      state.claims += 1;
      const batch = rows.splice(0, limit);
      state.claimed.push(...batch);
      return batch;
    },
    complete: async ({ id, workerId }) => {
      state.completed.push({ id, workerId });
      return { id, status: 'succeeded' };
    },
    fail: async (args) => {
      state.failed.push(args);
      const row = initial.find((r) => r.id === args.id) || { attempts: 1, max_attempts: 3 };
      const status = args.permanent || row.attempts >= row.max_attempts ? 'dead' : 'pending';
      return { id: args.id, status, attempts: row.attempts, max_attempts: row.max_attempts, last_error: args.error };
    },
    release: async (args) => {
      state.released.push(args);
      return { id: args.id, status: 'pending' };
    }
  };
  return { queue, state };
}

const silent = { info() {}, warn() {}, error() {} };

test('a handler that resolves is completed and the row is marked succeeded', async () => {
  const { queue, state } = fakeQueue([{ id: 1, kind: 'sweep' }]);
  const ran = [];
  const worker = createJobWorker({ queue, handlers: { sweep: async (payload, job) => ran.push(job.id) }, logger: silent, workerId: 'w1' });
  const results = await worker.runOnce();
  assert.deepEqual(ran, [1]);
  assert.equal(results[0].ok, true);
  assert.deepEqual(state.completed, [{ id: 1, workerId: 'w1' }]);
  assert.equal(state.failed.length, 0);
});

test('a handler that throws is failed with the backoff for its attempt, not completed', async () => {
  const { queue, state } = fakeQueue([{ id: 2, kind: 'purge', attempts: 2, max_attempts: 3 }]);
  const worker = createJobWorker({
    queue,
    handlers: { purge: async () => { throw new Error('bucket said 503'); } },
    logger: silent,
    workerId: 'w1',
    backoffMsFor: (attempts) => backoffMsFor(attempts, { baseMs: 1_000, factor: 2, maxMs: 60_000 })
  });
  const [result] = await worker.runOnce();
  assert.equal(result.ok, false);
  assert.equal(result.status, 'pending');
  assert.equal(state.completed.length, 0);
  assert.equal(state.failed.length, 1);
  assert.equal(state.failed[0].error, 'bucket said 503');
  assert.equal(state.failed[0].backoffMs, 2_000, 'attempt 2 waits 2 s at a 1 s base');
});

test('the last allowed attempt dead-letters the job instead of retrying it forever', async () => {
  const { queue, state } = fakeQueue([{ id: 3, kind: 'purge', attempts: 3, max_attempts: 3 }]);
  const worker = createJobWorker({ queue, handlers: { purge: async () => { throw new Error('still broken'); } }, logger: silent, workerId: 'w1' });
  const [result] = await worker.runOnce();
  assert.equal(result.status, 'dead');
  assert.equal(state.failed.length, 1);
});

test('an unknown kind is dead-lettered at once, with the reason recorded', async () => {
  const { queue, state } = fakeQueue([{ id: 4, kind: 'nobody-registered-this' }]);
  const worker = createJobWorker({ queue, handlers: {}, logger: silent, workerId: 'w1' });
  const [result] = await worker.runOnce();
  assert.equal(result.reason, 'no_handler');
  assert.equal(state.failed[0].permanent, true);
  assert.match(state.failed[0].error, /NO_HANDLER/);
  assert.equal(state.completed.length, 0);
});

test('a handler that never returns is failed by the job timeout rather than blocking the loop', async () => {
  const { queue, state } = fakeQueue([{ id: 5, kind: 'hang' }]);
  const worker = createJobWorker({
    queue,
    handlers: { hang: () => new Promise(() => {}) },
    logger: silent,
    workerId: 'w1',
    jobTimeoutMs: 50
  });
  // The job timeout is unref'd, so the test keeps the loop alive itself while the handler hangs.
  const keepAlive = setTimeout(() => {}, 500);
  try {
    const [result] = await worker.runOnce();
    assert.equal(result.ok, false);
    assert.match(state.failed[0].error, /JOB_TIMEOUT/);
  } finally {
    clearTimeout(keepAlive);
  }
});

test('stop() waits for the job in hand, which finishes rather than being released', async () => {
  const { queue, state } = fakeQueue([{ id: 6, kind: 'slow' }]);
  let finished = false;
  const worker = createJobWorker({
    queue,
    handlers: { slow: async () => { await new Promise((r) => setTimeout(r, 80)); finished = true; } },
    logger: silent,
    workerId: 'w1'
  });
  const pass = worker.runOnce();
  const stopped = await worker.stop({ timeoutMs: 2_000 });
  await pass;
  assert.equal(finished, true);
  assert.deepEqual(state.completed, [{ id: 6, workerId: 'w1' }]);
  assert.deepEqual(state.released, []);
  assert.equal(stopped.drained, true);
});

test('stop() releases a job that is still running when the wait runs out, and does not complete it', async () => {
  const { queue, state } = fakeQueue([{ id: 7, kind: 'stuck' }]);
  const worker = createJobWorker({
    queue,
    handlers: { stuck: () => new Promise(() => {}) },
    logger: silent,
    workerId: 'w1'
  });
  const keepAlive = setTimeout(() => {}, 500);
  try {
    worker.runOnce();
    const stopped = await worker.stop({ timeoutMs: 50 });
  assert.equal(stopped.drained, false);
  assert.deepEqual(stopped.released, [7]);
  assert.deepEqual(state.released, [{ id: 7, workerId: 'w1' }]);
    assert.equal(state.completed.length, 0, 'a released job must not also be marked done');
  } finally {
    clearTimeout(keepAlive);
  }
});

test('after stop(), the worker claims nothing new', async () => {
  const { queue, state } = fakeQueue([{ id: 8, kind: 'sweep' }]);
  const worker = createJobWorker({ queue, handlers: { sweep: async () => {} }, logger: silent, workerId: 'w1' });
  await worker.stop({ timeoutMs: 100 });
  const claimsBefore = state.claims;
  const results = await worker.pump();
  assert.deepEqual(results, []);
  assert.equal(state.claims, claimsBefore, 'a stopped worker does not poll');
});

test('the backoff doubles and is capped', () => {
  const schedule = [1, 2, 3, 4, 5, 6, 7].map((n) => backoffMsFor(n, { baseMs: 30_000, factor: 2, maxMs: 300_000 }));
  assert.deepEqual(schedule, [30_000, 60_000, 120_000, 240_000, 300_000, 300_000, 300_000]);
});
