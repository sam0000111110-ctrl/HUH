import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthoritativeCallEngine, CALL_TYPES, CALL_STATUS } from '../src/callEngine.js';
import { defaultCallReliabilityConfig, resolveCallReliabilityConfig } from '../src/callReliability.js';

function makeEngine() {
  return new AuthoritativeCallEngine({
    livekitUrl: 'wss://test.livekit.local',
    apiKey: 'lk_key',
    apiSecret: 'lk_secret_super_strong_test',
    roomCloser: async () => ({ ok: true }),
    nowProvider: () => 1_780_000_000_000
  });
}

function start(engine, n) {
  return engine.initiateCall({ callerId: `a${n}`, callerName: 'a', calleeId: `b${n}`, calleeName: 'b', callType: CALL_TYPES.AUDIO });
}

test('admission control is off by default and changes nothing', () => {
  const config = defaultCallReliabilityConfig();
  assert.equal(config.flags.admissionControl, false);
  assert.equal(config.admission.maxConcurrentCalls, 0);
  const engine = makeEngine();
  const started = [];
  for (let i = 0; i < 6; i++) started.push(start(engine, i));
  // "Changes nothing" is a claim about six calls that were all admitted, so the six have to be
  // counted. What the count buys is a named failure, not a new guard: with
  // `this.calls.set(callId, record)` removed from `callEngine.js` this test fails either way, but
  // without the count it fails on a TypeError reading `.status` of a record that was never stored,
  // and with it, it fails on `calls.size === 6` and says what broke.
  assert.equal(engine.calls.size, 6);
  for (const { call } of started) {
    assert.equal(engine.calls.get(call.callId).status, CALL_STATUS.DIALING);
  }
});

test('flag on with no cap set admits everything', () => {
  const engine = makeEngine();
  engine.setAdmission({ enabled: true, maxConcurrentCalls: 0 });
  const started = [];
  for (let i = 0; i < 6; i++) started.push(start(engine, i));
  // A cap of 0 means "no cap", not "a cap of zero": with the flag on and no cap, all six calls are
  // admitted and all six are in progress. The count names the failure rather than adding a guard:
  // with `this.calls.set(callId, record)` removed from `callEngine.js`, the in-progress count below
  // already fails, and `calls.size === 6` fails beside it with the number to look at.
  assert.equal(engine.calls.size, 6);
  assert.equal(engine._inProgressCallCount(), 6);
  for (const { call } of started) {
    assert.equal(engine.calls.get(call.callId).status, CALL_STATUS.DIALING);
  }
});

test('at the cap a new call is refused fast and nothing is created', () => {
  const engine = makeEngine();
  engine.setAdmission({ enabled: true, maxConcurrentCalls: 2 });
  start(engine, 1);
  start(engine, 2);
  const before = engine.calls.size;
  assert.throws(() => start(engine, 3), (err) => err.code === 'SERVER_OVERLOAD' && err.statusCode === 503);
  assert.equal(engine.calls.size, before);
});

test('calls already running are not touched by the cap', () => {
  const engine = makeEngine();
  engine.setAdmission({ enabled: true, maxConcurrentCalls: 1 });
  const first = start(engine, 1).call;
  assert.throws(() => start(engine, 2));
  assert.equal(engine.calls.get(first.callId).status, first.status);
});

test('the cap comes from CALL_MAX_CONCURRENT_CALLS and is clamped', () => {
  const on = resolveCallReliabilityConfig({ CALL_RELIABILITY_ADMISSION_CONTROL: 'true', CALL_MAX_CONCURRENT_CALLS: '40' });
  assert.equal(on.flags.admissionControl, true);
  assert.equal(on.admission.maxConcurrentCalls, 40);
  assert.equal(resolveCallReliabilityConfig({ CALL_MAX_CONCURRENT_CALLS: '-5' }).admission.maxConcurrentCalls, 0);
});

test('one outgoing call per account: a second ring is refused with a clear reason, the first untouched', () => {
  const engine = makeEngine();
  const first = engine.initiateCall({ callerId: 'caller1', calleeId: 'b1', callType: CALL_TYPES.AUDIO }).call;
  assert.throws(
    () => engine.initiateCall({ callerId: 'caller1', calleeId: 'b2', callType: CALL_TYPES.AUDIO }),
    (err) => err.code === 'CALL_ALREADY_IN_PROGRESS' && err.statusCode === 409 && /مكالمة/.test(err.message)
  );
  assert.equal(engine.calls.size, 1);
  assert.equal(engine.calls.get(first.callId).status, first.status);
  // Another account is unaffected.
  engine.initiateCall({ callerId: 'caller2', calleeId: 'b3', callType: CALL_TYPES.AUDIO });
  assert.equal(engine.calls.size, 2);
});

test('once the first call ends, the same account can start another', () => {
  const engine = makeEngine();
  const first = engine.initiateCall({ callerId: 'caller1', calleeId: 'b1', callType: CALL_TYPES.AUDIO }).call;
  engine.calls.get(first.callId).status = CALL_STATUS.ENDED;
  const second = engine.initiateCall({ callerId: 'caller1', calleeId: 'b2', callType: CALL_TYPES.AUDIO }).call;
  assert.equal(second.status, CALL_STATUS.DIALING);
});

test('the outgoing limit is configurable and defaults to 1', () => {
  assert.equal(defaultCallReliabilityConfig().admission.maxOutgoingPerUser, 1);
  assert.equal(resolveCallReliabilityConfig({ CALL_MAX_OUTGOING_PER_USER: '2' }).admission.maxOutgoingPerUser, 2);
  assert.equal(resolveCallReliabilityConfig({ CALL_MAX_OUTGOING_PER_USER: '0' }).admission.maxOutgoingPerUser, 1);
  const engine = makeEngine();
  engine.setOutgoingLimit({ maxOutgoingPerUser: 2 });
  engine.initiateCall({ callerId: 'caller1', calleeId: 'b1', callType: CALL_TYPES.AUDIO });
  engine.initiateCall({ callerId: 'caller1', calleeId: 'b2', callType: CALL_TYPES.AUDIO });
  assert.throws(() => engine.initiateCall({ callerId: 'caller1', calleeId: 'b3', callType: CALL_TYPES.AUDIO }));
});
