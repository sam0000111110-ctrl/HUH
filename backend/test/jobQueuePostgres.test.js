// The queue's delivery contract, against a real PostgreSQL.
//
// Four things are claimed here and a fake pool cannot prove any of them:
//
//   1. **A claim is exclusive.** Eight workers claiming at once take twenty different rows, because
//      the claim is one UPDATE over SELECT ... FOR UPDATE SKIP LOCKED and the database, not the
//      process, decides who gets which row.
//   2. **A crashed worker's job comes back.** A lease that expires makes the row claimable again with
//      its attempt count raised, which is what stops a restart from losing work.
//   3. **Retries are bounded and end in a dead letter** with the error that killed them, instead of
//      retrying a broken pass forever.
//   4. **The recurring enqueue cannot double up**: one live row per kind, and no second row while the
//      last success is younger than the interval.
//
// Skipped, loudly, when no database is configured: this file says so in the reason, so the
// postgres-money job (which greps for that phrase) fails if it ever skips there.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { runMigrations } from '../src/migrator.js';
import { createJobQueue, backoffMsFor } from '../src/jobQueue.js';
import { createBackgroundJobs } from '../src/backgroundJobs.js';
import { pgTestUrl } from './helpers/pgTestConfig.js';
import { closePoolAndDropDatabase } from './helpers/pgTeardown.js';

const URL_DB = pgTestUrl();
const skip = URL_DB
  ? false
  : 'no Postgres configured: set AUDIT_PG_URL (or DATABASE_URL). Without one these cases skip, so this file reads green while its Postgres half never ran.';

let dbCounter = 0;
async function freshDatabase(admin) {
  dbCounter += 1;
  const name = `huh_jobs_${process.pid}_${Date.now().toString(36)}_${dbCounter}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(URL_DB);
  url.pathname = `/${name}`;
  const pool = new pg.Pool({ connectionString: url.toString(), max: 12 });
  await runMigrations(pool);
  return { name, pool, queue: createJobQueue({ query: (sql, params) => pool.query(sql, params) }) };
}

async function withDatabase(fn) {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const made = await freshDatabase(admin);
  try {
    await fn(made);
  } finally {
    await closePoolAndDropDatabase({ admin, pool: made.pool, name: made.name });
    await admin.end();
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('migration 061 creates the table the queue needs', { skip, timeout: 60_000 }, async () => {
  await withDatabase(async ({ pool }) => {
    const cols = await pool.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'background_jobs' ORDER BY column_name`
    );
    const names = cols.rows.map((r) => r.column_name);
    for (const required of ['id', 'kind', 'payload', 'status', 'run_at', 'attempts', 'max_attempts', 'locked_until', 'locked_by', 'last_error', 'dedupe_key', 'finished_at']) {
      assert.ok(names.includes(required), `background_jobs is missing ${required}`);
    }
    const idx = await pool.query(`SELECT indexname FROM pg_indexes WHERE tablename = 'background_jobs'`);
    const indexes = idx.rows.map((r) => r.indexname);
    assert.ok(indexes.includes('idx_background_jobs_live_dedupe'), 'the dedupe index is what stops a double enqueue');
    assert.ok(indexes.includes('idx_background_jobs_due'));
  });
});

test('eight workers claiming at once take twenty different jobs, once each', { skip, timeout: 60_000 }, async () => {
  await withDatabase(async ({ queue, pool }) => {
    for (let i = 0; i < 20; i += 1) await queue.enqueue({ kind: 'probe', payload: { i } });
    const batches = await Promise.all(
      Array.from({ length: 8 }, (_, w) => queue.claim({ workerId: `w${w}`, limit: 5, leaseMs: 60_000 }))
    );
    const ids = batches.flat().map((row) => row.id);
    assert.equal(ids.length, 20, 'every job was claimed');
    assert.equal(new Set(ids).size, 20, 'no job was claimed twice');
    const rows = await pool.query(`SELECT attempts, status, locked_by FROM background_jobs`);
    assert.equal(rows.rows.filter((r) => r.status === 'running').length, 20);
    assert.ok(rows.rows.every((r) => r.attempts === 1), 'the claim is the first attempt');
    assert.ok(rows.rows.every((r) => r.locked_by), 'every running row names its worker');
  });
});

