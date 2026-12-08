import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthoritativeCallEngine, CALL_STATUS, CALL_TYPES } from '../src/callEngine.js';

function createClock(startMs = 1_780_000_000_000) {
  let current = startMs;
  return {
    now: () => current,
    advanceSeconds: (sec) => {
      current += sec * 1000;
    }
  };
}

function createEngine(clock, overrides = {}) {
  return new AuthoritativeCallEngine({
    livekitUrl: 'wss://test.livekit.cloud',
    apiKey: 'lk_key_1',
    apiSecret: 'lk_secret_super_strong_test',
    coinsPerMinute: 5,
    nowProvider: clock.now,
    ...overrides
  });
}

function startAcceptedCall(engine, clock) {
  const initRes = engine.initiateCall({
    callerId: 'caller_1',
    callerName: 'المتصل',
    calleeId: 'callee_1',
    calleeName: 'المستقبل',
    callType: CALL_TYPES.AUDIO
  });
  engine.acceptCall({ callId: initRes.call.callId, calleeId: 'callee_1' });
  return initRes.call.callId;
}

test('no charge while dialing or before the first full minute', () => {
  const clock = createClock();
  const engine = createEngine(clock);

  const initRes = engine.initiateCall({
    callerId: 'caller_1',
    callerName: 'المتصل',
    calleeId: 'callee_1',
    calleeName: 'المستقبل',
    callType: CALL_TYPES.AUDIO
  });
  clock.advanceSeconds(90);
  assert.deepEqual(engine.tickBilling(), [], 'dialing must never bill');

  engine.acceptCall({ callId: initRes.call.callId, calleeId: 'callee_1' });
  clock.advanceSeconds(59);
  assert.deepEqual(engine.tickBilling(), [], 'partial minute must not bill');
});

test('charges the caller only, once per started minute', () => {
  const clock = createClock();
  const engine = createEngine(clock);
  const callId = startAcceptedCall(engine, clock);

  clock.advanceSeconds(60);
  const firstTick = engine.tickBilling();
  assert.equal(firstTick.length, 1);
  assert.equal(firstTick[0].callId, callId);
  assert.equal(firstTick[0].callerId, 'caller_1');
  assert.equal(firstTick[0].minuteIndex, 1);
  assert.equal(firstTick[0].amount, 5);
  assert.notEqual(firstTick[0].callerId, firstTick[0].calleeId);

  // Until the charge is confirmed the same minute is retried, never doubled.
  assert.deepEqual(engine.tickBilling(), firstTick);
  assert.equal(engine.confirmBilled(callId, 1), true);
  assert.deepEqual(engine.tickBilling(), []);

  clock.advanceSeconds(120);
  const catchUp = engine.tickBilling();
  assert.deepEqual(
    catchUp.map((charge) => charge.minuteIndex),
    [2, 3],
    'a missed sweep must bill every elapsed minute exactly once'
  );
});

test('reconnect gaps are excluded from billable time', () => {
  const clock = createClock();
  const engine = createEngine(clock);
  const callId = startAcceptedCall(engine, clock);
  // Both were in the room when it started: the meter starts when the room is real.
  engine.noteServerObservation({ callId, uid: 'caller_1', atMs: clock.now(), source: 'heartbeat' });
  engine.noteServerObservation({ callId, uid: 'callee_1', atMs: clock.now(), source: 'heartbeat' });

  clock.advanceSeconds(30);
  // The server saw the caller right up to the drop: a gap with no observation at all is not free
  // any more, so a fixture about the gap has to give the server something to measure from.
  engine.noteServerObservation({ callId, uid: 'caller_1', atMs: clock.now(), source: 'heartbeat' });
  engine.reportConnectionState({ callId, actorId: 'caller_1', state: 'RECONNECTING' });
  clock.advanceSeconds(120);
  engine.reportConnectionState({ callId, actorId: 'caller_1', state: 'CONNECTED' });

  assert.deepEqual(engine.tickBilling(), [], 'the reconnect gap is not billable');
  clock.advanceSeconds(30);
  const charges = engine.tickBilling();
  assert.equal(charges.length, 1);
  assert.equal(charges[0].minuteIndex, 1);
});

test('ended calls stop billing and coinsPerMinute 0 disables billing entirely', async () => {
  const clock = createClock();
  const engine = createEngine(clock);
  const callId = startAcceptedCall(engine, clock);
  clock.advanceSeconds(60);
  engine.confirmBilled(callId, 1);
  await engine.endCall({ callId, actorId: 'caller_1', finalStatus: CALL_STATUS.ENDED });
  clock.advanceSeconds(600);
  assert.deepEqual(engine.tickBilling(), []);

  const freeClock = createClock();
  const freeEngine = createEngine(freeClock, { coinsPerMinute: 0 });
  startAcceptedCall(freeEngine, freeClock);
  freeClock.advanceSeconds(300);
  assert.deepEqual(freeEngine.tickBilling(), []);
});
