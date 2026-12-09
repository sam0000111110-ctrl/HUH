import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { seedLedgerAdminRoles } from './helpers/ledgerAdminRoles.js';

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
    isAdmin: true,
    allowUntracked: true,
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
    isAdmin: true,
    allowUntracked: true,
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
  const endedA = await gone.realtimeEngine.endBroadcastForModeration({ streamId: streamA.id, actorUid: 'admin_1', isAdmin: true, allowUntracked: true });
  assert.equal(endedA.streamEnded, true, 'nothing is live when LiveKit says the room does not exist');
  assert.equal(endedA.roomCloseError, undefined);

  const failed = startEngine({ closer: () => ({ ok: false, status: 500, error: 'livekit unavailable' }) });
  const streamB = liveStream(failed.realtimeEngine);
  failed.realtimeEngine.streams.clear();
  const endedB = await failed.realtimeEngine.endBroadcastForModeration({ streamId: streamB.id, actorUid: 'admin_1', isAdmin: true, allowUntracked: true });
  assert.equal(endedB.streamEnded, false, 'a close that failed leaves the room possibly live, and the answer says so');
  assert.equal(endedB.roomCloseError, 'livekit unavailable');
});

// Route level, because the engine being right is not the same as the handler using it: these are the
// assertions that fail if a handler silently reverts to the call that swallowed the throw.
async function startServer({ closer = null, customTokens = {} } = {}) {
  const closedRooms = [];
  const created = createCallServer({
    env: {
      LIVEKIT_URL: 'wss://test.livekit.local',
      LIVEKIT_API_KEY: 'lk_test_key',
      LIVEKIT_API_SECRET: 'lk-test'
    },
    tokenVerifier: async (token) => customTokens[token] || null
  });
  created.realtimeEngine.roomCloser = async (roomName) => {
    closedRooms.push(roomName);
    return closer ? closer(roomName) : { ok: true };
  };
  const server = await new Promise((resolve) => {
    created.server.listen(0, '127.0.0.1', () => resolve(created.server));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return {
    closedRooms,
    realtimeEngine: created.realtimeEngine,
    getLedger: created.getLedger,
    baseUrl,
    close: () => new Promise((r) => server.close(r))
  };
}

async function post(baseUrl, path, token) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

test('the admin end route closes the room after a restart and says so', async () => {
  const srv = await startServer({ customTokens: { admin_tok: { uid: 'admin_1', name: 'Admin', isAdmin: true } } });
  try {
    const ledger = await srv.getLedger();
    await seedLedgerAdminRoles(ledger, { admin_1: 'SUPER_ADMIN' });
    const started = srv.realtimeEngine.startBroadcast({ hostUid: 'host_1', hostName: 'H', title: 'live' });
    const streamId = started.stream.id;
    srv.realtimeEngine.streams.clear();
    srv.closedRooms.length = 0;

    const res = await post(srv.baseUrl, `/api/admin/streams/${streamId}/end`, 'admin_tok');
    assert.equal(res.status, 200);
    assert.deepEqual(srv.closedRooms, [`huh_live_${streamId}`], 'the room is closed by name');
    assert.equal(res.json.streamEnd.streamEnded, true);
    assert.equal(res.json.streamEnd.tracked, false);
  } finally {
    await srv.close();
  }
});

test('a close that failed is not reported as a terminated stream', async () => {
  const srv = await startServer({
    closer: () => ({ ok: false, status: 500, error: 'livekit unavailable' }),
    customTokens: { admin_tok: { uid: 'admin_1', name: 'Admin', isAdmin: true } }
  });
  try {
    const ledger = await srv.getLedger();
    await seedLedgerAdminRoles(ledger, { admin_1: 'SUPER_ADMIN' });
    const started = srv.realtimeEngine.startBroadcast({ hostUid: 'host_1', hostName: 'H', title: 'live' });
    const streamId = started.stream.id;
    srv.realtimeEngine.streams.clear();

    const res = await post(srv.baseUrl, `/api/admin/streams/${streamId}/end`, 'admin_tok');
    assert.equal(res.status, 200, 'the termination was carried out');
    assert.equal(res.json.streamEnd.streamEnded, false, 'but the answer says the room did not confirm');
    assert.equal(res.json.streamEnd.roomCloseError, 'livekit unavailable');
  } finally {
    await srv.close();
  }
});

test('a host cannot close a room this process has no record of', async () => {
  const srv = await startServer({ customTokens: { host_tok: { uid: 'host_1', name: 'H', isAdmin: false } } });
  try {
    const ledger = await srv.getLedger();
    await ledger.ensureUser({ uid: 'host_1', displayName: 'H', email: 'h@huh.app' });
    const started = srv.realtimeEngine.startBroadcast({ hostUid: 'host_1', hostName: 'H', title: 'live' });
    const streamId = started.stream.id;
    srv.realtimeEngine.streams.clear();
    srv.closedRooms.length = 0;

    const res = await post(srv.baseUrl, `/api/streams/${streamId}/end`, 'host_tok');
    assert.equal(res.status, 404, 'with no record there is nothing to check the host against');
    assert.deepEqual(srv.closedRooms, [], 'and nothing is closed on an unverified claim');
  } finally {
    await srv.close();
  }
});

test('the tracked-ENDED case still reaches the room', async () => {
  const { realtimeEngine, closedRooms } = startEngine();
  const stream = liveStream(realtimeEngine);
  // An earlier failed close left the record ENDED while the room stayed up. endBroadcast returns
  // without touching the closer here, which is why this path used to report success over a live room.
  realtimeEngine.streams.get(stream.id).status = 'ENDED';
  closedRooms.length = 0;

  const ended = await realtimeEngine.endBroadcastForModeration({
    streamId: stream.id,
    actorUid: 'admin_1',
    isAdmin: true,
    allowUntracked: true
  });
  assert.deepEqual(closedRooms, [stream.roomName], 'the room is closed even though the record already ended');
  assert.equal(ended.streamEnded, true);
  assert.equal(ended.tracked, true);
});

async function adult(ledger, uid) {
  await ledger.ensureUser({ uid, displayName: uid, email: `${uid}@huh.app` });
  await ledger.submitAgeVerification({
    uid,
    displayName: uid,
    email: `${uid}@huh.app`,
    dob: '1995-03-15',
    acceptedTermsAt: 1000,
    acceptedPrivacyAt: 1000
  });
  await ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: uid, decision: 'APPROVED' });
}

