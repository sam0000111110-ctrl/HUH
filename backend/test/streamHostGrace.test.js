import test from 'node:test';
import assert from 'node:assert/strict';
import { RealtimeBroadcastAndMatchEngine } from '../src/realtimeEngine.js';
import { resolveCallReliabilityConfig, defaultCallReliabilityConfig, CALL_RELIABILITY_BOUNDS } from '../src/callReliability.js';

/**
 * A host dropping out of a live room is not the same as a host who is gone: a full reconnection
 * leaves the room and joins it again. With `streamHostGrace` off the leave ends the broadcast the
 * moment it arrives, which is what the server has always done; with it on the leave is recorded and
 * the stream ends only if the host does not come back inside the configured window.
 *
 * These tests drive the clock by hand, so the window is exercised without sleeping.
 */

function engineWithClock({ grace = null } = {}) {
  const clock = { now: 1_000_000 };
  const engine = new RealtimeBroadcastAndMatchEngine({
    livekitUrl: 'wss://test.livekit.local',
    apiKey: 'lk_test_key',
    apiSecret: 'lk-test',
    nowProvider: () => clock.now
  });
  if (grace) engine.setStreamHostGrace(grace);
  const started = engine.startBroadcast({
    hostUid: 'host_1',
    hostName: 'Host',
    hostCountry: 'SA',
    hostCountryCode: 'SA',
    title: 'live',
    category: 'talk'
  });
  return { engine, clock, streamId: started.stream.id, roomName: started.stream.roomName };
}

function statusOf(engine, streamId) {
  const stream = engine.streams.get(streamId);
  return stream ? stream.status : null;
}

test('flag off: a host leave ends the broadcast immediately, exactly as before', async () => {
  const { engine, streamId, roomName } = engineWithClock();

  const handled = await engine.handleLiveKitWebhook({
    eventName: 'participant_left',
    roomName,
    participantIdentity: 'host_1'
  });

  assert.equal(handled, true, 'the webhook is recognised');
  assert.equal(statusOf(engine, streamId), 'ENDED', 'the leave ends the stream with no grace');
  assert.equal(engine.streams.get(streamId).endReason, 'WEBHOOK_HOST_LEFT');
});

test('flag off: the sweep is inert and never ends a stream on its own', async () => {
  const { engine, clock, streamId } = engineWithClock();

  clock.now += 600_000;
  assert.deepEqual(await engine.sweepPendingHostLeave(), [], 'nothing is swept with the flag off');
  assert.equal(statusOf(engine, streamId), 'LIVE', 'a live stream is untouched by the sweep');
});

test('flag on: a host leave is recorded and the stream stays live inside the window', async () => {
  const { engine, clock, streamId, roomName } = engineWithClock({ grace: { enabled: true, graceMs: 10_000 } });

  await engine.handleLiveKitWebhook({ eventName: 'participant_left', roomName, participantIdentity: 'host_1' });
  assert.equal(statusOf(engine, streamId), 'LIVE', 'the leave alone does not end the broadcast');
  assert.equal(engine.streams.get(streamId).hostPendingLeaveAtMs, clock.now, 'the leave is timestamped');

  clock.now += 9_999;
  assert.deepEqual(await engine.sweepPendingHostLeave(), [], 'inside the window nothing happens');
  assert.equal(statusOf(engine, streamId), 'LIVE');
});

test('flag on: the host who does not come back is ended once the window passes', async () => {
  const { engine, clock, streamId, roomName } = engineWithClock({ grace: { enabled: true, graceMs: 10_000 } });

  await engine.handleLiveKitWebhook({ eventName: 'participant_left', roomName, participantIdentity: 'host_1' });
  clock.now += 10_000;

  const ended = await engine.sweepPendingHostLeave();
  assert.equal(ended.length, 1, 'exactly one stream is ended');
  assert.equal(ended[0].id, streamId);
  assert.equal(ended[0].status, 'ENDED');
  assert.equal(engine.streams.get(streamId).endReason, 'WEBHOOK_HOST_LEFT', 'the reason names the same cause as the immediate path');
  assert.equal(statusOf(engine, streamId), 'ENDED');
  assert.deepEqual(await engine.sweepPendingHostLeave(), [], 'an ended stream is not swept again');
});

