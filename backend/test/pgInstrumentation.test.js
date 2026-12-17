// The pool's numbers were documented and unmeasured. These are the measurements, and the flag: with
// PG_INSTRUMENTATION_ENABLED off, instrumentPool returns the pool it was given, untouched, so the
// off path is the old object rather than a wrapper that happens to behave the same.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLogger, createMetrics } from '../src/observability.js';
import { runWithRequestId } from '../src/requestContext.js';
import {
  instrumentPool,
  resolvePgInstrumentationConfig,
  sqlHead,
  sqlOperation
} from '../src/pgInstrumentation.js';

function fakePool() {
  const calls = [];
  const pool = {
    totalCount: 4,
    idleCount: 3,
    waitingCount: 1,
    query(...args) {
      calls.push(args[0]);
      return Promise.resolve({ rows: [{ ok: true }], rowCount: 1 });
    },
    connect() {
      const client = {
        query(...args) {
          calls.push(args[0]);
          return Promise.resolve({ rows: [], rowCount: 0 });
        },
        release() {}
      };
      return Promise.resolve(client);
    }
  };
  return { pool, calls };
}

function sink() {
  const lines = [];
  return { lines, log: (l) => lines.push(JSON.parse(l)), warn: (l) => lines.push(JSON.parse(l)), error: (l) => lines.push(JSON.parse(l)) };
}

const quietLogger = () => createLogger({ env: { LOG_LEVEL: 'silent' }, sink: sink() });

test('sqlOperation names the verb, and falls back to other rather than guessing', () => {
  assert.equal(sqlOperation('SELECT 1'), 'select');
  assert.equal(sqlOperation('  \n  -- a comment\n  insert into x values (1)'), 'insert');
  assert.equal(sqlOperation({ text: 'UPDATE wallet SET a = 1' }), 'update');
  assert.equal(sqlOperation('with t as (select 1) select * from t'), 'with');
  assert.equal(sqlOperation('(select 1) union (select 2)'), 'select');
  assert.equal(sqlOperation('SET statement_timeout = 5000'), 'set');
  assert.equal(sqlOperation(''), 'other');
  assert.equal(sqlOperation(undefined), 'other');
});

test('sqlHead is one line and bounded, so a slow query log is not a data dump', () => {
  assert.equal(sqlHead('select\n  a,\n\tb from t'), 'select a, b from t');
  assert.equal(sqlHead('x'.repeat(500)).length, 180);
  assert.equal(sqlHead('y'.repeat(500), 20).length, 20);
});

test('the flag is off unless it is set, and the slow threshold has a default', () => {
  assert.deepEqual(resolvePgInstrumentationConfig({}), { enabled: false, slowQueryMs: 1000 });
  assert.equal(resolvePgInstrumentationConfig({ PG_INSTRUMENTATION_ENABLED: 'true' }).enabled, true);
  assert.equal(resolvePgInstrumentationConfig({ PG_INSTRUMENTATION_ENABLED: 'yes' }).enabled, false);
  assert.equal(resolvePgInstrumentationConfig({ PG_SLOW_QUERY_MS: '250' }).slowQueryMs, 250);
  assert.equal(resolvePgInstrumentationConfig({ PG_SLOW_QUERY_MS: 'soon' }).slowQueryMs, 1000);
  assert.equal(resolvePgInstrumentationConfig({ PG_SLOW_QUERY_MS: '-5' }).slowQueryMs, 1000);
});

test('flag off: the pool comes back as the same object, with the same query function', () => {
  const { pool } = fakePool();
  const before = pool.query;
  const metrics = createMetrics();
  const returned = instrumentPool(pool, { metrics, logger: quietLogger(), env: {} });
  assert.equal(returned, pool);
  assert.equal(pool.query, before, 'not wrapped');
  assert.equal(metrics.render().includes('pg_'), false, 'and nothing is measured');
});

test('flag off: instrumentPool with no metrics or logger still returns the pool rather than throwing', () => {
  const { pool } = fakePool();
  assert.equal(instrumentPool(pool, { env: { PG_INSTRUMENTATION_ENABLED: 'true' } }), pool);
});

