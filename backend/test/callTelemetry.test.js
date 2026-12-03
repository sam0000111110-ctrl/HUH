import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CALL_END_REASON,
  CallTelemetryStore,
  classifyEndReason,
  computeSetupDurations,
  detectOneWayAudio,
  median,
  mosBand
} from '../src/callTelemetry.js';
import { defaultCallReliabilityConfig } from '../src/callReliability.js';

function enabledConfig() {
  const config = defaultCallReliabilityConfig();
  config.flags.telemetry = true;
  return config;
}

test('telemetry records nothing while the flag is off', () => {
  const store = new CallTelemetryStore({ config: defaultCallReliabilityConfig() });
  assert.equal(store.enabled, false);
  assert.equal(store.startCall({ callId: 'c1' }), null);
  assert.equal(store.markEvent('c1', 'ring_sent', 1000), false);
  assert.equal(store.addSample('c1', { atMs: 1000, mos: 2 }), null);
  assert.equal(store.finishCall('c1', { status: 'ENDED' }), null);
  assert.equal(store.summary().calls, 0);
});

test('a call gets a timeline, setup durations and a reason', () => {
  let now = 1_000_000;
  const store = new CallTelemetryStore({ config: enabledConfig(), now: () => now });
  store.startCall({ callId: 'c1', callerId: 'u1', calleeId: 'u2', callType: 'AUDIO' });
  store.markEvent('c1', 'ring_sent', now);
  store.markEvent('c1', 'ring_acked', now + 400);
  store.markEvent('c1', 'accepted', now + 3000);
  store.markEvent('c1', 'joined', now + 4500);
  store.markEvent('c1', 'first_media', now + 5200);
  const snapshot = store.finishCall('c1', { status: 'ENDED', endedAtMs: now + 60_000 });
  assert.equal(snapshot.reason, CALL_END_REASON.NORMAL);
  assert.equal(snapshot.durationMs, 60_000);
  assert.equal(snapshot.setup.ringToAckMs, 400);
  assert.equal(snapshot.setup.ringToAnswerMs, 3000);
  assert.equal(snapshot.setup.answerToJoinMs, 1500);
  assert.equal(snapshot.setup.joinToFirstMediaMs, 700);
});

test('the first occurrence of a timeline event wins', () => {
  const store = new CallTelemetryStore({ config: enabledConfig(), now: () => 5000 });
  store.startCall({ callId: 'c1' });
  assert.equal(store.markEvent('c1', 'ring_sent', 1000), true);
  assert.equal(store.markEvent('c1', 'ring_sent', 2000), false);
  assert.equal(store.snapshot('c1').timeline.ring_sent, 1000);
  assert.equal(store.markEvent('c1', 'not_an_event', 3000), false);
});

test('MOS changes band only after the new band holds for the hysteresis window', () => {
  const config = enabledConfig();
  config.telemetry.mosHysteresisMs = 4000;
  const store = new CallTelemetryStore({ config, now: () => 0 });
  store.startCall({ callId: 'c1' });
  assert.equal(store.addSample('c1', { atMs: 1000, mos: 4.5 }).mosBand, 'good');
  // One bad sample is not enough to move the reported band.
  assert.equal(store.addSample('c1', { atMs: 2000, mos: 2.1 }).mosBand, 'good');
  // Still inside the window.
  assert.equal(store.addSample('c1', { atMs: 5000, mos: 2.0 }).mosBand, 'good');
  // Now the poor band has held long enough.
  assert.equal(store.addSample('c1', { atMs: 6100, mos: 2.0 }).mosBand, 'poor');
  // A single good sample flips it back only after the window again.
  assert.equal(store.addSample('c1', { atMs: 7000, mos: 4.4 }).mosBand, 'poor');
  assert.equal(store.addSample('c1', { atMs: 11_200, mos: 4.4 }).mosBand, 'good');
});

