import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AuthoritativeCallEngine,
  CALL_STATUS,
  CALL_TYPES,
  CALL_DURATION_ZERO_MEANS_DEFAULT_CAP,
  CALL_DURATION_ZERO_MEANS_UNLIMITED,
  UNCAPPED_TOKEN_TTL_SECONDS,
  resolveCallDurationLimit
} from '../src/callEngine.js';

const START_MS = 1_780_000_000_000;

function createEngine({ maxCallDurationMinutes, zeroDurationMeans = CALL_DURATION_ZERO_MEANS_UNLIMITED } = {}) {
  let current = START_MS;
  const engine = new AuthoritativeCallEngine({
    livekitUrl: 'wss://test.livekit.local',
    apiKey: 'lk_key',
    apiSecret: 'lk_secret_super_strong_test',
    roomCloser: async () => ({ ok: true }),
    nowProvider: () => current,
    zeroDurationMeans,
    initialState: maxCallDurationMinutes === undefined
      ? null
      : { config: { maxCallDurationMinutes } }
  });
  return {
    engine,
    now: () => current,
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
  return { call: initiated.call, initiated };
}

test('0 means no cap: the sweep leaves an accepted call alone however long it runs', async () => {
  const { engine, advance } = createEngine({ maxCallDurationMinutes: 0 });
  const { call } = startedCall(engine);

  advance(5 * 60 * 60 * 1000);
  const closed = await engine.sweepStaleCalls();

  assert.deepEqual(closed, [], 'an uncapped call is never closed by the duration sweep');
  assert.equal(engine.calls.get(call.callId).status, CALL_STATUS.ACTIVE);
});

test('0 means no cap: the participant token does not expire two minutes into the call', () => {
  const { engine, now } = createEngine({ maxCallDurationMinutes: 0 });
  const { initiated } = startedCall(engine);

  // The token is what the room honours. A 120-second token would end the call at two minutes,
  // which is a cap of two minutes wearing the label "no cap".
  assert.ok(
    initiated.expiresAtMs - now() >= UNCAPPED_TOKEN_TTL_SECONDS * 1000 - 1000,
    `token should live ${UNCAPPED_TOKEN_TTL_SECONDS}s, got ${(initiated.expiresAtMs - now()) / 1000}s`
  );
  assert.equal(initiated.maxDurationSeconds, 0, 'the app reads 0 as no limit');
});

test('0 means no cap: a long call is charged for its whole length, not truncated', async () => {
  const { engine, advance } = createEngine({ maxCallDurationMinutes: 0 });
  const { call } = startedCall(engine);

  advance(3 * 60 * 60 * 1000);
  const ended = await engine.endCall({ callId: call.callId, actorId: 'user_a' });

  assert.equal(ended.call.connectedDurationSeconds, 3 * 60 * 60);
  assert.equal(ended.call.status, CALL_STATUS.ENDED);
});

test('CALL_DURATION_ZERO_MEANS=default keeps the old safety reading: 0 falls back to the default cap', async () => {
  const { engine, advance } = createEngine({
    maxCallDurationMinutes: 0,
    zeroDurationMeans: CALL_DURATION_ZERO_MEANS_DEFAULT_CAP
  });
  const { call, initiated } = startedCall(engine);

  assert.equal(initiated.maxDurationSeconds, 30 * 60, 'the default cap is what the app is told');
  assert.ok(initiated.expiresAtMs - START_MS >= 30 * 60 * 1000, 'the token outlives the default cap');

  advance(29 * 60 * 1000);
  assert.deepEqual(await engine.sweepStaleCalls(), [], 'under the default cap a 29-minute call stays open');

  advance(2 * 60 * 1000);
  const closed = await engine.sweepStaleCalls();
  assert.equal(closed.length, 1);
  assert.equal(closed[0].failureReason, 'MAX_DURATION_LIMIT');
  assert.equal(engine.calls.get(call.callId).status, CALL_STATUS.ENDED);
});

test('a positive cap is unchanged: 45 minutes ends the call and the token lives a minute longer', async () => {
  const { engine, advance } = createEngine({ maxCallDurationMinutes: 45 });
  const { call, initiated } = startedCall(engine);

  assert.equal(initiated.maxDurationSeconds, 45 * 60);
  assert.ok(initiated.expiresAtMs - START_MS >= 45 * 60 * 1000 + 60 * 1000 - 1000);

  advance(44 * 60 * 1000);
  assert.deepEqual(await engine.sweepStaleCalls(), []);
  advance(2 * 60 * 1000);
  const closed = await engine.sweepStaleCalls();
  assert.equal(closed.length, 1);
  assert.equal(closed[0].failureReason, 'MAX_DURATION_LIMIT');
  assert.equal(engine.calls.get(call.callId).status, CALL_STATUS.ENDED);
});

test('a negative or unparseable setting falls back to the default cap instead of removing the bound', async () => {
  assert.deepEqual(
    resolveCallDurationLimit(-5),
    { enabled: true, minutes: 30, ms: 30 * 60 * 1000 },
    'a bad number must never be the thing that removes the cap'
  );
  assert.deepEqual(resolveCallDurationLimit('not a number'), { enabled: true, minutes: 30, ms: 30 * 60 * 1000 });

  const { engine, advance } = createEngine({ maxCallDurationMinutes: -5 });
  startedCall(engine);
  advance(31 * 60 * 1000);
  const closed = await engine.sweepStaleCalls();
  assert.equal(closed.length, 1, 'the default cap still applies');
  assert.equal(closed[0].failureReason, 'MAX_DURATION_LIMIT');
});

test('the zero reading is decided in one place, and the default is no cap', () => {
  assert.deepEqual(resolveCallDurationLimit(0), { enabled: false, minutes: 0, ms: null });
  assert.deepEqual(
    resolveCallDurationLimit(0, { zeroMeans: CALL_DURATION_ZERO_MEANS_DEFAULT_CAP }),
    { enabled: true, minutes: 30, ms: 30 * 60 * 1000 }
  );
});
