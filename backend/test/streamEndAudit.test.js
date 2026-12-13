// A broadcast ended by a moderator and one ended by its own host read the same afterwards: the
// record carried the end reason and nothing about the person, so "who stopped this room" could not
// be answered. The end now names its actor on the record and in an audit row, written once per
// stream end by the one helper every ending route goes through.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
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
  admin_tok: { uid: 'admin_1', name: 'Admin', email: 'a@huh.app', isAdmin: true, adminRole: 'SUPER_ADMIN' }
};

async function startServer({ hostIsStaff = false } = {}) {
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
  seedLedgerAdminRolesSync(ledger, { admin_1: 'SUPER_ADMIN', ...(hostIsStaff ? { host_1: 'MODERATION_ADMIN' } : {}) });
  await ledger.ensureUser({ uid: 'host_1', displayName: 'Host', email: 'h@huh.app' });
  await ledger.submitAgeVerification({
    uid: 'host_1', displayName: 'Host', email: 'h@huh.app', dob: '1999-03-15',
    acceptedTermsAt: 1000, acceptedPrivacyAt: 1000
  });
  await ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: 'host_1', decision: 'APPROVED' });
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

test('ending a stream records who ended it, once', async () => {
  const srv = await startServer();
  try {
    const started = await api(srv.baseUrl, '/api/streams', { method: 'POST', token: 'host_tok', body: { title: 'بث', category: 'تعارف وسوالف' } });
    assert.equal(started.status, 201, JSON.stringify(started.json));
    const streamId = started.json.stream.id;

    const ended = await api(srv.baseUrl, `/api/streams/${streamId}/end`, { method: 'POST', token: 'host_tok' });
    assert.equal(ended.status, 200, JSON.stringify(ended.json));
    assert.equal(ended.json.stream.endedByUid, 'host_1', 'the answer says who ended it');
    assert.equal(ended.json.stream.endedByRole, 'HOST');
    assert.equal(ended.json.stream.endReason, 'HOST_ENDED');

    const rows = await srv.ledger.getAuditLogs({ action: 'STREAM_ENDED' });
    assert.equal(rows.length, 1, `one stream end is one row, got ${rows.length}`);
    assert.equal(rows[0].actorUid, 'host_1');
    assert.equal(rows[0].targetId, streamId);
    assert.equal(rows[0].details.reason, 'HOST_ENDED');
    assert.equal(rows[0].details.endedRole, 'HOST');
    assert.equal(rows[0].details.endedHostUid, 'host_1');
    assert.equal(rows[0].details.dedupeKey, `stream-ended:${streamId}`);

    // Ending it again is not a second end: the room is already down and the trail keeps one line.
    const again = await api(srv.baseUrl, `/api/streams/${streamId}/end`, { method: 'POST', token: 'host_tok' });
    assert.equal(again.status, 200);
    assert.equal((await srv.ledger.getAuditLogs({ action: 'STREAM_ENDED' })).length, 1, 'still one row');
  } finally {
    await srv.close();
  }
});

test('an admin ending a stream through the route is recorded as the admin, not as the host', async () => {
  // Through the route, not the engine function: calling endBroadcastForModeration directly would
  // prove the record fields and never exercise the audit row, because the row is written by the
  // server's helper.
  const srv = await startServer();
  try {
    const started = await api(srv.baseUrl, '/api/streams', { method: 'POST', token: 'host_tok', body: { title: 'بث', category: 'تعارف وسوالف' } });
    const streamId = started.json.stream.id;
    const ended = await api(srv.baseUrl, `/api/admin/streams/${streamId}/end`, { method: 'POST', token: 'admin_tok' });
    assert.equal(ended.status, 200, JSON.stringify(ended.json));
    assert.equal(ended.json.streamEnd.streamEnded, true, JSON.stringify(ended.json));

    const rows = await srv.ledger.getAuditLogs({ action: 'STREAM_ENDED' });
    assert.equal(rows.length, 1, `one end is one row, got ${rows.length}`);
    assert.equal(rows[0].actorUid, 'admin_1', 'the admin who ended it, not the host');
    assert.equal(rows[0].details.endedRole, 'ADMIN');
    assert.equal(rows[0].details.reason, 'ADMIN_TERMINATED');
    assert.equal(rows[0].details.endedHostUid, 'host_1', "and which room's host lost it");
    // The payload every viewer of that room can read says a moderator closed it, and not which one.
    assert.equal(ended.json.stream.endedByRole, 'ADMIN');
    assert.equal(ended.json.stream.endedByUid, null, 'the admin identity stays in the audit row');
  } finally {
    await srv.close();
  }
});

