// A stopped resend turns a success into a false failure. With OkHttp's silent resend off on the
// friends and call clients, a connection that drops after the server committed reaches the client as
// an IOException, and the person is told their action failed when it landed. The duplicate request
// is gone; this is the other half, and it is server-side: a repeat of an operation that already
// succeeded answers with the truth instead of a refusal.
//
// Two routes, two shapes, both already in the tree: the sibling `POST /api/friends/requests` answers
// 200 {duplicate: true, status: 'ACCEPTED'} for an accepted pair, and a repeat initiate is the call
// that is already ringing. What does NOT change: an accept for a pair that was never requested is
// still 409, and an initiate to a different callee while one is dialing is still 409.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { AuthoritativeCallEngine, CALL_STATUS, CALL_TYPES, CallEngineError } from '../src/callEngine.js';

const ME = 'repeat_me';
const THEM = 'repeat_them';
const OTHER = 'repeat_other';
const TOKEN = 'tok_repeat_me';

function fakeBridge(seed = {}) {
  const docs = new Map(Object.entries(seed));
  const writes = [];
  return {
    docs,
    writes,
    async getDocument({ path }) {
      const fields = docs.get(path);
      return fields ? { exists: true, fields } : { exists: false, fields: {} };
    },
    async setDocument({ path, fields }) {
      docs.set(path, { ...(docs.get(path) || {}), ...fields });
      writes.push({ path, fields });
      return { ok: true };
    },
    async deleteDocument({ path }) {
      docs.delete(path);
      return { ok: true };
    }
  };
}

async function fundedLedger() {
  const ledger = new MemoryLedgerStore({});
  for (const uid of [ME, THEM, OTHER]) {
    await ledger.creditPlayPurchase({
      uid,
      packageId: 'pkg_100',
      productId: 'ayer_coins_100',
      coinsCredited: 100,
      priceUsd: 0.99,
      purchaseToken: `ptok_${uid}`
    });
    await ledger.submitAgeVerification({
      uid,
      displayName: uid,
      email: `${uid}@huh.app`,
      dob: '1995-03-15',
      acceptedTermsAt: 1000,
      acceptedPrivacyAt: 1000
    });
    await ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: uid, decision: 'APPROVED' });
  }
  return ledger;
}