test('one-way audio is detected from byte counters inside the window', () => {
  const windowMs = 6000;
  const silentInbound = [
    { atMs: 0, audioOutBytes: 0, audioInBytes: 0 },
    { atMs: 3500, audioOutBytes: 9000, audioInBytes: 0 },
    { atMs: 7000, audioOutBytes: 18_000, audioInBytes: 0 }
  ];
  assert.equal(detectOneWayAudio(silentInbound, windowMs).kind, 'no-inbound');
  const twoWay = [
    { atMs: 0, audioOutBytes: 0, audioInBytes: 0 },
    { atMs: 3500, audioOutBytes: 9000, audioInBytes: 8000 },
    { atMs: 7000, audioOutBytes: 18_000, audioInBytes: 16_000 }
  ];
  assert.equal(detectOneWayAudio(twoWay, windowMs).kind, 'two-way');
  const nothing = [
    { atMs: 0, audioOutBytes: 0, audioInBytes: 0 },
    { atMs: 7000, audioOutBytes: 0, audioInBytes: 0 }
  ];
  assert.equal(detectOneWayAudio(nothing, windowMs).kind, 'no-media');
  // Too short a span is 'unknown', not a false alarm.
  const shortSpan = [
    { atMs: 0, audioOutBytes: 0, audioInBytes: 0 },
    { atMs: 1000, audioOutBytes: 5000, audioInBytes: 0 }
  ];
  assert.equal(detectOneWayAudio(shortSpan, windowMs).kind, 'unknown');
});

test('one-way audio also works from audio levels when there are no byte counters', () => {
  const store = new CallTelemetryStore({ config: enabledConfig(), now: () => 0 });
  store.startCall({ callId: 'c1' });
  store.addSample('c1', { atMs: 0, audioInLevel: 0, audioOutLevel: 0 });
  store.addSample('c1', { atMs: 3500, audioInLevel: 0, audioOutLevel: 0.4 });
  const last = store.addSample('c1', { atMs: 7000, audioInLevel: 0, audioOutLevel: 0.5 });
  assert.equal(last.oneWay.kind, 'no-inbound');
  const twoWayStore = new CallTelemetryStore({ config: enabledConfig(), now: () => 0 });
  twoWayStore.startCall({ callId: 'c2' });
  twoWayStore.addSample('c2', { atMs: 0, audioInLevel: 0, audioOutLevel: 0 });
  twoWayStore.addSample('c2', { atMs: 3500, audioInLevel: 0.3, audioOutLevel: 0.4 });
  const twoWay = twoWayStore.addSample('c2', { atMs: 7000, audioInLevel: 0.2, audioOutLevel: 0.5 });
  assert.equal(twoWay.oneWay.kind, 'two-way');
});

test('samples and calls stay bounded', () => {
  const store = new CallTelemetryStore({ config: enabledConfig(), now: () => 0, maxSamplesPerCall: 3, maxCalls: 2 });
  store.startCall({ callId: 'c1' });
  for (let i = 0; i < 10; i += 1) store.addSample('c1', { atMs: i * 1000, mos: 4 });
  assert.equal(store.snapshot('c1').sampleCount, 3);
  store.startCall({ callId: 'c2' });
  store.startCall({ callId: 'c3' });
  assert.equal(store.calls.size, 2);
  assert.equal(store.snapshot('c1'), null);
});

