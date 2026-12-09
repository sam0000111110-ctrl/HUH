import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';

// A moderation confirmation has to end the room, not just the record. A deploy restarts the
// container mid-stream, so the stream is no longer in this process's memory while the LiveKit room
// is still up and its host is still publishing. `endBroadcast` looks the stream up in that map and
// throws STREAM_NOT_FOUND before it reaches the room closer, and the three moderation routes wrapped
// that call in `.catch(() => {})` and answered 200 - so a moderator confirmed a violation, saw
// success, and left the room live. The room name is derivable from the stream id, which is what
// makes closing it possible at all after the record is gone.

function startEngine({ closer = null } = {}) {
  const closedRooms = [];
  const { realtimeEngine } = createCallServer({
    env: {
      LIVEKIT_URL: 'wss://test.livekit.local',
      LIVEKIT_API_KEY: 'lk_test_key',
      LIVEKIT_API_SECRET: 'lk-test'
    },
    tokenVerifier: async () => null
  });
  realtimeEngine.roomCloser = async (roomName) => {
    closedRooms.push(roomName);
    return closer ? closer(roomName) : { ok: true };
  };
  return { realtimeEngine, closedRooms };
}

function liveStream(realtimeEngine) {
  const started = realtimeEngine.startBroadcast({
    hostUid: 'host_restart',
    hostName: 'H',
    title: 'بث للاختبار'
  });
  return started.stream || started;
}

test('a confirmation after a restart still closes the room by name', async () => {
  const { realtimeEngine, closedRooms } = startEngine();
  const stream = liveStream(realtimeEngine);

  // The deploy: the process that confirmed the violation is not the process that started the stream.
  realtimeEngine.streams.clear();
  closedRooms.length = 0;

  // The call the three moderation routes made until now, with the `.catch(() => {})` they had.
  let threw = null;
  try {
    await realtimeEngine.endBroadcast({
      streamId: stream.id,
      actorUid: 'admin_1',
      isAdmin: true,
      reason: 'ADMIN_MODERATION'
    });
  } catch (err) {
    threw = err.code;
  }
  assert.deepEqual(
    { threw, closed: closedRooms.length },
    { threw: 'STREAM_NOT_FOUND', closed: 0 },
    'the tracked-only path cannot end an untracked stream: it throws and never reaches the room closer'
  );

  const ended = await realtimeEngine.endBroadcastForModeration({
    streamId: stream.id,
    actorUid: 'admin_1',
    reason: 'ADMIN_MODERATION'
  });
  assert.deepEqual(closedRooms, [`huh_live_${stream.id}`], 'the room is closed by the name derived from the id');
  assert.equal(ended.roomName, `huh_live_${stream.id}`);
  assert.equal(ended.streamEnded, true);
  assert.equal(ended.tracked, false);
  assert.equal('stream' in ended, false, 'no record is reported as no record, not as a null stream');
});

test('a stream this process still holds ends the way it always did', async () => {
  const { realtimeEngine, closedRooms } = startEngine();
  const stream = liveStream(realtimeEngine);

  const ended = await realtimeEngine.endBroadcastForModeration({
    streamId: stream.id,
    actorUid: 'admin_1',
    reason: 'ADMIN_MODERATION'
  });
  assert.deepEqual(closedRooms, [stream.roomName]);
  assert.equal(ended.streamEnded, true);
  assert.equal(ended.tracked, true);
  assert.equal(ended.stream.status, 'ENDED');
});

test('a room that is already gone counts as ended, and a failed close does not', async () => {
  const gone = startEngine({ closer: () => ({ ok: false, status: 404, error: 'room not found' }) });
  const streamA = liveStream(gone.realtimeEngine);
  gone.realtimeEngine.streams.clear();
  const endedA = await gone.realtimeEngine.endBroadcastForModeration({ streamId: streamA.id, actorUid: 'admin_1' });
  assert.equal(endedA.streamEnded, true, 'nothing is live when LiveKit says the room does not exist');
  assert.equal(endedA.roomCloseError, undefined);

  const failed = startEngine({ closer: () => ({ ok: false, status: 500, error: 'livekit unavailable' }) });
  const streamB = liveStream(failed.realtimeEngine);
  failed.realtimeEngine.streams.clear();
  const endedB = await failed.realtimeEngine.endBroadcastForModeration({ streamId: streamB.id, actorUid: 'admin_1' });
  assert.equal(endedB.streamEnded, false, 'a close that failed leaves the room possibly live, and the answer says so');
  assert.equal(endedB.roomCloseError, 'livekit unavailable');
});
