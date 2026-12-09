// Who pulled the emergency stop, and who is allowed to.
//
// The route passed `isAdmin: true` to the engine for every caller it admitted - an admin, or a
// viewer inside the stream with a per-user budget - and the engine derives the end's role from that
// flag. So a viewer's safety stop was recorded as an ADMIN end: the audit trail said an
// administrator ended someone's stream when a viewer did. The flag also stood in for the permission,
// so an admin role without STREAM_TERMINATE (finance) would have taken the admin path here.
//
// The engine now takes "may end a stream you do not host" (`allowNonHost`) and "what the record
// says" (`endedByRole`) as separate inputs, and the route passes the caller's real authority.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { seedLedgerAdminRoles } from './helpers/ledgerAdminRoles.js';

const TOKENS = {
  super_tok: { uid: 'admin_super', name: 'Super', isAdmin: true },
  moderation_tok: { uid: 'admin_mod', name: 'Mod', isAdmin: true },
  finance_tok: { uid: 'admin_fin', name: 'Fin', isAdmin: true },
  host_tok: { uid: 'host_1', name: 'Host', isAdmin: false },
  viewer_tok: { uid: 'viewer_1', name: 'Viewer', isAdmin: false }
};

async function startServer() {
  const closedRooms = [];
  const created = createCallServer({
    env: { LIVEKIT_URL: 'wss://test.livekit.local', LIVEKIT_API_KEY: 'lk_test_key', LIVEKIT_API_SECRET: 'lk-test' },
    tokenVerifier: async (token) => TOKENS[token] || null
  });
  // The engine's own close call, captured where it happens: the room it named and what the end was
  // for. This is the evidence that the engine was told to end that room as that role - an HTTP answer
  // saying "ended" would only prove the route said so.
  created.realtimeEngine.roomCloser = async (roomName, end) => {
    closedRooms.push({ roomName, end: end || null });
    return { ok: true };
  };
  const server = await new Promise((resolve) => {
    created.server.listen(0, '127.0.0.1', () => resolve(created.server));
  });
  return {
    closedRooms,
    realtimeEngine: created.realtimeEngine,
    getLedger: created.getLedger,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => server.close(r))
  };
}

const post = async (baseUrl, path, token) => {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
};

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
  await ledger.reviewAgeVerification({ reviewerUid: 'admin_super', targetUid: uid, decision: 'APPROVED' });
}

// One live stream with a viewer in it, and the roles the ledger holds. The token's isAdmin is not
// the authority: the role on the ledger row is, and the route has to read the permission off it.
async function scene() {
  const srv = await startServer();
  const ledger = await srv.getLedger();
  await seedLedgerAdminRoles(ledger, {
    admin_super: 'SUPER_ADMIN',
    admin_mod: 'MODERATION_ADMIN',
    admin_fin: 'FINANCE_ADMIN'
  });
  await adult(ledger, 'host_1');
  await adult(ledger, 'viewer_1');
  const created = await post(srv.baseUrl, '/api/streams', 'host_tok');
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const streamId = created.json.stream.id;
  const joined = await post(srv.baseUrl, `/api/streams/${streamId}/join`, 'viewer_tok');
  assert.equal(joined.status, 200, JSON.stringify(joined.json));
  srv.closedRooms.length = 0;
  return { srv, streamId };
}

test("a viewer's emergency stop ends the room and the record says a viewer did it", async () => {
  const { srv, streamId } = await scene();
  try {
    const res = await post(srv.baseUrl, `/api/streams/${streamId}/emergency-stop`, 'viewer_tok');
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.streamEnded, true, 'the safety control still ends the room');
    assert.deepEqual(
      srv.closedRooms,
      [{
        roomName: `huh_live_${streamId}`,
        end: { streamId, endedByRole: 'VIEWER_EMERGENCY_STOP', endedByUid: 'viewer_1' }
      }],
      "the engine was told to close that room, as the viewer's emergency stop"
    );
    assert.equal(res.json.stream.endedByRole, 'VIEWER_EMERGENCY_STOP', 'the record names the viewer, not an admin');
    // The uid stays off the payload every viewer of the room can read - that rule predates this
    // change and it is why the audit row is the place the actor is proven, below.
    assert.equal(res.json.stream.endedByUid, null);
    assert.equal(res.json.stream.status, 'ENDED');
    assert.equal(res.json.report.reportType, 'EMERGENCY_STREAM_STOP');
    assert.equal(res.json.sample.actionTaken, 'STREAM_EMERGENCY_STOPPED');
    const ledger = await srv.getLedger();
    const row = ledger.auditLogs.filter((e) => e.action === 'STREAM_ENDED').pop();
    assert.equal(row.actorUid, 'viewer_1', 'the audit row names the viewer who pulled it');
    assert.equal(row.details.endedRole, 'VIEWER_EMERGENCY_STOP', 'and carries the same role as the record');
  } finally {
    await srv.close();
  }
});