test('a lease that expires returns the job to the next claim, with the attempt counted', { skip, timeout: 60_000 }, async () => {
  await withDatabase(async ({ queue }) => {
    await queue.enqueue({ kind: 'probe' });
    // The queue's floor is a one-second lease, so the test waits it out rather than shortening it.
    const [first] = await queue.claim({ workerId: 'crashed', limit: 1, leaseMs: 1_000 });
    assert.ok(first, 'the job was claimed');

    // While the lease is live nobody else may take it.
    const whileHeld = await queue.claim({ workerId: 'other', limit: 1, leaseMs: 60_000 });
    assert.equal(whileHeld.length, 0, 'a live lease is not stolen');

    // The worker "dies" here: nothing completes, nothing fails. The lease runs out.
    await sleep(1_200);
    const [reclaimed] = await queue.claim({ workerId: 'next', limit: 1, leaseMs: 60_000 });
    assert.ok(reclaimed, 'an expired lease is claimable');
    assert.equal(reclaimed.id, first.id, 'it is the same job');
    assert.equal(reclaimed.attempts, 2, 'the second claim is the second attempt');
  });
});

test('a failure backs off, then dead-letters with the error recorded', { skip, timeout: 60_000 }, async () => {
  await withDatabase(async ({ queue, pool }) => {
    await queue.enqueue({ kind: 'probe', maxAttempts: 2 });
    const [first] = await queue.claim({ workerId: 'w1', limit: 1, leaseMs: 60_000 });
    const afterFirst = await queue.fail({ id: first.id, workerId: 'w1', error: 'first failure', backoffMs: 0 });
    assert.equal(afterFirst.status, 'pending', 'a retry is pending again, not running');
    assert.equal(afterFirst.attempts, 1);

    // Due immediately, so the next claim takes it.
    const [second] = await queue.claim({ workerId: 'w1', limit: 1, leaseMs: 60_000 });
    assert.equal(second.id, first.id);
    assert.equal(second.attempts, 2);

    const afterSecond = await queue.fail({ id: second.id, workerId: 'w1', error: 'second failure', backoffMs: 0 });
    assert.equal(afterSecond.status, 'dead', 'the budget is spent, so it stops retrying');

    const more = await queue.claim({ workerId: 'w1', limit: 5, leaseMs: 60_000 });
    assert.equal(more.length, 0, 'a dead job is never claimed again');

    const dead = await queue.recentDead();
    assert.equal(dead.length, 1);
    assert.equal(dead[0].last_error, 'second failure');
    assert.equal(dead[0].attempts, 2);

    const counts = await queue.counts();
    assert.equal(counts.dead, 1);
    assert.equal(counts.pending, 0);
    assert.equal(counts.running, 0);
  });
});

test('a backoff moves run_at forward instead of leaving the job claimable at once', { skip, timeout: 60_000 }, async () => {
  await withDatabase(async ({ queue, pool }) => {
    await queue.enqueue({ kind: 'probe' });
    const [job] = await queue.claim({ workerId: 'w1', limit: 1, leaseMs: 60_000 });
    await queue.fail({ id: job.id, workerId: 'w1', error: 'later', backoffMs: 60_000 });
    const row = await pool.query(`SELECT run_at > now() + interval '30 seconds' AS later FROM background_jobs WHERE id = $1`, [job.id]);
    assert.equal(row.rows[0].later, true);
    const claimNow = await queue.claim({ workerId: 'w2', limit: 1, leaseMs: 60_000 });
    assert.equal(claimNow.length, 0, 'a job inside its backoff is not due');
  });
});

test('release gives the job back without spending an attempt', { skip, timeout: 60_000 }, async () => {
  await withDatabase(async ({ queue }) => {
    await queue.enqueue({ kind: 'probe' });
    const [job] = await queue.claim({ workerId: 'stopping', limit: 1, leaseMs: 60_000 });
    assert.equal(job.attempts, 1);
    const released = await queue.release({ id: job.id, workerId: 'stopping' });
    assert.equal(released.status, 'pending');
    assert.equal(released.attempts, 0, 'an interrupted run is not a failure');
    const [again] = await queue.claim({ workerId: 'next', limit: 1, leaseMs: 60_000 });
    assert.equal(again.id, job.id, 'released work is claimable immediately, not after the lease');
  });
});

test('a stale worker cannot complete or fail a job another worker now holds', { skip, timeout: 60_000 }, async () => {
  await withDatabase(async ({ queue }) => {
    await queue.enqueue({ kind: 'probe' });
    const [job] = await queue.claim({ workerId: 'slow', limit: 1, leaseMs: 1_000 });
    await sleep(1_200);
    await queue.claim({ workerId: 'fast', limit: 1, leaseMs: 60_000 });
    const stolen = await queue.complete({ id: job.id, workerId: 'slow' });
    assert.equal(stolen, null, 'the worker that lost its lease cannot mark the row done');
    const stolenFail = await queue.fail({ id: job.id, workerId: 'slow', error: 'late', backoffMs: 0 });
    assert.equal(stolenFail, null, 'nor can it fail it');
  });
});