test('the regular end route records ADMIN_TERMINATED when staff end a stream they do not host', async () => {
  const srv = await startServer();
  try {
    const started = await api(srv.baseUrl, '/api/streams', { method: 'POST', token: 'host_tok', body: { title: 'بث', category: 'تعارف وسوالف' } });
    assert.equal(started.status, 201, JSON.stringify(started.json));
    const streamId = started.json.stream.id;
    const ended = await api(srv.baseUrl, `/api/streams/${streamId}/end`, { method: 'POST', token: 'admin_tok' });
    assert.equal(ended.status, 200, JSON.stringify(ended.json));
    assert.equal(ended.json.streamEnd.streamEnded, true);
    assert.equal(ended.json.stream.endReason, 'ADMIN_TERMINATED');
    assert.equal(ended.json.stream.endedByRole, 'ADMIN');
    assert.equal(ended.json.stream.endedByUid, null);

    const rows = await srv.ledger.getAuditLogs({ action: 'STREAM_ENDED' });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].targetId, streamId);
    assert.equal(rows[0].actorUid, 'admin_1');
    assert.equal(rows[0].details.reason, 'ADMIN_TERMINATED');
    assert.equal(rows[0].details.endedRole, 'ADMIN');
    assert.equal(rows[0].details.endedHostUid, 'host_1');
  } finally {
    await srv.close();
  }
});

test('a host with STREAM_TERMINATE still records HOST_ENDED on their own stream', async () => {
  const srv = await startServer({ hostIsStaff: true });
  try {
    const started = await api(srv.baseUrl, '/api/streams', { method: 'POST', token: 'host_tok', body: { title: 'بث', category: 'تعارف وسوالف' } });
    assert.equal(started.status, 201, JSON.stringify(started.json));
    const streamId = started.json.stream.id;
    const ended = await api(srv.baseUrl, `/api/streams/${streamId}/end`, { method: 'POST', token: 'host_tok' });
    assert.equal(ended.status, 200, JSON.stringify(ended.json));
    assert.equal(ended.json.stream.endReason, 'HOST_ENDED');
    assert.equal(ended.json.stream.endedByRole, 'HOST');

    const rows = await srv.ledger.getAuditLogs({ action: 'STREAM_ENDED' });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].actorUid, 'host_1');
    assert.equal(rows[0].details.reason, 'HOST_ENDED');
    assert.equal(rows[0].details.endedRole, 'HOST');
  } finally {
    await srv.close();
  }
});

test('the stream-end audit store refuses a row with no actor or no stream', async () => {
  const ledger = new MemoryLedgerStore({ env: {} });
  await assert.rejects(() => ledger.recordStreamEndedAudit({ actorUid: '  ', streamId: 's1' }), /AUDIT_ACTOR_REQUIRED|فاعلاً/);
  await assert.rejects(() => ledger.recordStreamEndedAudit({ actorUid: 'admin_1', streamId: '  ' }), /AUDIT_TARGET_REQUIRED|معرّف البث/);
  assert.equal((await ledger.getAuditLogs({ action: 'STREAM_ENDED' })).length, 0, 'and writes nothing');
});

test('the store keeps one row per stream end', async () => {
  const ledger = new MemoryLedgerStore({ env: {} });
  const first = await ledger.recordStreamEndedAudit({ actorUid: 'admin_1', streamId: 's1', details: { reason: 'EMERGENCY_STOP' } });
  const second = await ledger.recordStreamEndedAudit({ actorUid: 'admin_1', streamId: 's1', details: { reason: 'EMERGENCY_STOP' } });
  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
  const rows = await ledger.getAuditLogs({ action: 'STREAM_ENDED' });
  assert.equal(rows.length, 1, `one end is one row, got ${rows.length}`);
  assert.equal(rows[0].actorUid, 'admin_1', 'and it names the first actor');
});
