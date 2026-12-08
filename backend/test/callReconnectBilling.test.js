// A reconnect is free for exactly as long as the server itself has no evidence a participant was
// there, and no longer. Before this, RECONNECTING was client-asserted and the meter skipped every
// status except ACTIVE, so a caller could post RECONNECTING to its own call and talk for free until
// the duration cap ended it - and with the cap off, forever. The honest reconnect path sends the
// same request as the forged one, so the fix cannot be "check the client"; it is that a client claim
// no longer moves the billing clock. What moves it is an authenticated heartbeat or a provider
// webhook, both of which the server sees for itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const MIN = 60000;

function setup(env = {}) {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000 });
  const srv = createCallServer({
    env: {
      NODE_ENV: 'test',
      LIVEKIT_URL: 'wss://livekit.test.invalid',
      LIVEKIT_API_KEY: 'lk_key',
      LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
      CALL_MINUTE_COINS: '10',
      ...env
    },
    ledger
  });
  const eng = srv.callEngine;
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

test('a client that says RECONNECTING while its heartbeat keeps arriving is still charged', async () => {
  const { srv, eng, mk, bal } = setup();
  mk('caller_hb'); mk('callee_hb');
  const call = start(eng, 'caller_hb', 'callee_hb');
  // 21 minutes, and a second of slack on the boundary. Both matter: the default call-duration cap is
  // 30 minutes, so a 31-minute fixture charges 30 and the assertion reads as a reconnect bug when it
  // is the cap doing its job; and the free window is measured in real milliseconds, so a fixture
  // sitting exactly on the minute charges one less whenever the clock ticks between the heartbeat
  // and the billing call. The claim, not the cap or the boundary, is what this test is about.
  call.acceptedAt = eng.now() - 21 * MIN - 1000;
  // The server keeps seeing this participant: this is the state a forged claim looks like from the
  // outside, and it is indistinguishable from a healthy call.
  eng.noteServerObservation({ callId: call.callId, uid: 'caller_hb', atMs: call.acceptedAt, source: 'heartbeat' });
  eng.noteServerObservation({ callId: call.callId, uid: 'caller_hb', atMs: eng.now(), source: 'heartbeat' });
  // Both were in the room from the start: the meter starts when the room is real.
  eng.noteServerObservation({ callId: call.callId, uid: 'callee_hb', atMs: call.acceptedAt, source: 'heartbeat' });
  eng.reportConnectionState({ callId: call.callId, actorId: 'caller_hb', state: 'RECONNECTING' });

  const before = bal('caller_hb');
  const result = await srv.billActiveCallMinutes({ callId: call.callId });
  assert.equal(result.charged, 21, '21 connected minutes are 21 charged minutes, whatever the state says');
  assert.equal(before - bal('caller_hb'), 210);
});

test('a real drop is billed up to the last thing the server saw, never up to the claim', async () => {
  const { srv, eng, mk } = setup();
  mk('caller_drop'); mk('callee_drop');
  const call = start(eng, 'caller_drop', 'callee_drop');
  call.acceptedAt = eng.now() - 10 * MIN;
  // Last evidence of presence was seven minutes in; the claim comes three minutes later, so the
  // three unobserved minutes are the only free ones.
    eng.noteServerObservation({ callId: call.callId, uid: 'caller_drop', atMs: call.acceptedAt, source: 'heartbeat' });
eng.noteServerObservation({ callId: call.callId, uid: 'caller_drop', atMs: call.acceptedAt + 7 * MIN, source: 'heartbeat' });
  // Both were in the room from the start: the meter starts when the room is real.
  eng.noteServerObservation({ callId: call.callId, uid: 'callee_drop', atMs: call.acceptedAt, source: 'heartbeat' });
  eng.reportConnectionState({ callId: call.callId, actorId: 'caller_drop', state: 'RECONNECTING' });

  const result = await srv.billActiveCallMinutes({ callId: call.callId });
  assert.equal(result.charged, 7, 'billed up to the last observation, not up to the claim');
});