test('one live row per dedupe key, and the next one is allowed after it finishes', { skip, timeout: 60_000 }, async () => {
  await withDatabase(async ({ queue }) => {
    const first = await queue.enqueue({ kind: 'sweep', dedupeKey: 'sweep' });
    assert.ok(first);
    const second = await queue.enqueue({ kind: 'sweep', dedupeKey: 'sweep' });
    assert.equal(second, null, 'a live job with the same key is not queued twice');
    const [claimed] = await queue.claim({ workerId: 'w1', limit: 1, leaseMs: 60_000 });
    await queue.complete({ id: claimed.id, workerId: 'w1' });
    const third = await queue.enqueue({ kind: 'sweep', dedupeKey: 'sweep' });
    assert.ok(third, 'once the first is done the key is free again');
  });
});

test('the recurring enqueue fires once per interval, not once per tick', { skip, timeout: 60_000 }, async () => {
  await withDatabase(async ({ queue }) => {
    const one = await queue.enqueueIfDue({ kind: 'recurring', intervalMs: 60_000 });
    assert.ok(one, 'nothing has run yet, so the first tick enqueues');
    const two = await queue.enqueueIfDue({ kind: 'recurring', intervalMs: 60_000 });
    assert.equal(two, null, 'a pending row is enough: no second enqueue');

    const [job] = await queue.claim({ workerId: 'w1', limit: 1, leaseMs: 60_000 });
    const three = await queue.enqueueIfDue({ kind: 'recurring', intervalMs: 60_000 });
    assert.equal(three, null, 'a running row is enough too');
    await queue.complete({ id: job.id, workerId: 'w1' });

    const four = await queue.enqueueIfDue({ kind: 'recurring', intervalMs: 60_000 });
    assert.equal(four, null, 'the last success is younger than the interval');

    const five = await queue.enqueueIfDue({ kind: 'recurring', intervalMs: 0 });
    assert.ok(five, 'past the interval it is due again');
  });
});

test('pruning deletes old finished rows and keeps the dead letter for longer', { skip, timeout: 60_000 }, async () => {
  await withDatabase(async ({ queue, pool }) => {
    const done = await queue.enqueue({ kind: 'done' });
    const dead = await queue.enqueue({ kind: 'dead', maxAttempts: 1 });
    const [doneRow] = await queue.claim({ workerId: 'w1', limit: 1, leaseMs: 60_000 });
    await queue.complete({ id: doneRow.id, workerId: 'w1' });
    const [deadRow] = await queue.claim({ workerId: 'w1', limit: 1, leaseMs: 60_000 });
    await queue.fail({ id: deadRow.id, workerId: 'w1', error: 'boom', backoffMs: 0 });
    assert.equal(dead.id, deadRow.id);

    await pool.query(`UPDATE background_jobs SET finished_at = now() - interval '10 days' WHERE id = ANY($1::bigint[])`, [[done.id, dead.id]]);
    const pruned = await queue.prune({ succeededOlderThanMs: 7 * 24 * 60 * 60 * 1000, deadOlderThanMs: 30 * 24 * 60 * 60 * 1000 });
    assert.equal(pruned.succeeded, 1);
    assert.equal(pruned.dead, 0, 'ten days is inside the dead-letter window');
    const left = await pool.query(`SELECT status FROM background_jobs`);
    assert.deepEqual(left.rows.map((r) => r.status), ['dead']);
  });
});

test('the scheduler and the worker together run a recurring pass once and record it', { skip, timeout: 60_000 }, async () => {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const made = await freshDatabase(admin);
  let runs = 0;
  const jobs = createBackgroundJobs({
    getPool: async () => made.pool,
    logger: { info() {}, warn() {}, error() {} },
    schedulerIntervalMs: 100,
    pollIntervalMs: 50,
    specs: [{ kind: 'probe-tick', everyMs: 200, run: async () => { runs += 1; } }],
    workerId: 'test-worker'
  });
  try {
    const started = await jobs.start();
    assert.equal(started.started, true);
    await sleep(700);
    await jobs.stop({ timeoutMs: 1_000 });
    assert.ok(runs >= 1, `the pass ran (${runs} time(s))`);
    const rows = await made.pool.query(`SELECT status, count(*)::int AS n FROM background_jobs GROUP BY status`);
    const byStatus = Object.fromEntries(rows.rows.map((r) => [r.status, r.n]));
    assert.equal(byStatus.dead || 0, 0, 'nothing died');
    assert.equal(byStatus.running || 0, 0, 'nothing was left running after stop');
    assert.ok((byStatus.succeeded || 0) >= 1, 'the pass is recorded as succeeded');
  } finally {
    await closePoolAndDropDatabase({ admin, pool: made.pool, name: made.name });
    await admin.end();
  }
});

test('the backoff schedule is the one the queue documents', () => {
  assert.equal(backoffMsFor(1), 30_000);
  assert.equal(backoffMsFor(2), 60_000);
  assert.equal(backoffMsFor(99), 30 * 60_000);
});
