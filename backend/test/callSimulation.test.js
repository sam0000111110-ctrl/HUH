import test from 'node:test';
import assert from 'node:assert/strict';
import { TwoPartyCallSim, hostileEnv } from './helpers/callSim.js';
import { defaultCallReliabilityConfig, resolveCallReliabilityConfig, CALL_RELIABILITY_BOUNDS } from '../src/callReliability.js';
import { CALL_STATUS } from '../src/callEngine.js';
import { CALL_END_REASON } from '../src/callTelemetry.js';

function enabledConfig() {
  const config = defaultCallReliabilityConfig();
  config.flags.telemetry = true;
  config.flags.stateMachine = true;
  config.flags.graceHangup = true;
  return config;
}

test('a clean call: ring, ack, accept, connect, hang up, with a full timeline', async () => {
  const sim = new TwoPartyCallSim({ seed: 1, lossPct: 0, config: enabledConfig() });
  sim.initiate();
  await sim.tick(200);
  assert.equal(sim.ringAck(), true);
  await sim.tick(1000);
  sim.accept();
  await sim.tick(400);
  sim.connected();
  await sim.tick(60_000);
  await sim.end({ actorId: 'u_caller' });
  const snapshot = sim.snapshot();
  assert.equal(snapshot.reason, CALL_END_REASON.NORMAL);
  assert.equal(snapshot.timeline.ring_sent <= snapshot.timeline.ring_acked, true);
  assert.equal(snapshot.setup.ringToAnswerMs >= 0, true);
  assert.equal(sim.call.status, CALL_STATUS.ENDED);
  sim.assertLegalHistory();
});

test('an unanswered ring ends as a missed call, not as a connected one', async () => {
  const sim = new TwoPartyCallSim({ seed: 2, lossPct: 0, config: enabledConfig() });
  sim.initiate();
  await sim.tick(46_000);
  const closed = await sim.engine.sweepStaleCalls({ peerLeaveGraceMs: 0 });
  assert.equal(closed.length, 1);
  assert.equal(closed[0].status, CALL_STATUS.MISSED);
  sim.assertLegalHistory();
});

test('a peer leave inside the grace window does not end the call', async () => {
  const sim = new TwoPartyCallSim({ seed: 3, lossPct: 0, config: enabledConfig() });
  sim.initiate();
  sim.ringAck();
  await sim.tick(500);
  sim.accept();
  await sim.tick(300);
  sim.connected();
  sim.peerLeft();
  await sim.tick(2000);
  assert.equal(sim.call.pendingPeerLeaveAt != null, true);
  sim.peerRejoined();
  await sim.tick(2000);
  assert.equal(sim.call.status, CALL_STATUS.ACTIVE);
  assert.equal(sim.call.pendingPeerLeaveAt, null);
  sim.assertLegalHistory();
});

test('a peer that never comes back is ended by the grace timeout with a reason', async () => {
  const sim = new TwoPartyCallSim({ seed: 4, lossPct: 0, config: enabledConfig() });
  sim.initiate();
  sim.ringAck();
  await sim.tick(500);
  sim.accept();
  await sim.tick(300);
  sim.connected();
  sim.peerLeft();
  const closed = await sim.engine.sweepStaleCalls({ peerLeaveGraceMs: 10_000 });
  assert.equal(closed.length, 0);
  await sim.tick(11_000);
  const closedNow = await sim.engine.sweepStaleCalls({ peerLeaveGraceMs: 10_000 });
  assert.equal(closedNow.length, 1);
  assert.equal(closedNow[0].status, CALL_STATUS.ENDED);
});

test('a device that stops beating is closed as a zombie', async () => {
  const config = enabledConfig();
  config.stateMachine.zombieTimeoutMs = 60_000;
  const sim = new TwoPartyCallSim({ seed: 5, lossPct: 0, config });
  sim.initiate();
  sim.ringAck();
  await sim.tick(500);
  sim.accept();
  await sim.tick(300);
  sim.connected();
  sim.heartbeat();
  await sim.tick(30_000);
  sim.heartbeat();
  assert.deepEqual(await sim.tick(20_000), []);
  const closed = await sim.tick(50_000);
  assert.equal(closed.length, 1);
  assert.equal(closed[0].status, CALL_STATUS.ENDED);
  assert.equal(sim.snapshot().reason, 'ZOMBIE_CLEANUP');
});

test('a duplicated webhook storm ends the call exactly once', async () => {
  const sim = new TwoPartyCallSim({ seed: 6, lossPct: 0, config: enabledConfig() });
  sim.initiate();
  sim.ringAck();
  await sim.tick(500);
  sim.accept();
  await sim.tick(300);
  sim.connected();
  const first = await sim.end({ actorId: 'u_callee' });
  for (let i = 0; i < 20; i += 1) {
    const again = await sim.engine.endCall({
      callId: sim.callId,
      actorId: 'livekit_webhook',
      reason: 'WEBHOOK_ROOM_FINISHED',
      systemOverride: true
    });
    assert.equal(again.alreadyFinalized, true);
    assert.equal(again.call.status, first.status);
  }
  assert.equal(sim.call.endedAt, first.endedAt);
});

test('under heavy loss the call never walks backwards and always ends with a reason', async () => {
  // CI runs this as a matrix: CALL_SIM_SEEDS and CALL_SIM_LOSS pick the fault sequence, so the
  // same seed always reproduces the same run and a failure is a case someone can replay.
  const seeds = String(process.env.CALL_SIM_SEEDS || '11,12,13,14,15')
    .split(',')
    .map((value) => Number(value.trim()))
    .filter((value) => Number.isFinite(value) && value > 0);
  const lossPct = Math.max(0, Math.min(95, Number(process.env.CALL_SIM_LOSS || 60)));
  for (const seed of seeds.length ? seeds : [11]) {
    const sim = new TwoPartyCallSim({ seed, lossPct, config: enabledConfig() });
    sim.initiate();
    await sim.tick(100);
    sim.ringAck();
    await sim.tick(100);
    sim.accept();
    await sim.tick(100);
    sim.connected();
    for (let i = 0; i < 40; i += 1) {
      sim.heartbeat();
      if (i % 7 === 0) sim.peerLeft();
      if (i % 7 === 3) sim.peerRejoined();
      await sim.tick(2000);
    }
    if (!sim.call.endedAt) await sim.end({ actorId: 'u_caller' });
    assert.ok(sim.call.endedAt, 'the call must always end');
    assert.ok(sim.snapshot().reason, 'every call ends with a reason code');
    sim.assertLegalHistory();
    if (lossPct > 0) assert.ok(sim.dropped > 0, 'the run must actually have dropped messages');
  }
});

test('hostile environment values are clamped instead of trusted', () => {
  const config = resolveCallReliabilityConfig(hostileEnv());
  for (const [key, [min, max]] of Object.entries(CALL_RELIABILITY_BOUNDS)) {
    const section = Object.entries(config).find(([, value]) => value && typeof value === 'object' && key in value);
    if (!section) continue;
    const value = section[1][key];
    assert.ok(value >= min && value <= max, `${key}=${value} outside [${min}, ${max}]`);
  }
  assert.equal(config.flags.telemetry, true);
  assert.equal(config.flags.stateMachine, true);
  assert.equal(config.flags.recoveryLadder, false, 'a flag the environment did not set stays off');
});
