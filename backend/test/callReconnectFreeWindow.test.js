// The residual on #674: a caller who claims RECONNECTING at the moment the call is accepted and never
// sends a heartbeat. No observation is ever recorded, so the reconnect clock had nothing to measure
// against, the call was free end to end, and the sweeper ended it with zero recorded duration - which
// meant the daily governor never saw those calls either, so they could be repeated.
//
// No observation is not evidence of an absence: it is no evidence at all, and it buys no free time.
// The clock stops now, the call bills for the window it was open, and it ends with its own reason so
// the call log and the governor both record it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const MIN = 60000;
// A fixed instant for the whole file. These cases are about the day boundary, not about what time
// the suite happens to run: with a live clock, a call accepted an hour ago lands in yesterday's
// bucket whenever the suite runs in the first hour of a UTC day, and the assertions fail for one hour
// out of every twenty-four.
const NOW_MS = 1_760_000_000_000;

function setup() {
  const ledger = new MemoryLedgerStore({ nowProvider: () => NOW_MS });
  const srv = createCallServer({
    nowProvider: () => NOW_MS,
    env: {
      NODE_ENV: 'test',
      LIVEKIT_URL: 'wss://livekit.test.invalid',
      LIVEKIT_API_KEY: 'lk_key',
      LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
      CALL_MINUTE_COINS: '10'
    },
    ledger
  });
  const eng = srv.callEngine;
  // The engine reads the wall clock for the daily and monthly buckets, so it is given a fixed one
  // through the server. If that wiring is removed, this assertion fails before any of the boundary
  // cases can pass by accident.
  assert.equal(eng.now(), NOW_MS, 'the engine reads the injected clock');
  const mk = (uid) => {
    const ensured = ledger._ensureUserSync({ uid });
    ensured.user.ageVerified = true;
    ensured.user.ageVerificationStatus = 'VERIFIED';
    ensured.wallet.pointsBalance = 100000;
  };
  return { ledger, srv, eng, mk, bal: (uid) => ledger._ensureUserSync({ uid }).wallet.pointsBalance };
}

function start(eng, caller, callee) {
  const started = eng.initiateCall({ callerId: caller, callerName: caller, calleeId: callee, calleeName: callee, callType: 'AUDIO' });
  eng.acceptCall({ callId: started.call.callId, calleeId: callee });
  return eng.calls.get(started.call.callId);
}

test('a claim at t=0 with no heartbeat ever is not a free call', async () => {
  const { srv, eng, mk, bal } = setup();
  mk('caller_silent'); mk('callee_silent');
  const call = start(eng, 'caller_silent', 'callee_silent');
  call.acceptedAt = eng.now() - 90000;
  eng.reportConnectionState({ callId: call.callId, actorId: 'caller_silent', state: 'RECONNECTING' });
  call.reconnectingStartedAt = call.acceptedAt;

  const before = bal('caller_silent');
  const billed = await srv.billActiveCallMinutes({ callId: call.callId });
  assert.equal(billed.charged, 1, 'ninety seconds is one charged minute, not zero');
  assert.equal(before - bal('caller_silent'), 10);

  const swept = await eng.sweepStaleCalls();
  const ended = swept.find((c) => c.callId === call.callId);
  assert.ok(ended, 'the window is force-ended');
  assert.equal(ended.failureReason, 'NEVER_JOINED', 'its own ending, so the log says nobody was ever seen');
  assert.equal(ended.connectedDurationSeconds, 90, 'and the recorded duration is the window it was open');
  assert.equal(ended.billedMinutes, 1);
});

test('three silent claims in a row cost three minutes, not nothing', async () => {
  const { srv, eng, mk, bal } = setup();
  mk('caller_repeat'); mk('callee_repeat');
  const before = bal('caller_repeat');
  for (let i = 0; i < 3; i += 1) {
    const call = start(eng, 'caller_repeat', 'callee_repeat');
    call.acceptedAt = eng.now() - 90000;
    eng.reportConnectionState({ callId: call.callId, actorId: 'caller_repeat', state: 'RECONNECTING' });
    call.reconnectingStartedAt = call.acceptedAt;
    const billed = await srv.billActiveCallMinutes({ callId: call.callId });
    assert.equal(billed.charged, 1, `run ${i + 1} is charged`);
    await eng.sweepStaleCalls();
  }
  assert.equal(before - bal('caller_repeat'), 30, 'three runs, three minutes');
});

test('the governor sees the window a silent claim was open for', async () => {
  const { srv, eng, mk } = setup();
  mk('caller_gov'); mk('callee_gov');
  const call = start(eng, 'caller_gov', 'callee_gov');
  call.acceptedAt = eng.now() - 90000;
  eng.reportConnectionState({ callId: call.callId, actorId: 'caller_gov', state: 'RECONNECTING' });
  call.reconnectingStartedAt = call.acceptedAt;
  await srv.billActiveCallMinutes({ callId: call.callId });
  await eng.sweepStaleCalls();

  const stats = eng._computeUsageStats(eng.now());
  assert.ok((stats.userDailyMinutes.get('caller_gov') || 0) >= 1, 'the daily limit counts it');
});

test('an ordinary call with heartbeats is billed the same as before', async () => {
  const { srv, eng, mk, bal } = setup();
  mk('caller_normal'); mk('callee_normal');
  const call = start(eng, 'caller_normal', 'callee_normal');
  call.acceptedAt = eng.now() - 125000;
  eng.noteServerObservation({ callId: call.callId, uid: 'caller_normal', atMs: call.acceptedAt, source: 'heartbeat' });
  eng.noteServerObservation({ callId: call.callId, uid: 'callee_normal', atMs: call.acceptedAt, source: 'heartbeat' });
  eng.noteServerObservation({ callId: call.callId, uid: 'caller_normal', atMs: eng.now() - 2000, source: 'heartbeat' });

  const before = bal('caller_normal');
  const billed = await srv.billActiveCallMinutes({ callId: call.callId });
  assert.equal(billed.charged, 2, 'two minutes of talk');
  assert.equal(before - bal('caller_normal'), 20);
});
