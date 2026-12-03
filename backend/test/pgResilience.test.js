import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPoolConfig, isRetryablePgError, withPgRetry } from '../src/pgResilience.js';

test('the pool has limits even with an empty environment', () => {
  const cfg = buildPoolConfig({});
  assert.equal(cfg.max, 20);
  assert.equal(cfg.idleTimeoutMillis, 10000);
  assert.equal(cfg.connectionTimeoutMillis, 5000);
  assert.equal(cfg.application_name, 'huh-backend');
  assert.match(cfg.options, /statement_timeout=5000/);
  assert.match(cfg.options, /lock_timeout=2000/);
  assert.match(cfg.options, /idle_in_transaction_session_timeout=10000/);
});

test('pool limits are overridable', () => {
  const cfg = buildPoolConfig({
    PG_POOL_MAX: '5',
    PG_STATEMENT_TIMEOUT_MS: '1500',
    PG_LOCK_TIMEOUT_MS: '0',
    PG_APP_NAME: 'huh-test',
    PG_CONNECT_TIMEOUT_MS: '2500'
  });
  assert.equal(cfg.max, 5);
  assert.equal(cfg.connectionTimeoutMillis, 2500);
  assert.equal(cfg.application_name, 'huh-test');
  assert.match(cfg.options, /statement_timeout=1500/);
  assert.doesNotMatch(cfg.options, /lock_timeout/);
});

test('only transient Postgres errors are retryable', () => {
  assert.equal(isRetryablePgError({ code: '40P01' }), true);
  assert.equal(isRetryablePgError({ code: '40001' }), true);
  assert.equal(isRetryablePgError({ code: '23505' }), false);
  assert.equal(isRetryablePgError({ code: 'INSUFFICIENT_BALANCE' }), false);
  assert.equal(isRetryablePgError(null), false);
});

test('a deadlock is retried and then succeeds', async () => {
  let calls = 0;
  const result = await withPgRetry(async () => {
    calls += 1;
    if (calls < 3) {
      const err = new Error('deadlock detected');
      err.code = '40P01';
      throw err;
    }
    return 'ok';
  }, { retries: 2, delayMs: 0 });
  assert.equal(result, 'ok');
  assert.equal(calls, 3);
});

test('a business error is never retried', async () => {
  let calls = 0;
  await assert.rejects(
    withPgRetry(async () => {
      calls += 1;
      const err = new Error('insufficient');
      err.code = 'INSUFFICIENT_BALANCE';
      throw err;
    }, { retries: 2, delayMs: 0 })
  );
  assert.equal(calls, 1);
});

test('retries stop after the budget and the last error surfaces', async () => {
  let calls = 0;
  await assert.rejects(
    withPgRetry(async () => {
      calls += 1;
      const err = new Error('deadlock detected');
      err.code = '40P01';
      throw err;
    }, { retries: 2, delayMs: 0 }),
    /deadlock detected/
  );
  assert.equal(calls, 3);
});
