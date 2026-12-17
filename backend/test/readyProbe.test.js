// /ready is a claim about the stack, not about the HTTP listener.
//
// It used to await getLedger() and getCallStoreAndHydrate() and nothing else. Both memoise their
// store on the first success, so after boot neither touches PostgreSQL again: a container whose
// database had died kept answering 200 {"status":"ready"} while every money route answered 500. The
// image HEALTHCHECK, scripts/deploy.sh's success condition and the incident runbook's first
// diagnostic all read this endpoint, so a probe that cannot fail is worse than no probe.
//
// These tests inject the pool, which is the seam the server already takes in production, so they
// need no PostgreSQL server: the failure they assert is the database not answering, and a fake pool
// that rejects is exactly that condition. The one thing a fake cannot prove is that a real dead
// socket looks like this; the test that needs a real box is named in the PR body.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';

const baseEnv = {
  LIVEKIT_URL: 'wss://test.livekit.local',
  LIVEKIT_API_KEY: 'lk_test_key',
  LIVEKIT_API_SECRET: 'lk-test'
};

function fakeLedger() {
  return { mode: 'postgres', init: async () => {} };
}

function fakeCallStore() {
  return { mode: 'postgres', init: async () => {}, loadState: async () => null };
}

async function startServer({ pool, env = {} }) {
  const created = createCallServer({
    env: { ...baseEnv, ...env },
    ledger: fakeLedger(),
    callStore: fakeCallStore(),
    pool,
    tokenVerifier: async () => null
  });
  const server = await new Promise((resolve) => {
    created.server.listen(0, '127.0.0.1', () => resolve(created.server));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return { baseUrl, close: () => new Promise((r) => server.close(r)) };
}

async function getReady(baseUrl) {
  const res = await fetch(`${baseUrl}/ready`);
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

test('/ready answers 200 and asks the database when it can answer', async () => {
  let asked = 0;
  const pool = {
    query: async () => {
      asked += 1;
      return { rows: [{ '?column?': 1 }] };
    }
  };
  const { baseUrl, close } = await startServer({ pool });
  try {
    const ready = await getReady(baseUrl);
    assert.equal(ready.status, 200);
    assert.equal(ready.body.status, 'ready');
    assert.ok(asked >= 1, 'the probe never asked the database');
  } finally {
    await close();
  }
});

test('/ready answers 503 when the database refuses the connection', async () => {
  const pool = {
    query: async () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:5432');
    }
  };
  const { baseUrl, close } = await startServer({ pool });
  try {
    const ready = await getReady(baseUrl);
    assert.equal(ready.status, 503);
    assert.equal(ready.body.status, 'not_ready');
  } finally {
    await close();
  }
});

// The regression this exists for: the stores answered forever after the first success, so the second
// request was the one that lied. A probe that is memoised passes the two tests above and fails this.
test('/ready asks again on every request, so a database that dies after boot is noticed', async () => {
  let calls = 0;
  const pool = {
    query: async () => {
      calls += 1;
      if (calls === 1) return { rows: [{ '?column?': 1 }] };
      throw new Error('connection terminated unexpectedly');
    }
  };
  const { baseUrl, close } = await startServer({ pool });
  try {
    const first = await getReady(baseUrl);
    assert.equal(first.status, 200, 'the first probe should pass');
    const second = await getReady(baseUrl);
    assert.equal(second.status, 503, 'the second probe must not reuse the first answer');
    assert.equal(second.body.status, 'not_ready');
  } finally {
    await close();
  }
});

test('/ready answers 503 when the database accepts the connection and never answers', async () => {
  const pool = {
    // A socket that is open and silent is the failure a plain await cannot survive: without the
    // timeout the probe hangs and every healthcheck caller waits on it.
    query: () => new Promise(() => {})
  };
  const { baseUrl, close } = await startServer({ pool, env: { READY_PROBE_TIMEOUT_MS: '500' } });
  try {
    const startedAt = Date.now();
    const ready = await getReady(baseUrl);
    assert.equal(ready.status, 503);
    assert.equal(ready.body.status, 'not_ready');
    assert.ok(Date.now() - startedAt < 5_000, 'the probe did not give up in time');
  } finally {
    await close();
  }
});

// A blank entry in a template must fall back to the default, not clamp to the floor: Number('') is 0,
// which is finite and would have made the probe 500 ms for anyone who left the line empty.
test('an empty READY_PROBE_TIMEOUT_MS falls back to the default instead of the 500 ms floor', async () => {
  const pool = { query: () => new Promise(() => {}) };
  const { baseUrl, close } = await startServer({ pool, env: { READY_PROBE_TIMEOUT_MS: '' } });
  try {
    const startedAt = Date.now();
    const ready = await getReady(baseUrl);
    const elapsed = Date.now() - startedAt;
    assert.equal(ready.status, 503);
    assert.ok(elapsed >= 1_500, `the probe gave up after ${elapsed}ms, so the blank entry clamped to the floor instead of the 3s default`);
  } finally {
    await close();
  }
});

test('/ready still answers 200 in the in-memory deployment, which has no database to ask', async () => {
  const { baseUrl, close } = await startServer({ pool: null });
  try {
    const ready = await getReady(baseUrl);
    assert.equal(ready.status, 200);
    assert.equal(ready.body.status, 'ready');
  } finally {
    await close();
  }
});