test('the reconnecting state expires on its own, with the state machine flag off', async () => {
  const { srv, eng, mk } = setup();
  mk('caller_zombie'); mk('callee_zombie');
  const call = start(eng, 'caller_zombie', 'callee_zombie');
  call.acceptedAt = eng.now() - 20 * MIN;
    eng.noteServerObservation({ callId: call.callId, uid: 'caller_zombie', atMs: call.acceptedAt, source: 'heartbeat' });
eng.noteServerObservation({ callId: call.callId, uid: 'caller_zombie', atMs: call.acceptedAt + 2 * MIN, source: 'heartbeat' });
  // Both were in the room from the start: the meter starts when the room is real.
  eng.noteServerObservation({ callId: call.callId, uid: 'callee_zombie', atMs: call.acceptedAt, source: 'heartbeat' });
  eng.reportConnectionState({ callId: call.callId, actorId: 'caller_zombie', state: 'RECONNECTING' });
  assert.equal(eng.calls.get(call.callId).status, 'RECONNECTING');
  // The claim came in five minutes ago and nothing has been observed since.
  const staleClaimAt = eng.now() - 5 * MIN;
  eng.calls.get(call.callId).reconnectingStartedAt = staleClaimAt;

  // Nothing has been observed for far longer than the rejoin or zombie window.
  const swept = await eng.sweepStaleCalls();
  const ended = swept.find((c) => c.callId === call.callId);
  assert.ok(ended, 'the sweeper ends a reconnect nobody came back from');
  assert.equal(ended.failureReason, 'RECONNECT_EXPIRED');
  assert.equal(ended.status, 'ENDED');
  // Recorded as ending at the last observation, not at the sweep that noticed.
  assert.equal(ended.endedAt, call.acceptedAt + 2 * MIN);
  assert.equal(ended.connectedDurationSeconds, 120);
});

test('a reconnect gap cannot hold a call open past the duration cap', async () => {
  const { srv, eng, mk } = setup();
  mk('caller_cap'); mk('callee_cap');
  const call = start(eng, 'caller_cap', 'callee_cap');
  call.acceptedAt = eng.now() - 6 * 60 * MIN; // six hours
    eng.noteServerObservation({ callId: call.callId, uid: 'caller_cap', atMs: call.acceptedAt, source: 'heartbeat' });
eng.noteServerObservation({ callId: call.callId, uid: 'caller_cap', atMs: eng.now() - 1000, source: 'heartbeat' });
  // Both were in the room from the start: the meter starts when the room is real.
  eng.noteServerObservation({ callId: call.callId, uid: 'callee_cap', atMs: call.acceptedAt, source: 'heartbeat' });
  eng.reportConnectionState({ callId: call.callId, actorId: 'caller_cap', state: 'RECONNECTING' });

  const swept = await eng.sweepStaleCalls();
  const ended = swept.find((c) => c.callId === call.callId);
  assert.ok(ended, 'the cap still ends the call');
  assert.equal(ended.failureReason, 'MAX_DURATION_LIMIT');
  assert.ok(ended.connectedDurationSeconds <= 30 * 60, `recorded ${ended.connectedDurationSeconds}s, cap is 1800s`);
});

test('the lenient clock is still available to a harness, and only there', async () => {
  const { srv, eng, mk, bal } = setup();
  eng.setReconnectPolicy({ honestConnected: false });
  mk('caller_lenient'); mk('callee_lenient');
  const call = start(eng, 'caller_lenient', 'callee_lenient');
  call.acceptedAt = eng.now() - 31 * MIN;
  eng.noteServerObservation({ callId: call.callId, uid: 'caller_lenient', atMs: eng.now() - 5000 });
  eng.reportConnectionState({ callId: call.callId, actorId: 'caller_lenient', state: 'RECONNECTING' });

  const before = bal('caller_lenient');
  const result = await srv.billActiveCallMinutes({ callId: call.callId });
  assert.equal(result.charged, 0, 'lenient mode believes the claim, which is why production does not get it');
  assert.equal(bal('caller_lenient'), before);
});

test('an authenticated heartbeat is what the meter reads', async () => {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000 });
  const srv = createCallServer({
    env: {
      NODE_ENV: 'test',
      LIVEKIT_URL: 'wss://livekit.test.invalid',
      LIVEKIT_API_KEY: 'lk_key',
      LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
      CALL_MINUTE_COINS: '10'
    },
    ledger,
    tokenVerifier: async (token) => {
      const uid = token.startsWith('u:') ? token.slice(2) : null;
      return uid ? { uid, name: uid, email: `${uid}@example.com` } : null;
    }
  });
  const eng = srv.callEngine;
  const started = eng.initiateCall({ callerId: 'hb_caller', callerName: 'c', calleeId: 'hb_callee', calleeName: 'e', callType: 'AUDIO' });
  eng.acceptCall({ callId: started.call.callId, calleeId: 'hb_callee' });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${srv.server.address().port}`;
  try {
    const before = eng.calls.get(started.call.callId).lastServerObservationAt;
    assert.equal(before, null, 'nothing observed before the first heartbeat');
    const res = await fetch(`${base}/api/calls/${started.call.callId}/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer u:hb_caller' },
      body: '{}'
    });
    assert.equal(res.status, 200);
    const call = eng.calls.get(started.call.callId);
    assert.ok(call.lastServerObservationAt != null, 'the heartbeat is recorded as server evidence');
    assert.equal(call.lastServerObservationSource, 'heartbeat');
    assert.ok(call.observedAtByUid.hb_caller != null);
  } finally {
    await new Promise((r) => srv.server.close(r));
  }
});
