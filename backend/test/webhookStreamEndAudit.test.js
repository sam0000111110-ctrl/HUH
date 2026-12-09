// A stream that ends with nobody watching the answer.
//
// Most endings happen inside the engine: LiveKit says the room finished, or the host's participant
// left with the grace window off, or a host starts a new broadcast and the old one is replaced. The
// engine ends the stream itself and returns nothing a route could write a trail from, so those ends
// left no STREAM_ENDED row at all - "who stopped this room" had no answer for the endings that
// happen most, and the row that does exist for the route paths could not see them.
//
// The engine now tells the caller through `onStreamEnded`, and the server writes the row with the
// same writer every other engine end uses. The ledger's dedupe key keeps one stream end to one row.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';

async function startServer() {
  const created = createCallServer({
    env: { LIVEKIT_URL: 'wss://test.livekit.local', LIVEKIT_API_KEY: 'lk_test_key', LIVEKIT_API_SECRET: 'lk-test' },
    tokenVerifier: async () => null
  });
  const engine = created.realtimeEngine;
  engine.roomCloser = async () => ({ ok: true });
  const ledger = await created.getLedger();
  return { engine, ledger };
}

const endRows = (ledger, streamId) => ledger.auditLogs
  .filter((e) => e.action === 'STREAM_ENDED' && e.targetId === streamId);

function goLive(engine, hostUid = 'host_1') {
  const started = engine.startBroadcast({ hostUid, hostName: 'Host', title: 'live' });
  return { streamId: started.stream.id, roomName: started.stream.roomName };
}

test('room_finished writes one STREAM_ENDED row, naming the system and the webhook path', async () => {
  const { engine, ledger } = await startServer();
  const { streamId, roomName } = goLive(engine);

  await engine.handleLiveKitWebhook({ eventName: 'room_finished', roomName });

  const rows = endRows(ledger, streamId);
  assert.equal(rows.length, 1, 'the webhook end left exactly one row');
  assert.equal(rows[0].actorUid, 'livekit_webhook', 'the actor is the engine actor for that path');
  assert.equal(rows[0].details.endedRole, 'SYSTEM', 'a room LiveKit finished is not a person ending it');
  assert.equal(rows[0].details.reason, 'WEBHOOK_ROOM_FINISHED');
  assert.equal(rows[0].details.path, 'WEBHOOK_ROOM_FINISHED');
  assert.equal(rows[0].details.endedHostUid, 'host_1');
});

test('a host leaving with the grace window off writes a row for the end it causes', async () => {
  const { engine, ledger } = await startServer();
  engine.setStreamHostGrace({ enabled: false });
  const { streamId, roomName } = goLive(engine);

  await engine.handleLiveKitWebhook({ eventName: 'participant_left', roomName, participantIdentity: 'host_1' });

  const rows = endRows(ledger, streamId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].details.path, 'WEBHOOK_HOST_LEFT');
  assert.equal(rows[0].details.endedRole, 'SYSTEM');
});

test('a viewer leaving is not an end and writes nothing', async () => {
  const { engine, ledger } = await startServer();
  const { streamId, roomName } = goLive(engine);
  engine.joinBroadcast({ streamId, viewerUid: 'viewer_1', viewerName: 'V' });

  await engine.handleLiveKitWebhook({ eventName: 'participant_left', roomName, participantIdentity: 'viewer_1' });

  assert.deepEqual(endRows(ledger, streamId), []);
  assert.equal(engine.getStream(streamId)?.status, 'LIVE', 'the room is still live');
});

test('a replaced broadcast writes a row and its record is no longer blank', async () => {
  const { engine, ledger } = await startServer();
  const first = goLive(engine, 'host_1');

  // The same host going live again ends the open one inside startBroadcast. startBroadcast is
  // synchronous and returns the new stream, so the listener for the replaced one runs behind it on
  // the microtask queue - reading the ledger on the next line would see zero rows and look like a
  // bug. The await below is that turn, not a delay to make a failing test pass.
  const second = goLive(engine, 'host_1');
  await new Promise((r) => setTimeout(r, 0));

  const raw = engine.streams.get(first.streamId);
  assert.equal(raw.status, 'ENDED');
  assert.equal(raw.endedByRole, 'SYSTEM', 'the record says what ended it instead of leaving it blank');
  assert.equal(raw.endedByUid, 'stream_replaced');
  assert.equal(raw.endReason, 'REPLACED_BY_NEW_BROADCAST');
  const rows = endRows(ledger, first.streamId);
  assert.equal(rows.length, 1, 'the replaced broadcast has its own row');
  assert.equal(rows[0].details.path, 'START_BROADCAST_REPLACED');
  assert.deepEqual(endRows(ledger, second.streamId), [], 'the new broadcast has not ended');
});

test('the same webhook twice writes one row, not two', async () => {
  const { engine, ledger } = await startServer();
  const { streamId, roomName } = goLive(engine);

  await engine.handleLiveKitWebhook({ eventName: 'room_finished', roomName });
  // The engine has already marked it ENDED, so the second delivery finds nothing live and returns
  // false; the ledger's dedupe key is what keeps a race between two writers to one row.
  const second = await engine.handleLiveKitWebhook({ eventName: 'room_finished', roomName });

  assert.equal(second, false, 'nothing was live to end the second time');
  assert.equal(endRows(ledger, streamId).length, 1);
});

test('a listener that throws does not turn a closed room into a failed end', async () => {
  const { engine } = await startServer();
  const { streamId, roomName } = goLive(engine);
  engine.onStreamEnded = async () => {
    throw new Error('listener exploded');
  };

  const handled = await engine.handleLiveKitWebhook({ eventName: 'room_finished', roomName });

  assert.equal(handled, true, 'the webhook was still handled');
  assert.equal(engine.streams.get(streamId)?.status, 'ENDED', 'and the room still ended');
});

test('a listener that never settles costs the row, not the webhook answer', async () => {
  const { engine, ledger } = await startServer();
  const { streamId, roomName } = goLive(engine);
  engine.onStreamEnded = () => new Promise(() => {});

  const started = Date.now();
  const handled = await engine.handleLiveKitWebhook({ eventName: 'room_finished', roomName });
  const waited = Date.now() - started;

  assert.equal(handled, true, 'LiveKit still gets its answer');
  assert.ok(waited < 5_000, `the answer was not held open by the listener (waited ${waited}ms)`);
  assert.equal(engine.streams.get(streamId)?.status, 'ENDED', 'and the room still ended');
  assert.deepEqual(endRows(ledger, streamId), [], 'the row is what the timeout costs');
});