test('a role holding STREAM_TERMINATE ends it as an admin', async () => {
  const { srv, streamId } = await scene();
  try {
    const res = await post(srv.baseUrl, `/api/streams/${streamId}/emergency-stop`, 'moderation_tok');
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.streamEnded, true);
    assert.deepEqual(
      srv.closedRooms,
      [{
        roomName: `huh_live_${streamId}`,
        end: { streamId, endedByRole: 'ADMIN', endedByUid: 'admin_mod' }
      }],
      'the engine was told to close that room, as an admin end'
    );
    assert.equal(res.json.stream.endedByRole, 'ADMIN', 'a moderation admin ending it is an admin end');
    const ledger = await srv.getLedger();
    const row = ledger.auditLogs.filter((e) => e.action === 'STREAM_ENDED').pop();
    assert.equal(row.actorUid, 'admin_mod', 'the audit row names the admin who ended it');
  } finally {
    await srv.close();
  }
});

test('a finance admin has isAdmin but not STREAM_TERMINATE, and is refused', async () => {
  const { srv, streamId } = await scene();
  try {
    const res = await post(srv.baseUrl, `/api/streams/${streamId}/emergency-stop`, 'finance_tok');
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.json.error, 'NOT_A_VIEWER', 'no termination permission and not watching: refused as a stranger');
    assert.ok(srv.realtimeEngine.getStream(streamId), 'and the stream is still live');
    assert.deepEqual(srv.closedRooms, [], 'nothing was closed');
  } finally {
    await srv.close();
  }
});

test('the host is still told to end their own stream, and the host end records HOST', async () => {
  const { srv, streamId } = await scene();
  try {
    const refused = await post(srv.baseUrl, `/api/streams/${streamId}/emergency-stop`, 'host_tok');
    assert.equal(refused.status, 400);
    assert.equal(refused.json.error, 'HOST_CANNOT_EMERGENCY_STOP');

    const ended = await post(srv.baseUrl, `/api/streams/${streamId}/end`, 'host_tok');
    assert.equal(ended.status, 200, JSON.stringify(ended.json));
    assert.equal(ended.json.stream.endedByRole, 'HOST', "the host's own end is unchanged");
    assert.equal(ended.json.streamEnd.streamEnded, true);
    assert.deepEqual(
      srv.closedRooms,
      [{
        roomName: `huh_live_${streamId}`,
        end: { streamId, endedByRole: 'HOST', endedByUid: 'host_1' }
      }],
      "the engine was told to close that room, as the host's own end"
    );
  } finally {
    await srv.close();
  }
});

test('the engine keeps the old role for a caller that passes neither new input', async () => {
  const created = createCallServer({
    env: { LIVEKIT_URL: 'wss://test.livekit.local', LIVEKIT_API_KEY: 'lk_test_key', LIVEKIT_API_SECRET: 'lk-test' },
    tokenVerifier: async () => null
  });
  const engine = created.realtimeEngine;
  const started = engine.startBroadcast({ hostUid: 'host_x', hostName: 'H', title: 'live' });
  const streamId = started.stream.id;
  const closeCalls = [];
  engine.roomCloser = async (roomName, end) => {
    closeCalls.push({ roomName, end: end || null });
    return { ok: true };
  };
  const asAdmin = await engine.endBroadcastForModeration({ streamId, actorUid: 'admin_x', isAdmin: true, allowUntracked: true });
  assert.equal(asAdmin.stream.endedByRole, 'ADMIN', 'isAdmin alone still means ADMIN');
  assert.deepEqual(
    closeCalls.pop(),
    { roomName: `huh_live_${streamId}`, end: { streamId, endedByRole: 'ADMIN', endedByUid: 'admin_x' } },
    'the engine itself names the room and the role on the close call'
  );

  const second = engine.startBroadcast({ hostUid: 'host_y', hostName: 'H', title: 'live' });
  const asHost = await engine.endBroadcastForModeration({ streamId: second.stream.id, actorUid: 'host_y' });
  assert.equal(asHost.stream.endedByRole, 'HOST', 'and no flag still means HOST');

  // A non-host with neither flag is still refused: allowNonHost is opt-in, not a widened default.
  const third = engine.startBroadcast({ hostUid: 'host_z', hostName: 'H', title: 'live' });
  await assert.rejects(
    () => engine.endBroadcastForModeration({ streamId: third.stream.id, actorUid: 'stranger' }),
    (err) => err?.code === 'FORBIDDEN'
  );
});