test('the summary counts reasons, setup medians and quality, and raises alerts', () => {
  const config = enabledConfig();
  const store = new CallTelemetryStore({ config, now: () => 10 * 60 * 60 * 1000 });
  const at = 10 * 60 * 60 * 1000;
  for (let i = 0; i < 4; i += 1) {
    const callId = `c${i}`;
    store.startCall({ callId, atMs: at - 60_000 });
    store.markEvent(callId, 'ring_sent', at - 60_000);
    store.markEvent(callId, 'accepted', at - 57_000);
    store.markEvent(callId, 'joined', at - 55_000);
    store.addSample(callId, { atMs: at - 50_000, mos: 1.8, audioOutBytes: 0, audioInBytes: 0 });
    store.addSample(callId, { atMs: at - 43_000, mos: 1.8, audioOutBytes: 9000, audioInBytes: 0 });
    store.finishCall(callId, { status: i % 2 === 0 ? 'ENDED' : 'CANCELLED', endedAtMs: at - 40_000 });
  }
  const summary = store.summary({ hours: 24, atMs: at });
  assert.equal(summary.enabled, true);
  assert.equal(summary.calls, 4);
  assert.equal(summary.endedCalls, 4);
  assert.equal(summary.byReason[CALL_END_REASON.NORMAL], 2);
  assert.equal(summary.byReason[CALL_END_REASON.CALLER_CANCELLED], 2);
  assert.equal(summary.setup.ringToAnswerMs, 3000);
  assert.equal(summary.setup.answerToJoinMs, 2000);
  assert.equal(summary.quality.oneWayAudioCalls, 4);
  assert.ok(summary.alerts.some((a) => a.code === 'CALL_ONE_WAY_AUDIO'));
  assert.ok(!summary.alerts.some((a) => a.code === 'CALL_QUALITY_POOR_RATE'), 'fewer than 20 samples never alerts');
});

test('prune drops records older than the retention window', () => {
  const config = enabledConfig();
  config.telemetry.retentionDays = 1;
  const day = 24 * 60 * 60 * 1000;
  const store = new CallTelemetryStore({ config, now: () => 3 * day });
  store.startCall({ callId: 'old', atMs: 0 });
  store.finishCall('old', { status: 'ENDED', endedAtMs: 1000 });
  store.startCall({ callId: 'fresh', atMs: 3 * day });
  assert.equal(store.prune(3 * day), 1);
  assert.equal(store.snapshot('old'), null);
  assert.ok(store.snapshot('fresh'));
});

test('reason codes map from the call record', () => {
  assert.equal(classifyEndReason({ status: 'CANCELLED' }), CALL_END_REASON.CALLER_CANCELLED);
  assert.equal(classifyEndReason({ status: 'REJECTED' }), CALL_END_REASON.CALLEE_DECLINED);
  assert.equal(classifyEndReason({ status: 'MISSED' }), CALL_END_REASON.CALLEE_TIMEOUT);
  assert.equal(classifyEndReason({ status: 'BLOCKED_BUDGET' }), CALL_END_REASON.BUDGET_BLOCKED);
  assert.equal(classifyEndReason({ status: 'FAILED' }), CALL_END_REASON.SERVER_ERROR);
  assert.equal(classifyEndReason({ status: 'ENDED', peerLeft: true, endedByPeer: true }), CALL_END_REASON.PEER_LEFT);
  assert.equal(classifyEndReason({ status: 'ENDED' }), CALL_END_REASON.NORMAL);
  assert.equal(classifyEndReason({ status: 'WHATEVER' }), CALL_END_REASON.UNKNOWN);
  assert.equal(classifyEndReason({ status: 'ENDED', endReason: 'NETWORK_LOSS' }), CALL_END_REASON.NETWORK_LOSS);
});

test('helpers are total: no throw on junk input', () => {
  assert.equal(median([]), null);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(mosBand('nope'), 'unknown');
  assert.equal(mosBand(-1), 'unknown');
  assert.deepEqual(computeSetupDurations({}), {
    ringToAckMs: null,
    ringToAnswerMs: null,
    answerToJoinMs: null,
    joinToFirstMediaMs: null
  });
  assert.equal(detectOneWayAudio(null, 6000).kind, 'unknown');
  const store = new CallTelemetryStore({ config: enabledConfig() });
  assert.equal(store.addSample('missing', { mos: 4 }), null);
  assert.equal(store.markEvent('missing', 'joined', 1), false);
  assert.equal(store.finishCall('missing', {}), null);
});
