// The engine paths that end a broadcast without going through the moderation helper wrote no audit
// row: a host leaving the room, the two sweeps, and a suspension. "Who stopped this room" had no
// answer for the endings that happen most. This covers the two that a person causes - the host's own
// leave and an admin's suspension - plus the dedupe that keeps one stream end one row when a route
// ending and an engine ending race on the same stream.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

const env = {
  LIVEKIT_URL: 'wss://test.livekit.local',
  LIVEKIT_API_KEY: 'lk_test_key',
  LIVEKIT_API_SECRET: 'lk-test',
  FIRST_PURCHASE_BONUS_PERCENT: '0',
  RANK_GIFT_DISCOUNT_ENABLED: 'false'
};

const tokens = {
  host_tok: { uid: 'host_1', name: 'Host', email: 'h@huh.app', isAdmin: false },
  viewer_tok: { uid: 'viewer_1', name: 'Viewer', email: 'v@huh.app', isAdmin: false },
  admin_tok: { uid: 'admin_1', name: 'Admin', email: 'a@huh.app', isAdmin: true, adminRole: 'SUPER_ADMIN' }
};

async function startServer() {
  const closedRooms = [];
  const { server, realtimeEngine, getLedger } = createCallServer({
    env,
    tokenVerifier: async (token) => tokens[token] || null
  });
  realtimeEngine.roomCloser = async (roomName) => {
    closedRooms.push(roomName);
    return { ok: true };
  };
  const ledger = await getLedger();
  seedLedgerAdminRolesSync(ledger, { admin_1: 'SUPER_ADMIN' });
  for (const uid of ['host_1', 'viewer_1']) {
    await ledger.ensureUser({ uid, displayName: uid, email: `${uid}@huh.app` });
    await ledger.submitAgeVerification({
      uid, displayName: uid, email: `${uid}@huh.app`, dob: '1999-03-15',
      acceptedTermsAt: 1000, acceptedPrivacyAt: 1000
    });
    await ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: uid, decision: 'APPROVED' });
  }
  const baseUrl = await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
  });
  return { baseUrl, ledger, realtimeEngine, closedRooms, close: () => new Promise((r) => server.close(r)) };
}

async function api(baseUrl, path, { method = 'GET', token = null, body = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

async function startStream(srv, token = 'host_tok') {
  const started = await api(srv.baseUrl, '/api/streams', { method: 'POST', token, body: { title: 'بث', category: 'تعارف وسوالف' } });
  assert.equal(started.status, 201, JSON.stringify(started.json));
  return started.json.stream.id;
}

test('a host leaving the room ends the broadcast and writes the row, with the host as the actor', async () => {
  const srv = await startServer();
  try {
    const streamId = await startStream(srv);
    const left = await api(srv.baseUrl, `/api/streams/${streamId}/leave`, { method: 'POST', token: 'host_tok' });
    assert.equal(left.status, 200, JSON.stringify(left.json));
    assert.equal(left.json.stream.status, 'ENDED', 'the host leaving ends the broadcast');
    assert.equal(srv.closedRooms.length, 1, 'and the room was closed');

    const rows = await srv.ledger.getAuditLogs({ action: 'STREAM_ENDED' });
    assert.equal(rows.length, 1, `one ending is one row, got ${rows.length}`);
    assert.equal(rows[0].targetId, streamId);
    assert.equal(rows[0].actorUid, 'host_1', 'the host ended its own room, so the host is the actor');
    assert.equal(rows[0].details.reason, 'HOST_LEFT');
    assert.equal(rows[0].details.endedRole, 'HOST');
    assert.equal(rows[0].details.endedHostUid, 'host_1');
    assert.equal(rows[0].details.path, 'LEAVE_BROADCAST');
    assert.equal(rows[0].details.dedupeKey, `stream-ended:${streamId}`);
  } finally {
    await srv.close();
  }
});

test('a viewer leaving a live broadcast writes no row, because nothing ended', async () => {
  const srv = await startServer();
  try {
    const streamId = await startStream(srv);
    const joined = await api(srv.baseUrl, `/api/streams/${streamId}/join`, { method: 'POST', token: 'viewer_tok' });
    assert.equal(joined.status, 200, JSON.stringify(joined.json));
    const left = await api(srv.baseUrl, `/api/streams/${streamId}/leave`, { method: 'POST', token: 'viewer_tok' });
    assert.equal(left.status, 200, JSON.stringify(left.json));
    assert.equal(left.json.stream.status, 'LIVE', 'the broadcast is still live');
    assert.equal((await srv.ledger.getAuditLogs({ action: 'STREAM_ENDED' })).length, 0, 'no row for a viewer leaving');
  } finally {
    await srv.close();
  }
});

test('a suspension that ends a broadcast names the admin who did it, not the host', async () => {
  const srv = await startServer();
  try {
    const streamId = await startStream(srv);
    const suspended = await api(srv.baseUrl, '/api/admin/users/host_1/status', {
      method: 'POST',
      token: 'admin_tok',
      body: { status: 'SUSPENDED', reason: 'abuse' }
    });
    assert.equal(suspended.status, 200, JSON.stringify(suspended.json));

    const rows = await srv.ledger.getAuditLogs({ action: 'STREAM_ENDED' });
    assert.equal(rows.length, 1, `one ending is one row, got ${rows.length}`);
    assert.equal(rows[0].targetId, streamId);
    assert.equal(rows[0].actorUid, 'admin_1', 'the admin whose request suspended the account is the actor');
    assert.notEqual(rows[0].actorUid, 'host_1', 'the host did not end this room');
    assert.equal(rows[0].details.endedRole, 'ADMIN');
    assert.equal(rows[0].details.reason, 'ADMIN_STATUS_SUSPENDED');
    assert.equal(rows[0].details.path, 'TERMINATE_USER_SESSIONS');
  } finally {
    await srv.close();
  }
});

test('a host leave followed by a moderation end is still one row for one end', async () => {
  const srv = await startServer();
  try {
    const streamId = await startStream(srv);
    const left = await api(srv.baseUrl, `/api/streams/${streamId}/leave`, { method: 'POST', token: 'host_tok' });
    assert.equal(left.status, 200, JSON.stringify(left.json));
    // The room is already down; a moderator closing it afterwards is the same end, not a second one.
    const ended = await api(srv.baseUrl, `/api/admin/streams/${streamId}/end`, { method: 'POST', token: 'admin_tok', body: { reason: 'ADMIN_TERMINATED' } });
    assert.equal(ended.status, 200, JSON.stringify(ended.json));
    const rows = await srv.ledger.getAuditLogs({ action: 'STREAM_ENDED' });
    assert.equal(rows.length, 1, `one stream end is one row, got ${rows.length}`);
    assert.equal(rows[0].details.dedupeKey, `stream-ended:${streamId}`);
  } finally {
    await srv.close();
  }
});