const EMERGENCY_TOKENS = {
  admin_tok: { uid: 'admin_1', name: 'Admin', isAdmin: true },
  host_tok: { uid: 'host_1', name: 'Host', isAdmin: false },
  viewer_tok: { uid: 'viewer_1', name: 'Viewer', isAdmin: false }
};

test('the emergency stop closes the room and records what happened', async () => {
  const srv = await startServer({ customTokens: EMERGENCY_TOKENS });
  try {
    const ledger = await srv.getLedger();
    await ledger.ensureUser({ uid: 'admin_1', displayName: 'Admin', email: 'a@huh.app' });
    await adult(ledger, 'host_1');
    await adult(ledger, 'viewer_1');
    const created = await post(srv.baseUrl, '/api/streams', 'host_tok');
    const streamId = created.json.stream.id;
    const joined = await post(srv.baseUrl, `/api/streams/${streamId}/join`, 'viewer_tok');
    assert.equal(joined.status, 200);
    srv.closedRooms.length = 0;

    const res = await post(srv.baseUrl, `/api/streams/${streamId}/emergency-stop`, 'viewer_tok');
    assert.equal(res.status, 200);
    assert.deepEqual(srv.closedRooms, [`huh_live_${streamId}`], 'the room is closed');
    assert.equal(res.json.streamEnded, true);
    assert.equal(res.json.sample.actionTaken, 'STREAM_EMERGENCY_STOPPED');
    assert.equal(res.json.report.details, 'EMERGENCY_STOP_TRIGGERED');
  } finally {
    await srv.close();
  }
});

test('an emergency stop whose room close failed says so in the record, not just the response', async () => {
  const srv = await startServer({
    closer: () => ({ ok: false, status: 500, error: 'livekit unavailable' }),
    customTokens: EMERGENCY_TOKENS
  });
  try {
    const ledger = await srv.getLedger();
    await ledger.ensureUser({ uid: 'admin_1', displayName: 'Admin', email: 'a@huh.app' });
    await adult(ledger, 'host_1');
    await adult(ledger, 'viewer_1');
    const created = await post(srv.baseUrl, '/api/streams', 'host_tok');
    const streamId = created.json.stream.id;
    await post(srv.baseUrl, `/api/streams/${streamId}/join`, 'viewer_tok');

    const res = await post(srv.baseUrl, `/api/streams/${streamId}/emergency-stop`, 'viewer_tok');
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, false);
    assert.equal(res.json.streamEnded, false);
    assert.equal(res.json.sample.actionTaken, 'STREAM_EMERGENCY_STOP_FAILED');
    assert.match(res.json.report.details, /^EMERGENCY_STOP_ROOM_STILL_LIVE:/, 'the queue row does not claim a stop that did not happen');
  } finally {
    await srv.close();
  }
});

test('the moderation end refuses an untracked stream with neither flag passed', async () => {
  const { realtimeEngine } = startEngine();
  // Neither allowUntracked nor isAdmin is supplied, and no stream record exists. The defaults must
  // refuse: a widened default is how this route reopens the hole it was written to close, and this
  // is the first line that goes red when someone widens one.
  // The code, not the message: CallEngineError carries STREAM_NOT_FOUND on `.code` and its message
  // is the Arabic text, so a message regex would pass or fail for reasons unrelated to the default.
  await assert.rejects(
    () => realtimeEngine.endBroadcastForModeration({ streamId: 'x', actorUid: 'u' }),
    (err) => err?.code === 'STREAM_NOT_FOUND'
  );
});
