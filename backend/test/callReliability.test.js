import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import {
  CALL_RELIABILITY_FLAGS,
  defaultCallReliabilityConfig,
  flagEnvName,
  resolveCallReliabilityConfig
} from '../src/callReliability.js';

function startServer(extraEnv = {}) {
  const env = {
    LIVEKIT_URL: 'wss://test.livekit.local',
    LIVEKIT_API_KEY: 'lk_test_key',
    LIVEKIT_API_SECRET: 'lk-test',
    ...extraEnv
  };
  const { server } = createCallServer({
    env,
    tokenVerifier: async () => null,
    firebaseAdminBridge: { getDocument: async () => ({ exists: false, fields: {} }), setDocument: async () => ({ ok: true }) }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

test('every call-reliability flag is off unless the environment turns it on, except the billing rule', () => {
  const config = resolveCallReliabilityConfig({});
  for (const flag of Object.keys(CALL_RELIABILITY_FLAGS)) {
    if (flag === 'honestConnected') continue;
    assert.equal(config.flags[flag], false, `${flag} must default to off`);
  }
  // honestConnected is the one flag that is a billing rule rather than a feature: a charge a client
  // can pause is not a charge, so it is on with nobody setting it.
  assert.equal(config.flags.honestConnected, true);
  assert.equal(
    resolveCallReliabilityConfig({ NODE_ENV: 'production' }).flags.honestConnected,
    true,
    'a production boot bills from server evidence without anyone setting a flag'
  );
  assert.equal(
    resolveCallReliabilityConfig({ NODE_ENV: 'production', [flagEnvName('honestConnected')]: 'false' }).flags.honestConnected,
    true,
    'production cannot opt back into believing the client'
  );
  assert.equal(
    resolveCallReliabilityConfig({ [flagEnvName('honestConnected')]: 'false' }).flags.honestConnected,
    false,
    'local work and harnesses may ask for the lenient clock'
  );
  assert.deepEqual(config.flags, defaultCallReliabilityConfig().flags);
});

test('a flag turns on from its own environment variable and nothing else changes', () => {
  const config = resolveCallReliabilityConfig({ [flagEnvName('graceHangup')]: 'true' });
  assert.equal(config.flags.graceHangup, true);
  assert.equal(config.flags.telemetry, false);
  assert.equal(config.grace.peerLeaveGraceMs, defaultCallReliabilityConfig().grace.peerLeaveGraceMs);
});

test('malformed flag values keep the safe default instead of turning a feature on', () => {
  const config = resolveCallReliabilityConfig({ [flagEnvName('telemetry')]: 'maybe' });
  assert.equal(config.flags.telemetry, false);
});

test('thresholds are clamped into the documented bounds', () => {
  const tooHigh = resolveCallReliabilityConfig({ CALL_PEER_LEAVE_GRACE_MS: '999999' });
  assert.equal(tooHigh.grace.peerLeaveGraceMs, 15000);

  const negative = resolveCallReliabilityConfig({ CALL_PEER_LEAVE_GRACE_MS: '-5000' });
  assert.equal(negative.grace.peerLeaveGraceMs, 0);

  const tinyHeartbeat = resolveCallReliabilityConfig({ CALL_HEARTBEAT_MS: '10' });
  assert.equal(tinyHeartbeat.death.heartbeatMs, 500);
});

test('an unusable threshold keeps its bundled default', () => {
  const config = resolveCallReliabilityConfig({ CALL_ICE_RESTART_TIMEOUT_MS: 'soon' });
  assert.equal(config.recovery.iceRestartTimeoutMs, defaultCallReliabilityConfig().recovery.iceRestartTimeoutMs);
});

test('every section the app reads is present and numeric', () => {
  const config = resolveCallReliabilityConfig({});
  const sections = ['grace', 'telemetry', 'stateMachine', 'recovery', 'death', 'turn', 'degrade', 'incoming'];
  for (const section of sections) {
    assert.equal(typeof config[section], 'object', `${section} missing`);
    for (const [key, value] of Object.entries(config[section])) {
      assert.equal(typeof value, 'number', `${section}.${key} must be a number`);
      assert.ok(Number.isFinite(value), `${section}.${key} must be finite`);
    }
  }
});

test('the config route is public and serves the resolved values', async () => {
  const s = await startServer({ CALL_RELIABILITY_GRACE_HANGUP: 'true', CALL_PEER_LEAVE_GRACE_MS: '4000' });
  try {
    const res = await fetch(`${s.baseUrl}/api/config/call-reliability`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.flags.graceHangup, true);
    assert.equal(body.flags.recoveryLadder, false);
    assert.equal(body.grace.peerLeaveGraceMs, 4000);
    assert.equal(body.version, 1);
  } finally {
    await s.close();
  }
});

test('the config route works with no environment at all, and turns on only the billing rule', async () => {
  const s = await startServer();
  try {
    const res = await fetch(`${s.baseUrl}/api/config/call-reliability`);
    assert.equal(res.status, 200);
    const body = await res.json();
    const on = Object.entries(body.flags).filter(([, value]) => value === true);
    assert.deepEqual(on, [['honestConnected', true]]);
  } finally {
    await s.close();
  }
});