test('flag on: a statement is timed, labelled by verb, and the pool level is gauged', async () => {
  const { pool } = fakePool();
  const metrics = createMetrics();
  instrumentPool(pool, { metrics, logger: quietLogger(), env: { PG_INSTRUMENTATION_ENABLED: 'true', PG_SLOW_QUERY_MS: '10000' } });
  const result = await pool.query('select * from wallet where uid = $1', ['u1']);
  assert.deepEqual(result.rows, [{ ok: true }], 'the caller gets what the pool returned');

  const rendered = metrics.render();
  assert.match(rendered, /pg_query_duration_ms_count\{op="select"\} 1/);
  assert.match(rendered, /# TYPE pg_pool_connections gauge/);
  assert.match(rendered, /pg_pool_connections\{state="total"\} 4/);
  assert.match(rendered, /pg_pool_connections\{state="idle"\} 3/);
  assert.match(rendered, /pg_pool_connections\{state="waiting"\} 1/);
  assert.ok(!rendered.includes('pg_slow_query_total'), 'below the threshold is not slow');
});

test('flag on: a statement over the threshold is counted and logged with the request id', async () => {
  const { pool } = fakePool();
  // A statement that takes longer than 1 ms, set up before the pool is wrapped so the wrapper is what
  // measures it: the measurement is the point, not the query.
  const answer = pool.query;
  pool.query = (text, params) => new Promise((r) => setTimeout(() => r(answer(text, params)), 10));
  const metrics = createMetrics();
  const s = sink();
  const logger = createLogger({ env: { LOG_LEVEL: 'debug' }, sink: s });
  instrumentPool(pool, { metrics, logger, env: { PG_INSTRUMENTATION_ENABLED: 'true', PG_SLOW_QUERY_MS: '1' } });

  await runWithRequestId('req-slow-1', async () => {
    await pool.query('select pg_sleep(0.01)');
  });

  const rendered = metrics.render();
  assert.match(rendered, /pg_slow_query_total\{op="select"\} 1/);
  const slow = s.lines.find((l) => l.msg === 'pg_slow_query');
  assert.ok(slow, 'a slow statement is logged');
  assert.equal(slow.requestId, 'req-slow-1', 'and it names the request that caused it');
  assert.equal(slow.op, 'select');
  assert.match(slow.sql, /^select pg_sleep/);
});

test('flag on: a failed statement keeps its error, its sqlstate and its request id', async () => {
  const { pool } = fakePool();
  const metrics = createMetrics();
  const s = sink();
  const logger = createLogger({ env: { LOG_LEVEL: 'debug' }, sink: s });
  const boom = Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
  pool.query = () => Promise.reject(boom);
  instrumentPool(pool, { metrics, logger, env: { PG_INSTRUMENTATION_ENABLED: 'true' } });

  await runWithRequestId('req-timeout-1', async () => {
    await assert.rejects(() => pool.query('select 1'), (e) => e === boom, 'the caller sees the same error object');
  });

  assert.match(metrics.render(), /pg_query_errors_total\{op="select",sqlstate="57014"\} 1/);
  const failed = s.lines.find((l) => l.msg === 'pg_query_failed');
  assert.equal(failed.sqlstate, '57014');
  assert.equal(failed.requestId, 'req-timeout-1');
  assert.ok(!metrics.render().includes('pg_pool_acquire_timeout_total'), 'a statement timeout is not an acquire timeout');
});

test('flag on: giving up waiting for a connection is counted as an acquire timeout, separately', async () => {
  const { pool } = fakePool();
  const metrics = createMetrics();
  const s = sink();
  const logger = createLogger({ env: { LOG_LEVEL: 'debug' }, sink: s });
  pool.connect = () => Promise.reject(new Error('timeout exceeded when trying to connect'));
  instrumentPool(pool, { metrics, logger, env: { PG_INSTRUMENTATION_ENABLED: 'true' } });

  await assert.rejects(() => pool.connect());
  const rendered = metrics.render();
  assert.match(rendered, /pg_pool_acquire_timeout_total 1/);
  assert.match(rendered, /pg_pool_acquire_duration_ms_count 1/);
  assert.equal(s.lines.find((l) => l.msg === 'pg_pool_acquire_failed').waitedMs >= 0, true);
});

test('flag on: a checked-out client is measured too, and the callback form is left alone', async () => {
  const { pool, calls } = fakePool();
  const metrics = createMetrics();
  instrumentPool(pool, { metrics, logger: quietLogger(), env: { PG_INSTRUMENTATION_ENABLED: 'true', PG_SLOW_QUERY_MS: '10000' } });

  const client = await pool.connect();
  await client.query('insert into wallet_ledger (id) values ($1)', ['x']);
  assert.match(metrics.render(), /pg_query_duration_ms_count\{op="insert"\} 1/);
  assert.match(metrics.render(), /pg_pool_acquire_duration_ms_count 1/);

  // The callback form returns undefined and is passed through, not half-instrumented.
  let called = 0;
  pool.query = (...args) => { called += 1; const cb = args[args.length - 1]; cb(null, { rows: [] }); };
  const wrapped = instrumentPool(pool, { metrics, logger: quietLogger(), env: { PG_INSTRUMENTATION_ENABLED: 'true' } });
  const returned = wrapped.query('select 1', () => {});
  assert.equal(returned, undefined);
  assert.equal(called, 1);
  assert.equal(calls.length >= 1, true);
});
