// Who may end a stream through POST /api/streams/:id/end.
//
// The route handed the engine `isAdmin: Boolean(effectiveUser.isAdmin)`, and `isAdmin` means
// `adminRole !== NONE` (the gate in server.js) - so FINANCE_ADMIN and AGENCY_MANAGER, neither of
// which holds STREAM_TERMINATE, took the admin path. The same flag set `allowUntracked`, which closes
// a room by id with no record to check the host against. The emergency-stop sibling reads the
// permission, and this file pins the end route to it, plus the two decisions that go with it: a host
// still ends their own stream, and a caller without the permission ends nobody else's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { seedLedgerAdminRoles } from './helpers/ledgerAdminRoles.js';

// No `isAdmin` on any token: the ledger row is the authority and the route reads the permission off
// it, so a fixture that put the flag on the token would be testing the removed design.
const TOKENS = {
  super_tok: { uid: 'admin_super', name: 'Super' },
  moderation_tok: { uid: 'admin_mod', name: 'Mod' },
  finance_tok: { uid: 'admin_fin', name: 'Fin' },
  agency_tok: { uid: 'admin_agency', name: 'Agency' },
  host_tok: { uid: 'host_1', name: 'Host' },
  stranger_tok: { uid: 'stranger_1', name: 'Stranger' }
};

async function startServer() {
  const closedRooms = [];
  const created = createCallServer({
    env: { LIVEKIT_URL: 'wss://test.livekit.local', LIVEKIT_API_KEY: 'lk_test_key', LIVEKIT_API_SECRET: 'lk-test' },
    tokenVerifier: async (token) => TOKENS[token] || null
  });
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

// One live stream, the four admin roles on the ledger, and the host of that stream.
async function scene() {
  const srv = await startServer();
  const ledger = await srv.getLedger();
  await seedLedgerAdminRoles(ledger, {
    admin_super: 'SUPER_ADMIN',
    admin_mod: 'MODERATION_ADMIN',
    admin_fin: 'FINANCE_ADMIN',
    admin_agency: 'AGENCY_MANAGER'
  });
  for (const uid of ['host_1', 'stranger_1']) await adult(ledger, uid);
  const created = await post(srv.baseUrl, '/api/streams', 'host_tok');
  assert.equal(created.status, 201, JSON.stringify(created.json));
  srv.closedRooms.length = 0;
  return { srv, streamId: created.json.stream.id };
}

// The defect, one case per role that has `isAdmin` without STREAM_TERMINATE. Before this change both
// answered 200 and closed the host's room.
for (const [label, token, uid] of [
  ['a finance admin', 'finance_tok', 'admin_fin'],
  ['an agency manager', 'agency_tok', 'admin_agency'],
  ['a signed-in stranger', 'stranger_tok', 'stranger_1']
]) {
  test(`${label} cannot end a host's stream, and the room stays live`, async () => {
    const { srv, streamId } = await scene();
    try {
      const res = await post(srv.baseUrl, `/api/streams/${streamId}/end`, token);
      assert.equal(res.status, 403, JSON.stringify(res.json));
      assert.equal(res.json.error, 'FORBIDDEN', 'the engine refuses a caller who neither hosts it nor may terminate');
      assert.ok(srv.realtimeEngine.getStream(streamId), 'the stream is still live');
      assert.equal(srv.realtimeEngine.getStream(streamId).status, 'LIVE');
      assert.deepEqual(srv.closedRooms, [], 'no room was closed');
      const ledger = await srv.getLedger();
      assert.equal(
        ledger.auditLogs.filter((e) => e.action === 'STREAM_ENDED').length,
        0,
        `no end is recorded for ${uid}`
      );
    } finally {
      await srv.close();
    }
  });
}

test('a role holding STREAM_TERMINATE ends someone else\'s stream as an admin', async () => {
  const { srv, streamId } = await scene();
  try {
    const res = await post(srv.baseUrl, `/api/streams/${streamId}/end`, 'moderation_tok');
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.stream.status, 'ENDED');
    assert.equal(res.json.stream.endedByRole, 'ADMIN', 'the record says an admin ended it');
    assert.deepEqual(
      srv.closedRooms,
      [{ roomName: `huh_live_${streamId}`, end: { streamId, endedByRole: 'ADMIN', endedByUid: 'admin_mod' } }],
      'the engine was told to close that room as an admin end'
    );
  } finally {
    await srv.close();
  }
});

test('the host still ends their own stream, and it is recorded as HOST', async () => {
  const { srv, streamId } = await scene();
  try {
    const res = await post(srv.baseUrl, `/api/streams/${streamId}/end`, 'host_tok');
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.stream.endedByRole, 'HOST', 'the host path is unchanged');
    assert.deepEqual(
      srv.closedRooms,
      [{ roomName: `huh_live_${streamId}`, end: { streamId, endedByRole: 'HOST', endedByUid: 'host_1' } }]
    );
  } finally {
    await srv.close();
  }
});

// `allowUntracked` is the half of the defect a record cannot catch: with no stream row there is
// nothing to check the caller against, so only a caller that may end any stream may close it.
test('an untracked room is closable by STREAM_TERMINATE and by nobody else', async () => {
  const { srv } = await scene();
  try {
    const untrackedId = 'stream_untracked_1';

    const finance = await post(srv.baseUrl, `/api/streams/${untrackedId}/end`, 'finance_tok');
    assert.equal(finance.status, 404, JSON.stringify(finance.json));
    assert.equal(finance.json.error, 'STREAM_NOT_FOUND');
    assert.deepEqual(srv.closedRooms, [], 'a finance admin cannot close a room it cannot see a record for');

    const admin = await post(srv.baseUrl, `/api/streams/${untrackedId}/end`, 'moderation_tok');
    assert.equal(admin.status, 200, JSON.stringify(admin.json));
    assert.equal(admin.json.streamEnd.streamEnded, true);
    assert.deepEqual(
      srv.closedRooms,
      [{ roomName: `huh_live_${untrackedId}`, end: { streamId: untrackedId, endedByRole: 'ADMIN', endedByUid: 'admin_mod' } }],
      'the permission keeps the untracked ability it had'
    );
  } finally {
    await srv.close();
  }
});
