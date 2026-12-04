import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthoritativeCallEngine, CALL_TYPES } from '../src/callEngine.js';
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
  for (let i = 0; i < 6; i++) start(engine, i);
});

test('flag on with no cap set admits everything', () => {
  const engine = makeEngine();
  engine.setAdmission({ enabled: true, maxConcurrentCalls: 0 });
  for (let i = 0; i < 6; i++) start(engine, i);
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
