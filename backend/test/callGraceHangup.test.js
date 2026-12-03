import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthoritativeCallEngine, CALL_STATUS, CALL_TYPES } from '../src/callEngine.js';

function createEngine(startMs = 1_780_000_000_000) {
  let current = startMs;
  const engine = new AuthoritativeCallEngine({
    livekitUrl: 'wss://test.livekit.local',
    apiKey: 'lk_key',
    apiSecret: 'lk_secret_super_strong_test',
    roomCloser: async () => ({ ok: true }),
    nowProvider: () => current
  });
  return {
    engine,
    advance(ms) {
      current += ms;
    }
  };
}

function startedCall(engine) {
  const initiated = engine.initiateCall({
    callerId: 'user_a',
    callerName: 'أحمد',
    calleeId: 'user_b',
    calleeName: 'سارة',
    callType: CALL_TYPES.AUDIO
  });
  engine.acceptCall({ callId: initiated.call.callId, calleeId: 'user_b' });
  return initiated.call;
}

test('a leave is recorded, not acted on, when the grace window is enabled', () => {
  const { engine } = createEngine();
  const call = startedCall(engine);

  const marked = engine.markPendingPeerLeave({ callId: call.callId });

  assert.equal(marked.pendingPeerLeaveAt !== null, true);
  // The call is still alive: nothing about a leave alone may end it.
  assert.equal(engine.calls.get(call.callId).status, CALL_STATUS.ACTIVE);
  assert.equal(engine.calls.get(call.callId).endedAt, null);
});

test('the sweeper keeps the call while the peer is still inside the grace window', async () => {
  const { engine, advance } = createEngine();
  const call = startedCall(engine);

  engine.markPendingPeerLeave({ callId: call.callId });
  advance(4_000);

  const closed = await engine.sweepStaleCalls({ peerLeaveGraceMs: 10_000 });

  assert.deepEqual(closed, []);
  assert.equal(engine.calls.get(call.callId).status, CALL_STATUS.ACTIVE);
});

test('the sweeper ends the call once the grace window has passed, with a reason', async () => {
  const { engine, advance } = createEngine();
  const call = startedCall(engine);

  engine.markPendingPeerLeave({ callId: call.callId });
  advance(11_000);

  const closed = await engine.sweepStaleCalls({ peerLeaveGraceMs: 10_000 });

  assert.equal(closed.length, 1);
  assert.equal(closed[0].status, CALL_STATUS.ENDED);
  assert.equal(closed[0].failureReason, 'PEER_LEFT_TIMEOUT');
});

test('a peer who comes back clears the pending leave and the call survives', async () => {
  const { engine, advance } = createEngine();
  const call = startedCall(engine);

  engine.markPendingPeerLeave({ callId: call.callId });
  engine.clearPendingPeerLeave({ callId: call.callId });
  advance(30_000);

  const closed = await engine.sweepStaleCalls({ peerLeaveGraceMs: 10_000 });

  assert.deepEqual(closed, []);
  assert.equal(engine.calls.get(call.callId).status, CALL_STATUS.ACTIVE);
});

test('with the grace window off nothing is swept for a pending leave', async () => {
  const { engine, advance } = createEngine();
  const call = startedCall(engine);

  engine.markPendingPeerLeave({ callId: call.callId });
  advance(60_000);

  const closed = await engine.sweepStaleCalls();

  assert.deepEqual(closed, []);
  assert.equal(engine.calls.get(call.callId).status, CALL_STATUS.ACTIVE);
});

test('a pending leave never touches an already ended call', async () => {
  const { engine } = createEngine();
  const call = startedCall(engine);
  await engine.endCall({ callId: call.callId, actorId: 'user_a' });

  assert.equal(engine.markPendingPeerLeave({ callId: call.callId }), null);
  assert.equal(engine.clearPendingPeerLeave({ callId: call.callId }), null);
});
