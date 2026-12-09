// A fresh token for a call this device is already on must not depend on whether this process has
// hydrated its call map yet. The engine's calls live in a Map filled by getCallStoreAndHydrate, and
// the reconnect route used to go straight to the engine, so on a cold boot - a restart, or a new
// instance behind the balancer, which is exactly when a client asks for a fresh token - a live call
// answered CALL_NOT_FOUND and the client read that as the call being over for good.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const NOW = 1_760_000_000_000;

function savedCall(overrides = {}) {
  return {
    callId: 'call_cold',
    id: 'call_cold',
    callerId: 'caller_1',
    calleeId: 'callee_1',
    callerName: 'Caller',
    calleeName: 'Callee',
    callType: 'AUDIO',
    status: 'ACTIVE',
    roomName: 'huh_call_cold',
    createdAt: NOW - 60_000,
    acceptedAt: NOW - 55_000,
    ...overrides
  };
}

async function startServer({ calls }) {
  const ledger = new MemoryLedgerStore({ nowProvider: () => NOW });
  const store = {
    mode: 'memory',
    hydrations: 0,
    async init() {},
    async loadState() {
      store.hydrations += 1;
      if (process.env.TRACE_HYDRATE) console.error('HYDRATE', new Error('x').stack.split('\n').slice(1,4).join(' | '));
      return { calls, config: null };
    }
  };
  const tokens = { caller_tok: { uid: 'caller_1', name: 'Caller', email: 'c@huh.app' } };
  const { server } = createCallServer({
    env: {
      NODE_ENV: 'test',
      LIVEKIT_URL: 'wss://livekit.test.invalid',
      LIVEKIT_API_KEY: 'lk_key',
      LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890'
    },
    ledger,
    callStore: store,
    tokenVerifier: async (token) => tokens[token] || null
  });
  const url = await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
  });
  return { server, url, store };
}

test('a cold call registry still issues a reconnect token for a call that is in the store', async () => {
  const { server, url, store } = await startServer({ calls: [savedCall()] });
  try {
    const res = await fetch(`${url}/api/calls/call_cold/reconnect-token`, {
      method: 'POST',
      headers: { Authorization: 'Bearer caller_tok' }
    });
    const body = await res.json();
    assert.equal(
      res.status,
      200,
      `a live call must not answer ${res.status} just because this process has not hydrated: ${JSON.stringify(body)}`
    );
    assert.equal(typeof body.token, 'string');
    assert.ok(body.token.length > 20, 'a real participant token');
    assert.equal(store.hydrations, 1, 'the route hydrated before it asked the engine');
  } finally {
    server.close();
  }
});

test('a call that is not in the store still answers 404', async () => {
  const { server, url } = await startServer({ calls: [] });
  try {
    const res = await fetch(`${url}/api/calls/call_missing/reconnect-token`, {
      method: 'POST',
      headers: { Authorization: 'Bearer caller_tok' }
    });
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.error, 'CALL_NOT_FOUND');
  } finally {
    server.close();
  }
});