async function boot({ seed = {} } = {}) {
  const ledger = await fundedLedger();
  const bridge = fakeBridge({
    [`users/${ME}`]: { displayName: 'أنا', country: 'مصر' },
    [`users/${THEM}`]: { displayName: 'هم', country: 'السعودية' },
    ...seed
  });
  const tokenVerifier = async (token) => (token === TOKEN
    ? { uid: ME, name: 'account name', email: 'me@huh.app', isAdmin: false }
    : null);
  const { server } = createCallServer({
    env: { NODE_ENV: 'test', LIVEKIT_URL: 'wss://x.invalid', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's'.repeat(32) },
    ledger,
    tokenVerifier,
    firebaseAdminBridge: bridge
  });
  const url = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
  const post = async (path, body) => {
    const res = await fetch(`${url}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  return { bridge, ledger, server, post };
}

const ACCEPTED_PAIR = {
  [`users/${ME}/friends/${THEM}`]: { name: 'هم', country: 'السعودية', status: 'ACCEPTED' },
  [`users/${THEM}/friends/${ME}`]: { name: 'أنا', country: 'مصر', status: 'ACCEPTED' }
};

test('a repeat accept answers 200 with the state and writes no second relationship', async () => {
  const s = await boot({ seed: ACCEPTED_PAIR });
  try {
    const res = await s.post('/api/friends/accept', { targetUid: THEM });
    assert.equal(res.status, 200, 'an acceptance that already happened is not a failure');
    assert.equal(res.json.ok, true);
    assert.equal(res.json.duplicate, true);
    assert.equal(res.json.status, 'ACCEPTED');
    assert.equal(s.bridge.writes.length, 0, 'nothing is written: the friendship already exists');
    assert.equal(s.bridge.docs.get(`users/${ME}/friends/${THEM}`).status, 'ACCEPTED');
    assert.equal(s.bridge.docs.get(`users/${THEM}/friends/${ME}`).status, 'ACCEPTED');
  } finally {
    s.server.close();
  }
});

test('accepting a pair that was never requested is still a refusal', async () => {
  const s = await boot();
  try {
    const res = await s.post('/api/friends/accept', { targetUid: THEM });
    assert.equal(res.status, 409);
    assert.equal(res.json.error, 'FRIEND_REQUEST_NOT_FOUND');
    assert.equal(s.bridge.writes.length, 0);
  } finally {
    s.server.close();
  }
});

function engine() {
  return new AuthoritativeCallEngine({
    livekitUrl: 'wss://test.livekit.cloud',
    apiKey: 'lk_key_1',
    apiSecret: 'lk_secret_super_strong_test',
    roomCloser: async () => ({ ok: true }),
    nowProvider: () => 1_780_000_000_000
  });
}

test('a repeat initiate returns the call that is already ringing, not a second one', async () => {
  const calls = engine();
  const first = calls.initiateCall({
    callerId: ME, callerName: 'أنا', calleeId: THEM, calleeName: 'هم', callType: CALL_TYPES.AUDIO
  });
  const again = calls.initiateCall({
    callerId: ME, callerName: 'أنا', calleeId: THEM, calleeName: 'هم', callType: CALL_TYPES.AUDIO
  });

  assert.equal(again.duplicate, true, 'the second request is the same call');
  assert.equal(again.call.callId, first.call.callId, 'the same call id comes back');
  assert.equal(again.call.status, CALL_STATUS.DIALING);
  assert.equal(calls.calls.size, 1, 'one tap, one call');
  assert.ok(again.token, 'the repeat still carries a token the client can join with');
});

test('an initiate to a different callee while one is dialing is still refused', async () => {
  const calls = engine();
  calls.initiateCall({ callerId: ME, callerName: 'أنا', calleeId: THEM, calleeName: 'هم', callType: CALL_TYPES.AUDIO });
  assert.throws(
    () => calls.initiateCall({ callerId: ME, callerName: 'أنا', calleeId: OTHER, calleeName: 'آخر', callType: CALL_TYPES.AUDIO }),
    (err) => err instanceof CallEngineError && err.code === 'CALL_ALREADY_IN_PROGRESS' && err.statusCode === 409
  );
  assert.equal(calls.calls.size, 1);
});

// ---------------------------------------------------------------------------------------------
// The same promise at the route. Answering 200 is a claim about the callee - the call exists and it
// is ringing - so the repeat has to finish what the first request may not have: the row and the
// push. These boot the real server and drive POST /api/calls/initiate twice over HTTP.
// ---------------------------------------------------------------------------------------------

function fakeCallStore({ failFirstUpsert = false } = {}) {
  const rows = new Map();
  const upserts = [];
  let failuresLeft = failFirstUpsert ? 1 : 0;
  return {
    mode: 'fake',
    rows,
    upserts,
    async init() { return { ok: true, mode: 'fake' }; },
    async loadState() { return null; },
    async saveConfig() {},
    async upsertCall(call) {
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        throw new Error('call store unavailable');
      }
      rows.set(call.callId, call);
      upserts.push(call.callId);
    },
    async appendCallLog() {},
    async upsertAlert() {}
  };
}

function fakePushService({ failFirstPush = false } = {}) {
  const pushes = [];
  let failuresLeft = failFirstPush ? 1 : 0;
  return {
    pushes,
    async notifyIncomingCall({ call, attempt = 0 } = {}) {
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        throw new Error('fcm unavailable');
      }
      pushes.push({ callId: call.callId, attempt });
      return { ok: true };
    },
    async notifyCallEnded() { return { ok: true }; }
  };
}

async function bootRoute({ store = fakeCallStore(), push = fakePushService(), env = {} } = {}) {
  const ledger = await fundedLedger();
  const tokens = {
    [`tok_${ME}`]: { uid: ME, name: 'أنا', email: `${ME}@huh.app`, isAdmin: false },
    [`tok_${THEM}`]: { uid: THEM, name: 'هم', email: `${THEM}@huh.app`, isAdmin: false }
  };
  const srv = createCallServer({
    env: {
      NODE_ENV: 'test',
      LIVEKIT_URL: 'wss://x.invalid',
      LIVEKIT_API_KEY: 'k',
      LIVEKIT_API_SECRET: 's'.repeat(32),
      ...env
    },
    ledger,
    callStore: store,
    pushService: push,
    tokenVerifier: async (token) => tokens[token] || null
  });
  // The handles the route answers with are the ones a repeat must not spend twice.
  const consumeCalls = [];
  const originalConsume = srv.callPrewarm.consume.bind(srv.callPrewarm);
  srv.callPrewarm.consume = (uid) => {
    consumeCalls.push(uid);
    return originalConsume(uid);
  };
  const ringStarts = [];
  const originalStart = srv.ringRetry.start.bind(srv.ringRetry);
  srv.ringRetry.start = (callId) => {
    ringStarts.push(callId);
    return originalStart(callId);
  };
  const url = await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${srv.server.address().port}`)));
  const post = async (path, body, token = `tok_${ME}`) => {
    const res = await fetch(`${url}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  return { srv, store, push, consumeCalls, ringStarts, post, close: () => new Promise((r) => srv.server.close(r)) };
}

test('a repeat initiate over HTTP answers 200, one row, one push and no second prewarm', async () => {
  const r = await bootRoute();
  try {
    const first = await r.post('/api/calls/initiate', { calleeId: THEM, callType: 'AUDIO' });
    assert.equal(first.status, 201, JSON.stringify(first.json));
    const callId = first.json.call.callId;

    const repeat = await r.post('/api/calls/initiate', { calleeId: THEM, callType: 'AUDIO' });
    assert.equal(repeat.status, 200, 'a repeat of an initiate that landed is not a failure');
    assert.equal(repeat.json.duplicate, true);
    assert.equal(repeat.json.call.callId, callId, 'the same call comes back');
    assert.ok(repeat.json.token, 'and a token the caller can join with');

    assert.equal(r.srv.callEngine.calls.size, 1, 'one tap, one call');
    assert.equal(r.store.rows.size, 1, 'one call row');
    assert.equal(r.store.upserts.length, 1, 'the repeat found the row and wrote nothing');
    assert.equal(r.consumeCalls.length, 1, 'the prewarmed token is spent once, by the first request');
    assert.equal(r.ringStarts.length, 1, 'ring retry starts once for the call');
    assert.equal(r.push.pushes.length, 2, 'the repeat re-sends the ring');
    assert.deepEqual(r.push.pushes.map((p) => p.callId), [callId, callId], 'both rings are the same call, so they collapse');
  } finally {
    await r.close();
  }
});

test('a repeat re-sends the ring when the first push failed', async () => {
  const push = fakePushService({ failFirstPush: true });
  const r = await bootRoute({ push });
  try {
    const first = await r.post('/api/calls/initiate', { calleeId: THEM, callType: 'AUDIO' });
    assert.equal(first.status, 201, 'a failed push never fails the call');
    assert.equal(push.pushes.length, 0, 'the first ring did not reach the device');

    const repeat = await r.post('/api/calls/initiate', { calleeId: THEM, callType: 'AUDIO' });
    assert.equal(repeat.status, 200);
    assert.equal(push.pushes.length, 1, 'the repeat is the moment the ring is sent again');
    assert.equal(push.pushes[0].callId, first.json.call.callId);
  } finally {
    await r.close();
  }
});

test('a repeat writes the row the first request never persisted', async () => {
  const store = fakeCallStore({ failFirstUpsert: true });
  const r = await bootRoute({ store });
  try {
    const first = await r.post('/api/calls/initiate', { calleeId: THEM, callType: 'AUDIO' });
    assert.ok(first.status >= 500, `the first request failed on the store, got ${first.status}`);
    assert.equal(store.rows.size, 0, 'nothing landed');
    assert.equal(r.srv.callEngine.calls.size, 1, 'but the call exists in the engine');

    const repeat = await r.post('/api/calls/initiate', { calleeId: THEM, callType: 'AUDIO' });
    assert.equal(repeat.status, 200, 'the repeat is answered with the call that exists');
    assert.equal(repeat.json.duplicate, true);
    assert.equal(store.rows.size, 1, 'and the row it claims now exists');
    assert.equal(r.push.pushes.length, 1, 'the callee is told about the call the 200 promises');
  } finally {
    await r.close();
  }
});

test('a repeat leaves the telemetry record the first request opened untouched', async () => {
  const r = await bootRoute({ env: { CALL_RELIABILITY_TELEMETRY: 'true' } });
  try {
    const first = await r.post('/api/calls/initiate', { calleeId: THEM, callType: 'AUDIO' });
    assert.equal(first.status, 201, JSON.stringify(first.json));
    const callId = first.json.call.callId;
    const record = r.srv.callTelemetry.calls.get(callId);
    assert.ok(record, 'the first request opened the call record');
    const startedAtMs = record.startedAtMs;
    r.srv.callTelemetry.addSample(callId, { rttMs: 40 });

    const repeat = await r.post('/api/calls/initiate', { calleeId: THEM, callType: 'AUDIO' });
    assert.equal(repeat.status, 200);

    const after = r.srv.callTelemetry.calls.get(callId);
    assert.equal(after, record, 'the same record, not a fresh one');
    assert.equal(after.startedAtMs, startedAtMs, 'startCall did not reset the clock');
    assert.equal(after.samples.length, 1, 'and did not drop the sample the call had collected');
    assert.equal(r.srv.callTelemetry.calls.size, 1, 'one record for one call');
  } finally {
    await r.close();
  }
});

test('a repeat opens telemetry when the first request never reached it', async () => {
  const store = fakeCallStore({ failFirstUpsert: true });
  const r = await bootRoute({ store, env: { CALL_RELIABILITY_TELEMETRY: 'true' } });
  try {
    const first = await r.post('/api/calls/initiate', { calleeId: THEM, callType: 'AUDIO' });
    assert.ok(first.status >= 500, `the first request failed on the store, got ${first.status}`);

    const repeat = await r.post('/api/calls/initiate', { calleeId: THEM, callType: 'AUDIO' });
    assert.equal(repeat.status, 200);
    const callId = repeat.json.call.callId;
    const record = r.srv.callTelemetry.calls.get(callId);
    assert.ok(record, 'the repaired call is visible to telemetry');
    assert.ok(record.timeline.ring_sent, 'and its ring is on the timeline');
    assert.equal(r.srv.callTelemetry.calls.size, 1);
  } finally {
    await r.close();
  }
});

// The duplicate branch used to guard two writes with one boolean: the row and the telemetry record.
// The row is an upsert, so skipping its write on a repeat costs nothing; the record is not, and a
// request that persisted the row and then died before opening the record left a call that ran its
// whole life with a row and no timeline, which no repeat could repair because the boolean was
// already set. The two facts now have their own guards.
test('a repeat opens the telemetry record a dead first request never wrote', async () => {
  const r = await bootRoute({ env: { CALL_RELIABILITY_TELEMETRY: 'true' } });
  try {
    // The first request persists the row, then dies at the second write. Simulated there rather
    // than between the awaits because it is the same state and it needs no clock: the row landed,
    // the process knows it landed, and the record was never opened.
    const realStart = r.srv.callTelemetry.startCall.bind(r.srv.callTelemetry);
    r.srv.callTelemetry.startCall = () => {
      throw new Error('died between the row and the record');
    };
    const first = await r.post('/api/calls/initiate', { calleeId: THEM, callType: 'AUDIO' });
    r.srv.callTelemetry.startCall = realStart;

    assert.ok(first.status >= 500, `the first request died, got ${first.status}`);
    const callId = [...r.srv.callEngine.calls.keys()][0];
    assert.ok(callId, 'the call exists in the engine');
    assert.equal(r.store.rows.size, 1, 'and its row landed before the death');
    assert.equal(r.srv.callTelemetry.calls.has(callId), false, 'with no record, which is the state');

    const repeat = await r.post('/api/calls/initiate', { calleeId: THEM, callType: 'AUDIO' });
    assert.equal(repeat.status, 200);
    assert.equal(repeat.json.duplicate, true);
    const record = r.srv.callTelemetry.calls.get(callId);
    assert.ok(record, 'the repeat opens the record the first request could not');
    assert.ok(record.timeline.ring_sent, 'and its ring reaches the timeline');
    assert.equal(r.store.rows.size, 1, 'without writing a second row');
    assert.equal(r.push.pushes.length, 2, 'the first request pushed before it died, and the repeat re-sends the ring');
  } finally {
    await r.close();
  }
});
