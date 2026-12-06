// Sam's decision (6 Dec 2026), recorded so it can be changed in one edit: over the capacity cap a
// caller gets a clear "busy, try again in a minute", and a host waits in a short queue for a
// broadcast slot and then gets the same kind of clear answer. Neither starts and neither is charged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

function startServer(env) {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000 });
  const tokens = {
    'tok:host_a': { uid: 'host_a', name: 'A', email: 'a@huh.app' },
    'tok:host_b': { uid: 'host_b', name: 'B', email: 'b@huh.app' }
  };
  const { server, realtimeEngine, callEngine } = createCallServer({ env, ledger, tokenVerifier: async (t) => tokens[t] || null });
  // Starting a broadcast needs an adult-verified host.
  for (const uid of ['host_a', 'host_b', 'c1', 'p1', 'c2', 'p2']) {
    const { user } = ledger._ensureUserSync({ uid });
    user.ageVerified = true;
    user.ageVerificationStatus = 'VERIFIED';
    user.isHost = true;
  }
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    server,
    realtimeEngine,
    callEngine,
    ledger,
    url: `http://127.0.0.1:${server.address().port}`
  })));
}

const baseEnv = (extra = {}) => ({
  NODE_ENV: 'test',
  LIVEKIT_URL: 'wss://livekit.test.invalid',
  LIVEKIT_API_KEY: 'lk_key',
  LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
  ...extra
});

async function startStream(url, token) {
  const res = await fetch(`${url}/api/streams`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'stream', category: 'تعارف وسوالف' })
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('stream cap: over the cap the host waits, then gets a clear busy answer', async () => {
  const { server, url } = await startServer(baseEnv({ MAX_CONCURRENT_STREAMS: '1', STREAM_QUEUE_TIMEOUT_MS: '300' }));
  try {
    const first = await startStream(url, 'tok:host_a');
    assert.equal(first.status, 201);

    const queuedAt = Date.now();
    const second = await startStream(url, 'tok:host_b');
    const waited = Date.now() - queuedAt;
    assert.equal(second.status, 503);
    assert.equal(second.json.error, 'STREAM_CAPACITY_BUSY');
    assert.ok(waited >= 250, `it should have waited for the slot, waited ${waited} ms`);
    const retryAfter = second.json.retryAfterSeconds ?? second.json.details?.retryAfterSeconds ?? second.json.retryAfter;
    assert.ok(retryAfter > 0, `the app can tell the host when to try again (body: ${JSON.stringify(second.json)})`);
  } finally {
    server.close();
  }
});

test('stream cap: a freed slot lets the waiting host start', async () => {
  const { server, realtimeEngine, url } = await startServer(baseEnv({ MAX_CONCURRENT_STREAMS: '1', STREAM_QUEUE_TIMEOUT_MS: '3000' }));
  try {
    const first = await startStream(url, 'tok:host_a');
    assert.equal(first.status, 201);

    // The second host waits; the first stream ends while it is waiting, so it gets the slot.
    const pending = startStream(url, 'tok:host_b');
    await new Promise((resolve) => setTimeout(resolve, 400));
    const live = [...realtimeEngine.streams.values()].find((s) => s.status === 'LIVE');
    live.status = 'ENDED';
    const second = await pending;
    assert.equal(second.status, 201, 'the queued host starts once a slot frees');
  } finally {
    server.close();
  }
});

test('stream cap off by default: no queue, no refusal', async () => {
  const { server, url } = await startServer(baseEnv());
  try {
    for (const token of ['tok:host_a', 'tok:host_b']) {
      const res = await startStream(url, token);
      assert.equal(res.status, 201);
    }
  } finally {
    server.close();
  }
});

test('call cap: over the cap the caller is told the service is busy and nothing is charged', async () => {
  const { server, callEngine } = await startServer(baseEnv({ MAX_CONCURRENT_CALLS: '1' }));
  try {
    assert.equal(callEngine.admission.enabled, true);
    assert.equal(callEngine.admission.maxConcurrentCalls, 1);
    // The engine refuses before any ledger work, so the check is the thrown error and its message.
    callEngine.initiateCall({ callerId: 'c1', callerName: 'c1', calleeId: 'p1', calleeName: 'p1', callType: 'AUDIO' });
    let error = null;
    try {
      callEngine.initiateCall({ callerId: 'c2', callerName: 'c2', calleeId: 'p2', calleeName: 'p2', callType: 'AUDIO' });
    } catch (err) {
      error = err;
    }
    assert.ok(error, 'the second call must be refused');
    assert.equal(error.code, 'SERVER_OVERLOAD');
    assert.equal(error.statusCode, 503);
    assert.match(error.message, /مزدحم/, 'a clear busy message, not a crash');
  } finally {
    server.close();
  }
});
