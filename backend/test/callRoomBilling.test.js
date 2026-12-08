// The meter starts when the room is real. Before this, acceptedAt was the callee's tap on accept,
// so a caller paid 50 coins for a call nobody ever joined: the harness in the probe has no LiveKit
// at all and still billed five minutes. The room is real when the server has seen both participants
// in it, from the authenticated heartbeat or a provider webhook, and that is when the clock starts.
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

test('an accept with nobody in the room costs the caller nothing', async () => {
  const { srv, eng, mk, bal } = setup();
  mk('caller_alone'); mk('callee_alone');
  const call = start(eng, 'caller_alone', 'callee_alone');
  call.acceptedAt = eng.now() - 5 * MIN;
  // The caller's client is in the room and beating; the callee accepted and never joined.
  eng.noteServerObservation({ callId: call.callId, uid: 'caller_alone', atMs: call.acceptedAt, source: 'heartbeat' });

  const before = bal('caller_alone');
  const result = await srv.billActiveCallMinutes({ callId: call.callId });
  assert.equal(result.charged, 0, 'a room with one person in it is not a call');
  assert.equal(bal('caller_alone'), before);

  const ended = await eng.endCall({ callId: call.callId, actorId: 'caller_alone', finalStatus: 'ENDED' });
  assert.equal(ended.call.connectedDurationSeconds, 0);
});

test('a call where both were seen is billed from the moment the second one arrived', async () => {
  const { srv, eng, mk, bal } = setup();
  mk('caller_room'); mk('callee_room');
  const call = start(eng, 'caller_room', 'callee_room');
  call.acceptedAt = eng.now() - 5 * MIN;
  eng.noteServerObservation({ callId: call.callId, uid: 'caller_room', atMs: call.acceptedAt, source: 'heartbeat' });
  eng.noteServerObservation({ callId: call.callId, uid: 'callee_room', atMs: call.acceptedAt + 2 * MIN, source: 'livekit_webhook:participant_joined' });

  const before = bal('caller_room');
  const result = await srv.billActiveCallMinutes({ callId: call.callId });
  assert.equal(result.charged, 3, 'five minutes after accept, three of them with both people in the room');
  assert.equal(before - bal('caller_room'), 30);
});

test('both present from the start bills the whole call', async () => {
  const { srv, eng, mk } = setup();
  mk('caller_full'); mk('callee_full');
  const call = start(eng, 'caller_full', 'callee_full');
  call.acceptedAt = eng.now() - 5 * MIN;
  eng.noteServerObservation({ callId: call.callId, uid: 'caller_full', atMs: call.acceptedAt });
  eng.noteServerObservation({ callId: call.callId, uid: 'callee_full', atMs: call.acceptedAt });
  const result = await srv.billActiveCallMinutes({ callId: call.callId });
  assert.equal(result.charged, 5);
});

test('a call with no observation at all bills from acceptedAt, which is the deliberate fallback', async () => {
  const { srv, eng, mk } = setup();
  mk('caller_blind'); mk('callee_blind');
  const call = start(eng, 'caller_blind', 'callee_blind');
  call.acceptedAt = eng.now() - 5 * MIN;
  // No heartbeat and no webhook reached this server. Billing the caller is the safer direction: a
  // restart or a missed webhook may overcharge by minutes, it cannot hand out a free call.
  const result = await srv.billActiveCallMinutes({ callId: call.callId });
  assert.equal(result.charged, 5);
});

test('a room the callee is in is billed even if the payer never heartbeats', async () => {
  const { srv, eng, mk, bal } = setup();
  mk('caller_silent'); mk('callee_seen');
  const call = start(eng, 'caller_silent', 'callee_seen');
  call.acceptedAt = eng.now() - 10 * MIN;
  // Only the callee is ever seen, by the provider's own webhook. The payer's heartbeat is the app's
  // own timer: a client that never posts it must not make the call free, or more evidence from the
  // server would mean a smaller bill.
  eng.noteServerObservation({ callId: call.callId, uid: 'callee_seen', atMs: call.acceptedAt, source: 'webhook' });

  const before = bal('caller_silent');
  const r = await srv.billActiveCallMinutes({ callId: call.callId });
  assert.equal(r.charged, 10, 'ten minutes of talk in a room the callee was in');
  assert.equal(before - bal('caller_silent'), 100);
});

test('a callee seen late starts the payer clock when the callee arrived', async () => {
  const { srv, eng, mk, bal } = setup();
  mk('caller_late'); mk('callee_late');
  const call = start(eng, 'caller_late', 'callee_late');
  call.acceptedAt = eng.now() - 10 * MIN;
  eng.noteServerObservation({ callId: call.callId, uid: 'callee_late', atMs: call.acceptedAt + 3 * MIN, source: 'webhook' });

  const before = bal('caller_late');
  const r = await srv.billActiveCallMinutes({ callId: call.callId });
  assert.equal(r.charged, 7, 'the three minutes before the callee appeared are not billed');
  assert.equal(before - bal('caller_late'), 70);
});
