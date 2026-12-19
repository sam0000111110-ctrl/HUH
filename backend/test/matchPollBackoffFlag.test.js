import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer, resolveFeatureFlags } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

// MATCH_POLL_BACKOFF_ENABLED / featureFlags.matchPollBackoffEnabled is the server's half of one
// change: the app asks `GET /api/match/poll` every two seconds for as long as it waits, which at the
// 1,000-concurrent launch target is up to 500 requests per second from people who are only waiting,
// against a measured pass line of about 600 rps for the whole mix (docs/LOAD_TEST_2026-12-18.md).
// With the flag on, the app keeps the two-second interval for the first eight seconds of a wait and
// then backs off to five (app/src/main/java/com/example/ui/MatchPollSchedule.kt). With it off the app
// sends exactly what it sends today.
//
// The flag is declared on the line above the closing brace of resolveFeatureFlags rather than on a
// line of its own, for the reason genderFieldFlag.test.js records: every line below that point in
// server.js is cited by address in docs/, and moving them would break those citations for a one-line
// change. This header is the flag's explanation, and docs/FLAG_REGISTER.md carries the operator's.
//
// What this file can and cannot prove: it proves the switch defaults to off, that only the string
// `true` turns it on, and that the published flag object carries it without moving any other flag.
// It cannot prove anything about the app's cadence - the schedule and its arithmetic are tested in
// MatchPollScheduleTest.kt - and nothing here measures the load, because the number that matters is
// the request rate the client produces, not what the server does with one request.

async function boot(extraEnv = {}) {
  const ledger = new MemoryLedgerStore({});
  const { server } = createCallServer({
    env: {
      LIVEKIT_URL: 'wss://t.local',
      LIVEKIT_API_KEY: 'k',
      LIVEKIT_API_SECRET: 's-12345678901234567890',
      ...extraEnv
    },
    ledger,
    tokenVerifier: async () => null
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (path) => {
    const r = await fetch(base + path);
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  return { get, close: () => new Promise((r) => server.close(r)) };
}

test('the flag is off unless the environment says true, and turning it on moves no other flag', () => {
  // Everything except this flag, so the comparison below can only fail on a flag this change moved.
  const withoutKey = (flags) => {
    const copy = { ...flags };
    delete copy.matchPollBackoffEnabled;
    return copy;
  };

  assert.equal(resolveFeatureFlags({}).matchPollBackoffEnabled, false, 'unset means off');
  assert.equal(resolveFeatureFlags({ MATCH_POLL_BACKOFF_ENABLED: '' }).matchPollBackoffEnabled, false, 'empty means off');
  assert.equal(resolveFeatureFlags({ MATCH_POLL_BACKOFF_ENABLED: 'false' }).matchPollBackoffEnabled, false);
  assert.equal(resolveFeatureFlags({ MATCH_POLL_BACKOFF_ENABLED: 'yes' }).matchPollBackoffEnabled, false, 'only true is true');
  assert.equal(resolveFeatureFlags({ MATCH_POLL_BACKOFF_ENABLED: ' TRUE ' }).matchPollBackoffEnabled, true, 'trimmed and case-folded like every other flag');
  assert.equal(resolveFeatureFlags({ MATCH_POLL_BACKOFF_ENABLED: 'true' }).matchPollBackoffEnabled, true);

  assert.deepEqual(
    withoutKey(resolveFeatureFlags({})),
    withoutKey(resolveFeatureFlags({ MATCH_POLL_BACKOFF_ENABLED: 'true' })),
    'the new variable changes this flag and nothing else'
  );
});

test('the flags endpoint reports it, false when off and true when on', async () => {
  const off = await boot();
  try {
    const res = await off.get('/api/config/flags');
    assert.equal(res.status, 200);
    assert.equal(res.body.matchPollBackoffEnabled, false);
  } finally {
    await off.close();
  }

  const on = await boot({ MATCH_POLL_BACKOFF_ENABLED: 'true' });
  try {
    const res = await on.get('/api/config/flags');
    assert.equal(res.status, 200);
    assert.equal(res.body.matchPollBackoffEnabled, true);
  } finally {
    await on.close();
  }
});

test('the published object is the same one /health reports, so the switch can be checked on a deploy', async () => {
  const on = await boot({ MATCH_POLL_BACKOFF_ENABLED: 'true' });
  try {
    const health = await on.get('/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.featureFlags.matchPollBackoffEnabled, true, 'a deploy checks this without a client');
  } finally {
    await on.close();
  }
});