test('flag on: a host who reconnects inside the window keeps the broadcast', async () => {
  const { engine, clock, streamId, roomName } = engineWithClock({ grace: { enabled: true, graceMs: 10_000 } });

  await engine.handleLiveKitWebhook({ eventName: 'participant_left', roomName, participantIdentity: 'host_1' });
  clock.now += 4_000;
  await engine.handleLiveKitWebhook({ eventName: 'participant_joined', roomName, participantIdentity: 'host_1' });
  assert.equal(engine.streams.get(streamId).hostPendingLeaveAtMs, null, 'the leave is cleared on the join');

  clock.now += 60_000;
  assert.deepEqual(await engine.sweepPendingHostLeave(), [], 'a host who came back is never ended by the sweep');
  assert.equal(statusOf(engine, streamId), 'LIVE');
});

test('flag on: a repeat leave does not restart the window', async () => {
  const { engine, clock, streamId, roomName } = engineWithClock({ grace: { enabled: true, graceMs: 10_000 } });

  await engine.handleLiveKitWebhook({ eventName: 'participant_left', roomName, participantIdentity: 'host_1' });
  clock.now += 8_000;
  await engine.handleLiveKitWebhook({ eventName: 'participant_left', roomName, participantIdentity: 'host_1' });
  clock.now += 2_000;

  const ended = await engine.sweepPendingHostLeave();
  assert.equal(ended.length, 1, 'the window is measured from the first leave, so a duplicate cannot extend it');
  assert.equal(statusOf(engine, streamId), 'ENDED');
});

test('flag on: a viewer leaving is still just a viewer leaving', async () => {
  const { engine, clock, streamId, roomName } = engineWithClock({ grace: { enabled: true, graceMs: 10_000 } });
  engine.joinBroadcast({ streamId, viewerUid: 'viewer_1', viewerName: 'Viewer', blockedUids: [] });

  await engine.handleLiveKitWebhook({ eventName: 'participant_left', roomName, participantIdentity: 'viewer_1' });
  clock.now += 60_000;

  assert.deepEqual(await engine.sweepPendingHostLeave(), [], 'a viewer leave never queues the stream for ending');
  assert.equal(statusOf(engine, streamId), 'LIVE');
});

test('flag on: room_finished still ends the broadcast at once, grace or not', async () => {
  const { engine, streamId, roomName } = engineWithClock({ grace: { enabled: true, graceMs: 10_000 } });

  await engine.handleLiveKitWebhook({ eventName: 'room_finished', roomName });
  assert.equal(statusOf(engine, streamId), 'ENDED', 'a closed room is proof, not a suspicion');
});

test('config: the stream grace resolves next to the call grace, off by default, clamped the same way', () => {
  const defaults = defaultCallReliabilityConfig();
  assert.equal(defaults.flags.streamHostGrace, false, 'every flag ships off');
  assert.equal(
    defaults.grace.streamHostGraceMs,
    defaults.grace.webhookLeaveGraceMs,
    'the stream window defaults to the call webhook window, not a second opinion'
  );

  const off = resolveCallReliabilityConfig({});
  assert.equal(off.flags.streamHostGrace, false);
  assert.equal(off.grace.streamHostGraceMs, 10_000);

  const on = resolveCallReliabilityConfig({
    CALL_RELIABILITY_STREAM_HOST_GRACE: 'true',
    CALL_STREAM_HOST_GRACE_MS: '15000'
  });
  assert.equal(on.flags.streamHostGrace, true);
  assert.equal(on.grace.streamHostGraceMs, 15_000);

  const clamped = resolveCallReliabilityConfig({
    CALL_RELIABILITY_STREAM_HOST_GRACE: 'true',
    CALL_STREAM_HOST_GRACE_MS: '999999'
  });
  assert.equal(
    clamped.grace.streamHostGraceMs,
    CALL_RELIABILITY_BOUNDS.streamHostGraceMs[1],
    'an out-of-range value is clamped, not trusted'
  );

  const garbage = resolveCallReliabilityConfig({ CALL_STREAM_HOST_GRACE_MS: 'soon' });
  assert.equal(garbage.grace.streamHostGraceMs, 10_000, 'a malformed value keeps the default');
});
