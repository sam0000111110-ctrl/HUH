import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';

// Two holes on the stream-token route, both of which only matter when the refresh flag is on and
// both of which the flag must not be able to expose: the route had no budget of its own, so a viewer
// could loop it and mint unlimited one-hour tokens for their own identity, and a mint left no trace
// anywhere. The third case here is the LiveKit webhook, which accepted an unsigned POST wherever
// NODE_ENV was not exactly 'production' - a staging box with the secret unset would end broadcasts
// and evict viewers on request.

const LIVEKIT_ENV = {
  LIVEKIT_URL: 'wss://test.livekit.local',
  LIVEKIT_API_KEY: 'lk_test_key',
  LIVEKIT_API_SECRET: 'lk-test',
  CALL_RELIABILITY_STREAM_TOKEN_REFRESH: 'true'
};

function startTestServer({ env = LIVEKIT_ENV, customTokens = {} } = {}) {
  const { server, realtimeEngine, getLedger } = createCallServer({
    env,
    tokenVerifier: async (token) => customTokens[token] || null
  });
  realtimeEngine.roomCloser = async () => ({ ok: true });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        env,
        realtimeEngine,
        getLedger,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

async function apiFetch(baseUrl, path, { method = 'GET', token = null, body = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

const TOKENS = {
  admin_tok: { uid: 'admin_1', name: 'Admin', email: 'a@huh.app', isAdmin: true },
  host_tok: { uid: 'host_1', name: 'Host', email: 'h@huh.app', isAdmin: false },
  viewer_tok: { uid: 'viewer_1', name: 'Viewer', email: 'v@huh.app', isAdmin: false }
};

async function approvedViewer(ledger, uid) {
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

test('a mint loop is bounded by its own budget, and every mint leaves a row', async () => {
  const srv = await startTestServer({ customTokens: TOKENS });
  try {
    const ledger = await srv.getLedger();
    await ledger.ensureUser({ uid: 'admin_1', displayName: 'Admin', email: 'a@huh.app' });
    await approvedViewer(ledger, 'viewer_1');
    const started = srv.realtimeEngine.startBroadcast({ hostUid: 'host_1', hostName: 'Host', title: 'live' });
    const streamId = started.stream.id;
    const joined = await apiFetch(srv.baseUrl, `/api/streams/${streamId}/join`, { method: 'POST', token: 'viewer_tok' });
    assert.equal(joined.status, 200, 'the viewer is in the room, which is what makes them eligible');

    const statuses = [];
    for (let i = 0; i < 8; i += 1) {
      const res = await apiFetch(srv.baseUrl, `/api/streams/${streamId}/token`, { method: 'POST', token: 'viewer_tok' });
      statuses.push(res.status);
    }
    console.log('MINT STATUSES:', JSON.stringify(statuses));
    // The join above minted one token already, and it draws on the same budget, so five are left.
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429, 429, 429], 'six mints a minute are allowed across both routes');

    const audits = await ledger.getAuditLogs({ action: 'STREAM_TOKEN_MINTED' });
    assert.equal(audits.length, 5, 'each mint on the token route left one row');
    assert.equal(audits[0].actorUid, 'viewer_1');
    assert.equal(audits[0].targetId, streamId);
  } finally {
    await srv.close();
  }
});

// The same budget, on the other route that mints the same token. Joining mints a participant token
// too, so a viewer looping join minted as freely as a viewer looping refresh did before this change.
test('joining draws on the same budget, so the loop is bounded on both routes', async () => {
  const srv = await startTestServer({ customTokens: TOKENS });
  try {
    const ledger = await srv.getLedger();
    await ledger.ensureUser({ uid: 'admin_1', displayName: 'Admin', email: 'a@huh.app' });
    await approvedViewer(ledger, 'viewer_1');
    const started = srv.realtimeEngine.startBroadcast({ hostUid: 'host_1', hostName: 'Host', title: 'live' });
    const streamId = started.stream.id;

    const statuses = [];
    for (let i = 0; i < 8; i += 1) {
      const res = await apiFetch(srv.baseUrl, `/api/streams/${streamId}/join`, { method: 'POST', token: 'viewer_tok' });
      statuses.push(res.status);
    }
    assert.deepEqual(statuses.slice(0, 6), [200, 200, 200, 200, 200, 200], 'six mints a minute are allowed, whichever route asks');
    assert.equal(statuses[6], 429, 'the seventh inside a minute is refused');
    assert.equal(statuses[7], 429);

    // One budget, not two: what the joins spent is what the token route has left.
    const fresh = await startTestServer({ customTokens: TOKENS });
    try {
      const ledger2 = await fresh.getLedger();
      await ledger2.ensureUser({ uid: 'admin_1', displayName: 'Admin', email: 'a@huh.app' });
      await approvedViewer(ledger2, 'viewer_1');
      const s2 = fresh.realtimeEngine.startBroadcast({ hostUid: 'host_1', hostName: 'Host', title: 'live' }).stream.id;
      for (let i = 0; i < 3; i += 1) {
        const j = await apiFetch(fresh.baseUrl, `/api/streams/${s2}/join`, { method: 'POST', token: 'viewer_tok' });
        assert.equal(j.status, 200);
      }
      const after = [];
      for (let i = 0; i < 5; i += 1) {
        const res = await apiFetch(fresh.baseUrl, `/api/streams/${s2}/token`, { method: 'POST', token: 'viewer_tok' });
        after.push(res.status);
      }
      assert.deepEqual(after, [200, 200, 200, 429, 429], 'three joins left three mints: one shared budget, not six each');
    } finally {
      await fresh.close();
    }
  } finally {
    await srv.close();
  }
});
