import test from 'node:test';
import assert from 'node:assert/strict';
import { RealtimeBroadcastAndMatchEngine } from '../src/realtimeEngine.js';
import { resolveCallReliabilityConfig, defaultCallReliabilityConfig, CALL_RELIABILITY_BOUNDS } from '../src/callReliability.js';

/**
 * A host whose app stops publishing keeps a room that looks live: viewers see a frozen frame and the
 * host's own screen still shows a broadcast. With `streamHeartbeat` on the host's app says every few
 * seconds that it is still publishing, and a stream whose host goes quiet past the configured window
 * is ended with a reason the app can show. Off, nothing beats and nothing is swept: today.
 *
 * The clock is driven by hand, so the window is exercised without sleeping.
 */

function goLive({ enabled = true, silenceMs = 30_000 } = {}) {
  const clock = { now: 1_000_000 };
  const engine = new RealtimeBroadcastAndMatchEngine({
    livekitUrl: 'wss://test.livekit.local',
    apiKey: 'lk_test_key',
    apiSecret: 'lk-test',
    nowProvider: () => clock.now
  });
  engine.setStreamHeartbeat({ enabled, silenceMs });
  const started = engine.startBroadcast({
    hostUid: 'host_1',
    hostName: 'Host',
    hostCountry: 'SA',
    hostCountryCode: 'SA',
    title: 'live',
    category: 'talk'
  });
  return { engine, clock, streamId: started.stream.id };
}

const statusOf = (engine, streamId) => engine.streams.get(streamId)?.status ?? null;

test('flag off: the app is told nothing, and no stream is ever swept', async () => {
  const { engine, clock, streamId } = goLive({ enabled: false });
  assert.deepEqual(engine.noteStreamHeartbeat({ streamId, uid: 'host_1' }), { status: 'off' });
  clock.now += 600_000;
  assert.deepEqual(await engine.sweepSilentHosts(), []);
  assert.equal(statusOf(engine, streamId), 'LIVE');
});

test('flag on: a quiet host ends the broadcast with the reason the app can show', async () => {
  const { engine, clock, streamId } = goLive({ enabled: true, silenceMs: 30_000 });
  clock.now += 29_000;
  assert.deepEqual(await engine.sweepSilentHosts(), [], 'inside the window nothing happens');
  assert.equal(statusOf(engine, streamId), 'LIVE');

  clock.now += 2_000;
  const ended = await engine.sweepSilentHosts();
  assert.equal(ended.length, 1);
  assert.equal(ended[0].id, streamId);
  assert.equal(statusOf(engine, streamId), 'ENDED');
  assert.equal(engine.streams.get(streamId).endReason, 'HOST_HEARTBEAT_LOST');
});

test('flag on: a beating host is never swept', async () => {
  const { engine, clock, streamId } = goLive({ enabled: true, silenceMs: 30_000 });
  for (let i = 0; i < 20; i += 1) {
    clock.now += 3_000;
    assert.deepEqual(engine.noteStreamHeartbeat({ streamId, uid: 'host_1' }), { status: 'ok' });
    assert.deepEqual(await engine.sweepSilentHosts(), []);
  }
  assert.equal(statusOf(engine, streamId), 'LIVE');
});

test('flag on: a viewer cannot keep a silent broadcast alive', async () => {
  const { engine, clock, streamId } = goLive({ enabled: true, silenceMs: 30_000 });
  assert.deepEqual(engine.noteStreamHeartbeat({ streamId, uid: 'viewer_1' }), { status: 'not_host' });
  clock.now += 31_000;
  const ended = await engine.sweepSilentHosts();
  assert.equal(ended.length, 1, 'the viewer beat did not count');
});

test('flag on: a beat after the end is answered with the reason, not silence', async () => {
  const { engine, clock, streamId } = goLive({ enabled: true, silenceMs: 30_000 });
  clock.now += 31_000;
  await engine.sweepSilentHosts();
  assert.deepEqual(engine.noteStreamHeartbeat({ streamId, uid: 'host_1' }), {
    status: 'ended',
    reason: 'HOST_HEARTBEAT_LOST'
  });
});

test('flag on: an unknown stream is reported, not treated as a beat', () => {
  const { engine } = goLive({ enabled: true });
  assert.deepEqual(engine.noteStreamHeartbeat({ streamId: 'nope', uid: 'host_1' }), { status: 'not_found' });
});

test('the window comes from the server config, clamped into its bounds', () => {
  assert.equal(defaultCallReliabilityConfig().flags.streamHeartbeat, false);
  assert.equal(defaultCallReliabilityConfig().grace.streamHostSilenceMs, 30_000);
  assert.equal(resolveCallReliabilityConfig({}).flags.streamHeartbeat, false);
  assert.equal(
    resolveCallReliabilityConfig({ CALL_RELIABILITY_STREAM_HEARTBEAT: 'true' }).flags.streamHeartbeat,
    true
  );
  const [min, max] = CALL_RELIABILITY_BOUNDS.streamHostSilenceMs;
  assert.equal(resolveCallReliabilityConfig({ CALL_STREAM_HOST_SILENCE_MS: '1' }).grace.streamHostSilenceMs, min);
  assert.equal(
    resolveCallReliabilityConfig({ CALL_STREAM_HOST_SILENCE_MS: '999999' }).grace.streamHostSilenceMs,
    max
  );
});
