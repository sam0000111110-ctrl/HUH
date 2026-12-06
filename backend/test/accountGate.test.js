// Bottleneck 1 from the capacity audit: the per-request account gate.
//
// Every authenticated request used to open a write transaction just to learn the caller's status
// (getUserGateState -> _ensureUserTx). These tests pin the replacement: a read-only lookup, cached
// for a short TTL, with the creating path kept for a user's first request.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAccountGate } from '../src/accountGate.js';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

function fakeLedger({ readOnlyResult = null } = {}) {
  const calls = { readOnly: 0, creating: 0 };
  return {
    calls,
    async getUserGateStateReadOnly(uid) {
      calls.readOnly += 1;
      return readOnlyResult ? { user: { uid, status: 'ACTIVE', adminRole: 'NONE' }, wallet: { coins: 0 } } : null;
    },
    async getUserGateState(uid) {
      calls.creating += 1;
      return { user: { uid, status: 'ACTIVE', adminRole: 'NONE' }, wallet: { coins: 0 } };
    }
  };
}

test('account gate: a second request inside the TTL does not touch the ledger', async () => {
  let now = 1_000;
  const ledger = fakeLedger({ readOnlyResult: true });
  const gate = createAccountGate({ ledgerProvider: async () => ledger, ttlMs: 10_000, now: () => now });

  await gate.get('u1');
  now += 9_000;
  await gate.get('u1');
  assert.equal(ledger.calls.readOnly, 1, 'cached read inside the TTL');
  assert.equal(ledger.calls.creating, 0, 'the write path is not used for a known user');

  now += 2_000;
  await gate.get('u1');
  assert.equal(ledger.calls.readOnly, 2, 'a read after the TTL');
});

test('account gate: a first sighting falls back to the creating path once', async () => {
  const ledger = fakeLedger({ readOnlyResult: false });
  const gate = createAccountGate({ ledgerProvider: async () => ledger, ttlMs: 10_000 });
  const state = await gate.get('new_user');
  assert.equal(state.user.uid, 'new_user');
  assert.equal(ledger.calls.readOnly, 1);
  assert.equal(ledger.calls.creating, 1);
  await gate.get('new_user');
  assert.equal(ledger.calls.creating, 1, 'the created state is cached');
});

test('account gate: invalidate and TTL 0', async () => {
  let now = 5_000;
  const ledger = fakeLedger({ readOnlyResult: true });
  const gate = createAccountGate({ ledgerProvider: async () => ledger, ttlMs: 10_000, now: () => now });
  await gate.get('u2');
  gate.invalidate('u2');
  await gate.get('u2');
  assert.equal(ledger.calls.readOnly, 2, 'an invalidated user is read again');

  const uncached = createAccountGate({ ledgerProvider: async () => ledger, ttlMs: 0, now: () => now });
  await uncached.get('u3');
  await uncached.get('u3');
  assert.equal(ledger.calls.readOnly, 4, 'ttl 0 means no caching');
});

test('account gate: the cache never grows past maxEntries', async () => {
  const ledger = fakeLedger({ readOnlyResult: true });
  const gate = createAccountGate({ ledgerProvider: async () => ledger, ttlMs: 10_000, maxEntries: 3 });
  for (let i = 0; i < 10; i += 1) await gate.get(`user_${i}`);
  assert.ok(gate.size() <= 3, `cache size ${gate.size()}`);
});

function startServer(env, ledger, tokens) {
  const { server } = createCallServer({ env, ledger, tokenVerifier: async (token) => tokens[token] || null });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` })));
}

test('the account gate serves HTTP requests without a write transaction per request', async () => {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000 });
  const calls = { readOnly: 0, creating: 0 };
  const readOnly = ledger.getUserGateStateReadOnly.bind(ledger);
  const creating = ledger.getUserGateState.bind(ledger);
  ledger.getUserGateStateReadOnly = async (uid) => { calls.readOnly += 1; return readOnly(uid); };
  ledger.getUserGateState = async (uid) => { calls.creating += 1; return creating(uid); };
  const env = { NODE_ENV: 'test', LIVEKIT_URL: 'wss://livekit.test.invalid', LIVEKIT_API_KEY: 'lk_key', LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890' };
  const { server, url } = await startServer(env, ledger, { tok_a: { uid: 'gate_user', name: 'G', email: 'g@huh.app' } });
  try {
    for (let i = 0; i < 3; i += 1) {
      const res = await fetch(`${url}/api/ranks/me`, { headers: { Authorization: 'Bearer tok_a' } });
      assert.equal(res.status, 200);
    }
    // The first request is a first sighting: one read-only miss, one creating write.
    assert.equal(calls.readOnly, 1);
    assert.equal(calls.creating, 1);
    // Requests two and three are served from the cache: no ledger work at all.
    assert.equal(calls.readOnly + calls.creating, 2, 'three requests, two ledger touches');
  } finally {
    server.close();
  }
});

test('signed-in users are budgeted per user, not per IP', async () => {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000 });
  const env = {
    NODE_ENV: 'test',
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    RATE_LIMIT_PER_USER_PER_MINUTE: '2',
    RATE_LIMIT_PER_IP_AUTH_PER_MINUTE: '1000',
    RATE_LIMIT_PER_MINUTE: '2'
  };
  const tokens = { tok_a: { uid: 'rl_user_a', name: 'A', email: 'a@huh.app' }, tok_b: { uid: 'rl_user_b', name: 'B', email: 'b@huh.app' } };
  const { server, url } = await startServer(env, ledger, tokens);
  try {
    const hit = (token) => fetch(`${url}/api/ranks/me`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.status);
    assert.equal(await hit('tok_a'), 200);
    assert.equal(await hit('tok_a'), 200);
    assert.equal(await hit('tok_a'), 429, 'the third request from one user is over the budget');
    assert.equal(await hit('tok_b'), 200, 'another user behind the same IP is not affected');

    // Anonymous traffic keeps its own per-IP budget.
    const anon = () => fetch(`${url}/api/config/flags`).then((r) => r.status);
    assert.equal(await anon(), 200);
    assert.equal(await anon(), 200);
    assert.equal(await anon(), 429, 'anonymous traffic is still limited per IP');
  } finally {
    server.close();
  }
});
