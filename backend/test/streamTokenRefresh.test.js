import test from 'node:test';
import assert from 'node:assert/strict';
import { RealtimeBroadcastAndMatchEngine } from '../src/realtimeEngine.js';
import { verifyHs256Jwt } from '../src/livekitJwt.js';
import { resolveCallReliabilityConfig, defaultCallReliabilityConfig } from '../src/callReliability.js';

/**
 * A participant token lasts one hour and a live broadcast has no maximum duration, so a host or
 * viewer whose connection drops after that hour cannot rejoin with the token they hold. With
 * `streamTokenRefresh` on, someone the stream already knows can be handed a fresh one for the same
 * identity and room. Off, nothing is minted for anyone, which is today's behaviour.
 */

const creds = { apiKey: 'test-key', apiSecret: 'test-secret' };

function goLive({ refresh = false } = {}) {
  let now = 1_700_000_000_000; // a real millisecond clock, so the token's own exp is in the future
  const engine = new RealtimeBroadcastAndMatchEngine({
    livekitUrl: 'wss://test.livekit.local',
    ...creds,
    nowProvider: () => now
  });
  engine.setStreamTokenRefresh({ enabled: refresh });
  const started = engine.startBroadcast({
    hostUid: 'host_1',
    hostName: 'Host',
    hostCountry: 'SA',
    hostCountryCode: 'SA',
    title: 'live',
    category: 'talk'
  });
  return { engine, streamId: started.stream.id, roomName: started.stream.roomName, clock: { tick: (ms) => { now += ms; } } };
}

test('flag off: nobody gets a fresh token, the host included', () => {
  const { engine, streamId } = goLive();
  assert.equal(engine.refreshStreamToken({ streamId, uid: 'host_1' }), null);
});

test('flag off: an ended stream mints nothing either', async () => {
  const { engine, streamId, roomName } = goLive();
  await engine.handleLiveKitWebhook({ eventName: 'room_finished', roomName });
  assert.equal(engine.refreshStreamToken({ streamId, uid: 'host_1' }), null);
});

test('flag on: the host gets a token for the same room that verifies and can publish', () => {
  const { engine, streamId, roomName } = goLive({ refresh: true });
  const refreshed = engine.refreshStreamToken({ streamId, uid: 'host_1' });

  assert.ok(refreshed, 'the host is in the stream, so a token is minted');
  assert.equal(refreshed.role, 'PUBLISHER');
  assert.equal(refreshed.livekitUrl, 'wss://test.livekit.local');
  assert.ok(refreshed.expiresAtMs > 1_700_000_000_000, 'the new token carries its own expiry');

  const payload = verifyHs256Jwt(refreshed.token, creds.apiSecret, 1_700_000_000);
  assert.equal(payload.sub, 'host_1', 'the token belongs to the same identity');
  assert.equal(payload.video.room, roomName, 'and to the same room');
  assert.equal(payload.video.canPublish, true, 'a host can publish');
});

test('flag on: a viewer the stream counts gets a subscribe-only token', () => {
  const { engine, streamId } = goLive({ refresh: true });
  engine.joinBroadcast({ streamId, viewerUid: 'viewer_1', viewerName: 'Viewer', blockedUids: [] });

  const refreshed = engine.refreshStreamToken({ streamId, uid: 'viewer_1' });
  assert.ok(refreshed);
  assert.equal(refreshed.role, 'SUBSCRIBER');

  const payload = verifyHs256Jwt(refreshed.token, creds.apiSecret, 1_700_000_000);
  assert.equal(payload.sub, 'viewer_1');
  assert.equal(payload.video.canPublish, false, 'a viewer does not get publish rights');
});

test('flag on: a stranger, an unknown stream and an ended stream all mint nothing', async () => {
  const { engine, streamId, roomName } = goLive({ refresh: true });

  assert.equal(engine.refreshStreamToken({ streamId, uid: 'nobody_1' }), null, 'not a participant');
  assert.equal(engine.refreshStreamToken({ streamId: 'stream_missing', uid: 'host_1' }), null, 'no such stream');
  assert.equal(engine.refreshStreamToken({ streamId, uid: '' }), null, 'no identity');

  await engine.handleLiveKitWebhook({ eventName: 'room_finished', roomName });
  assert.equal(engine.refreshStreamToken({ streamId, uid: 'host_1' }), null, 'the room is over');
});

test('flag on: a host whose leave is being graced can still be handed a token', async () => {
  const { engine, streamId, roomName } = goLive({ refresh: true });
  engine.setStreamHostGrace({ enabled: true, graceMs: 10_000 });

  await engine.handleLiveKitWebhook({ eventName: 'participant_left', roomName, participantIdentity: 'host_1' });
  assert.ok(engine.refreshStreamToken({ streamId, uid: 'host_1' }), 'the stream is still live, so the host may come back');
});

test('config: the flag ships off and the environment can turn it on', () => {
  assert.equal(defaultCallReliabilityConfig().flags.streamTokenRefresh, false, 'every flag ships off');
  assert.equal(resolveCallReliabilityConfig({}).flags.streamTokenRefresh, false);
  assert.equal(
    resolveCallReliabilityConfig({ CALL_RELIABILITY_STREAM_TOKEN_REFRESH: 'true' }).flags.streamTokenRefresh,
    true
  );
});
