// A slow request cannot be attributed past the endpoint: the id exists on one log line and nothing
// else, so a 5 s statement timeout and the HTTP request that caused it cannot be joined.
//
// This pins the pieces that join them, and pins the flag: off, the server ignores an inbound id, hands
// out its own, and writes no new metric; on, it adopts the caller's id and every log line written while
// the request is in flight carries it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { createLogger } from '../src/observability.js';
import {
  acceptRequestId,
  currentRequestId,
  enterRequestContext,
  observabilityExtrasEnabled,
  runWithRequestId
} from '../src/requestContext.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

test('acceptRequestId takes an id a proxy can send and refuses everything else', () => {
  assert.equal(acceptRequestId('abc-123_XYZ.9'), 'abc-123_XYZ.9');
  assert.equal(acceptRequestId('a'.repeat(64)), 'a'.repeat(64));
  assert.equal(acceptRequestId(''), null, 'empty is not an id');
  assert.equal(acceptRequestId('   '), null);
  assert.equal(acceptRequestId(undefined), null);
  assert.equal(acceptRequestId(null), null);
  assert.equal(acceptRequestId('a'.repeat(65)), null, 'longer than 64 is refused, not truncated');
  assert.equal(acceptRequestId('abc'), null, 'shorter than 8 is refused');
  assert.equal(acceptRequestId('bad id'), null, 'a space would split the log field');
  assert.equal(acceptRequestId('bad\nid'), null, 'a newline would forge a log line');
  assert.equal(acceptRequestId('../../../etc/passwd'), null);
  assert.equal(acceptRequestId({}), null);
});

test('the flag is off unless it is set, and any other spelling of true is off', () => {
  assert.equal(observabilityExtrasEnabled({}), false);
  assert.equal(observabilityExtrasEnabled({ OBSERVABILITY_EXTRAS_ENABLED: '' }), false);
  assert.equal(observabilityExtrasEnabled({ OBSERVABILITY_EXTRAS_ENABLED: 'false' }), false);
  assert.equal(observabilityExtrasEnabled({ OBSERVABILITY_EXTRAS_ENABLED: 'yes' }), false);
  assert.equal(observabilityExtrasEnabled({ OBSERVABILITY_EXTRAS_ENABLED: 'true' }), true);
  assert.equal(observabilityExtrasEnabled({ OBSERVABILITY_EXTRAS_ENABLED: '1' }), true);
  assert.equal(observabilityExtrasEnabled({ OBSERVABILITY_EXTRAS_ENABLED: ' TRUE ' }), true);
});

test('the id survives an await and does not leak out of the request', async () => {
  assert.equal(currentRequestId(), null, 'nothing is in flight here');

  let seenAfterAwait = null;
  let seenAfterNestedAwait = null;
  await runWithRequestId('req-aaaa-1111', async () => {
    await new Promise((r) => setImmediate(r));
    seenAfterAwait = currentRequestId();
    await new Promise((resolve) => setTimeout(async () => {
      await new Promise((r) => setImmediate(r));
      seenAfterNestedAwait = currentRequestId();
      resolve();
    }, 5));
  });
  assert.equal(seenAfterAwait, 'req-aaaa-1111');
  assert.equal(seenAfterNestedAwait, 'req-aaaa-1111', 'a timer callback keeps the context');
  assert.equal(currentRequestId(), null, 'and it is gone when the request is over');

  // enterRequestContext is what the HTTP handler uses, from its first line, because the handler is one
  // long function and wrapping it would move every line in a file the docs cite by number.
  await (async () => {
    enterRequestContext('req-bbbb-2222');
    await new Promise((r) => setImmediate(r));
    assert.equal(currentRequestId(), 'req-bbbb-2222');
  })();
});

test('a log line written inside a request carries its id; one written outside carries none', async () => {
  const lines = [];
  const sink = { log: (l) => lines.push(JSON.parse(l)), warn: (l) => lines.push(JSON.parse(l)), error: (l) => lines.push(JSON.parse(l)) };
  const logger = createLogger({ env: { LOG_LEVEL: 'debug' }, sink });

  logger.info('outside_request', {});
  await runWithRequestId('req-cccc-3333', async () => {
    logger.info('inside_request', {});
    await new Promise((r) => setImmediate(r));
    logger.warn('inside_request_after_await', {});
    // A call site that already knows the id keeps its own value.
    logger.info('inside_request_explicit', { requestId: 'req-dddd-4444' });
  });

  const byMsg = (m) => lines.find((l) => l.msg === m);
  assert.equal(byMsg('outside_request').requestId, undefined, 'flag-off shape: the field is absent');
  assert.equal(byMsg('inside_request').requestId, 'req-cccc-3333');
  assert.equal(byMsg('inside_request_after_await').requestId, 'req-cccc-3333', 'every layer, not just the handler');
  assert.equal(byMsg('inside_request_explicit').requestId, 'req-dddd-4444');
});

