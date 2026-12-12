import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  createTimedFetch,
  installOutboundFetchGuard,
  isRetryableOutboundError,
  outboundTimeoutError,
  resolveOutboundTimeouts,
  withOutboundRetry,
  OUTBOUND_TIMEOUT_CODE,
  OUTBOUND_TIMEOUT_OPTION
} from '../src/outboundHttp.js';

/**
 * These cases are about the module, not about any one caller: a deadline that survives until the body
 * is read, a caller's own cancellation that is not relabelled as a timeout, a budget a call can ask
 * for, and a retry policy that only repeats what is safe to repeat.
 */

async function listening(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/slow`;
  return {
    url,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(resolve);
      })
  };
}

const hang = () => listening(() => {
  /* never answers, never closes */
});

test('a request that never answers is cut off at its budget', async () => {
  const s = await hang();
  const timed = createTimedFetch({ timeoutMs: 80 });
  const startedAt = Date.now();
  try {
    await assert.rejects(timed(s.url), (err) => {
      assert.equal(err.code, OUTBOUND_TIMEOUT_CODE, `expected a timeout, got ${err.name}: ${err.message}`);
      assert.equal(err.timeoutMs, 80);
      return true;
    });
    const elapsed = Date.now() - startedAt;
    assert.ok(elapsed < 3_000, `the deadline took ${elapsed}ms to fire on an 80ms budget`);
  } finally {
    await s.close();
  }
});

test('the deadline stays armed while the body is read, not only until the headers', async () => {
  // Headers arrive immediately, then the body stalls: this is the shape that leaves
  // `await res.json()` unbounded if the timer is cleared when fetch resolves.
  const s = await listening((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '1000' });
    res.write('{"partial":');
  });
  const timed = createTimedFetch({ timeoutMs: 100 });
  try {
    const res = await timed(s.url);
    await assert.rejects(res.json(), (err) => {
      assert.equal(err.code, OUTBOUND_TIMEOUT_CODE, `expected a body timeout, got ${err.name}: ${err.message}`);
      return true;
    });
  } finally {
    await s.close();
  }
});

test('a call can ask for its own budget', async () => {
  const s = await listening((req, res) => {
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    }, 120);
  });
  const timed = createTimedFetch({ timeoutMs: 20 });
  try {
    // The default budget is too short for this server...
    await assert.rejects(timed(s.url), (err) => err.code === OUTBOUND_TIMEOUT_CODE);
    // ...and the same call with its own budget gets the answer.
    const res = await timed(s.url, { [OUTBOUND_TIMEOUT_OPTION]: 3_000 });
    assert.deepEqual(await res.json(), { ok: true });
  } finally {
    await s.close();
  }
});

test('the caller\'s own cancellation is not reported as a timeout', async () => {
  const s = await hang();
  const timed = createTimedFetch({ timeoutMs: 5_000 });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 30);
  try {
    await assert.rejects(timed(s.url, { signal: controller.signal }), (err) => {
      assert.notEqual(err.code, OUTBOUND_TIMEOUT_CODE, 'a deliberate cancel must not read as a timeout');
      assert.equal(err.name, 'AbortError');
      return true;
    });
  } finally {
    await s.close();
  }
});

test('a non-positive budget falls back to the default rather than removing the deadline', () => {
  assert.equal(resolveOutboundTimeouts({}).defaultMs, 20_000);
  assert.equal(resolveOutboundTimeouts({ OUTBOUND_HTTP_TIMEOUT_MS: '0' }).defaultMs, 20_000);
  assert.equal(resolveOutboundTimeouts({ OUTBOUND_HTTP_TIMEOUT_MS: 'nonsense' }).defaultMs, 20_000);
  assert.equal(resolveOutboundTimeouts({ OUTBOUND_HTTP_TIMEOUT_MS: '1234' }).defaultMs, 1234);
  assert.equal(resolveOutboundTimeouts({}).mediaMs, 120_000);
  assert.equal(resolveOutboundTimeouts({}).uploadMs, 60_000);
});

test('the guard wraps once, reports the budget in force, and restores', async () => {
  const fake = async () => ({ ok: true, status: 200, json: async () => ({}) });
  const target = { fetch: fake };
  const first = installOutboundFetchGuard({ env: { OUTBOUND_HTTP_TIMEOUT_MS: '4321' }, target });
  assert.equal(first.installed, true);
  assert.equal(first.timeoutMs, 4321);
  assert.notEqual(target.fetch, fake);
  assert.equal(target.fetch.unwrapped, fake);

  const second = installOutboundFetchGuard({ env: { OUTBOUND_HTTP_TIMEOUT_MS: '9999' }, target });
  assert.equal(second.installed, false);
  assert.equal(second.reason, 'ALREADY_INSTALLED');
  assert.equal(second.timeoutMs, 4321, 'a second install must not stack a second wrapper');

  first.restore();
  assert.equal(target.fetch, fake);
});

test('a retry repeats a 5xx and a timeout, and stops on an answer or a cancel', async () => {
  const attempts = [];
  const result = await withOutboundRetry(async (attempt) => {
    attempts.push(attempt);
    if (attempt < 2) {
      const err = new Error('upstream 503');
      err.status = 503;
      throw err;
    }
    return 'ok';
  }, { retries: 2, baseDelayMs: 1 });
  assert.equal(result, 'ok');
  assert.deepEqual(attempts, [0, 1, 2]);

  let calls = 0;
  await assert.rejects(withOutboundRetry(async () => {
    calls += 1;
    const err = new Error('bad request');
    err.status = 400;
    throw err;
  }, { retries: 3, baseDelayMs: 1 }), /bad request/);
  assert.equal(calls, 1, 'a 4xx is an answer; repeating the question does not change it');

  let aborted = 0;
  const cancel = new Error('cancelled');
  cancel.name = 'AbortError';
  await assert.rejects(withOutboundRetry(async () => {
    aborted += 1;
    throw cancel;
  }, { retries: 3, baseDelayMs: 1 }), /cancelled/);
  assert.equal(aborted, 1, 'a caller that cancelled must not be retried');

  assert.equal(isRetryableOutboundError(outboundTimeoutError(10)), true);
  assert.equal(isRetryableOutboundError({ status: 429 }), true);
  assert.equal(isRetryableOutboundError({ status: 404 }), false);
  assert.equal(isRetryableOutboundError({ code: 'ECONNRESET' }), true);
});