async function startServer(env) {
  const created = createCallServer({ env, ledger: new MemoryLedgerStore({}), tokenVerifier: async () => null });
  await new Promise((resolve) => created.server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${created.server.address().port}`;
  return { ...created, baseUrl, close: () => new Promise((r) => created.server.close(r)) };
}

function captureLogs() {
  const lines = [];
  const originals = { log: console.log, warn: console.warn, error: console.error };
  const capture = (level) => (text) => {
    try { lines.push(JSON.parse(String(text))); } catch { lines.push({ msg: String(text) }); }
  };
  console.log = capture('log');
  console.warn = capture('warn');
  console.error = capture('error');
  return {
    lines,
    restore() { console.log = originals.log; console.warn = originals.warn; console.error = originals.error; }
  };
}

test('flag off: an inbound id is ignored, the response carries a fresh one, no new metric is written', async () => {
  const srv = await startServer({ LOG_LEVEL: 'info' });
  const capture = captureLogs();
  try {
    const res = await fetch(`${srv.baseUrl}/live`, { headers: { 'x-request-id': 'inbound-flag-off-1' } });
    assert.equal(res.status, 200);
    const id = res.headers.get('x-request-id');
    assert.notEqual(id, 'inbound-flag-off-1', 'flag off does not adopt a caller-supplied id');
    assert.match(id, /^[0-9a-f-]{36}$/, 'it is the uuid the server always made');
    const requestLine = capture.lines.find((l) => l.msg === 'http_request');
    assert.ok(requestLine, 'the request log line is still written');
    assert.equal(requestLine.requestId, id, 'and it still carries the id, as before');
    assert.ok(!capture.lines.some((l) => l.requestId === 'inbound-flag-off-1'), 'the inbound id is nowhere');
    assert.ok(!srv.metrics.render().includes('money_operation_failed_total'), 'no counter that did not exist before');
  } finally {
    capture.restore();
    await srv.close();
  }
});

test('flag on: the server adopts the inbound id and every log line for the request carries it', async () => {
  const srv = await startServer({ LOG_LEVEL: 'info', OBSERVABILITY_EXTRAS_ENABLED: 'true' });
  const capture = captureLogs();
  try {
    const res = await fetch(`${srv.baseUrl}/live`, { headers: { 'x-request-id': 'inbound-flag-on-1' } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-request-id'), 'inbound-flag-on-1');
    const requestLine = capture.lines.find((l) => l.msg === 'http_request');
    assert.equal(requestLine.requestId, 'inbound-flag-on-1');
  } finally {
    capture.restore();
    await srv.close();
  }

  // An id the server will not accept is replaced rather than passed through.
  const srv2 = await startServer({ LOG_LEVEL: 'info', OBSERVABILITY_EXTRAS_ENABLED: 'true' });
  try {
    const res = await fetch(`${srv2.baseUrl}/live`, { headers: { 'x-request-id': 'not a valid id' } });
    assert.match(res.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);
  } finally {
    await srv2.close();
  }
});

test('a money route that fails is counted; one that refuses is not, and neither is counted with the flag off', async () => {
  // Refused (no token): 401 on a money route is a refusal, not a failure.
  const off = await startServer({ LOG_LEVEL: 'info' });
  try {
    const res = await fetch(`${off.baseUrl}/api/wallet/daily-bonus`, { method: 'POST' });
    assert.ok(res.status >= 400 && res.status < 500, `expected a refusal, got ${res.status}`);
    assert.ok(!off.metrics.render().includes('money_operation_failed_total'), 'flag off: nothing new in /metrics');
  } finally {
    await off.close();
  }

  // Failed (the ledger throws): the request reaches the money operation and the operation breaks.
  const broken = new MemoryLedgerStore({});
  broken.claimDailyBonus = async () => { throw new Error('ledger write failed'); };
  const on = createCallServer({
    env: { LOG_LEVEL: 'info', OBSERVABILITY_EXTRAS_ENABLED: 'true' },
    ledger: broken,
    tokenVerifier: async (token) => (token === 'user_tok' ? { uid: 'u1', name: 'U', email: 'u@huh.app' } : null)
  });
  await new Promise((r) => on.server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${on.server.address().port}`;
  const capture = captureLogs();
  try {
    const res = await fetch(`${baseUrl}/api/wallet/daily-bonus`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer user_tok', 'x-device-id': 'd'.repeat(32) },
      body: JSON.stringify({ deviceId: 'd'.repeat(32) })
    });
    assert.equal(res.status, 500, `expected the failure to surface as 500, got ${res.status}`);
    const rendered = on.metrics.render();
    assert.match(rendered, /money_operation_failed_total\{route="[^"]+"\} 1/);
  } finally {
    capture.restore();
    await new Promise((r) => on.server.close(r));
  }
});
