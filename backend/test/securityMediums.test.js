import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';

function startTestServer({ rtdnSecret = 'rtdn_test_secret' } = {}) {
  const env = {
    LIVEKIT_URL: 'wss://test.livekit.local',
    LIVEKIT_API_KEY: 'lk_test_key',
    LIVEKIT_API_SECRET: 'lk-test',
    PLAY_RTDN_SECRET: rtdnSecret
  };
  const tokens = {
    host_tok: { uid: 'sec_host', name: 'Host', email: 'host@huh.app', isAdmin: false },
    viewer_tok: { uid: 'sec_viewer', name: 'Viewer', email: 'viewer@huh.app', isAdmin: false },
    other_tok: { uid: 'sec_other', name: 'Other', email: 'other@huh.app', isAdmin: false }
  };
  const { server, getLedger, realtimeEngine } = createCallServer({
    env,
    tokenVerifier: async (token) => tokens[token] || null
  });
  realtimeEngine.roomCloser = async () => ({ ok: true });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        getLedger,
        realtimeEngine,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

async function api(baseUrl, method, path, token, body = null, headers = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers
    },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

async function fundAdult(ledger, uid) {
  await ledger.creditPlayPurchase({
    uid,
    packageId: 'pkg_100',
    productId: 'ayer_coins_100',
    coinsCredited: 40,
    priceUsd: 0.99,
    purchaseToken: `ptok_${uid}`
  });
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

test('the RTDN webhook takes its secret from the header only', async () => {
  const srv = await startTestServer();
  try {
    // A secret in the query string ends up in proxy logs, so it is not accepted.
    const viaQuery = await api(
      srv.baseUrl,
      'POST',
      '/api/billing/webhook/play-rtdn?secret=rtdn_test_secret',
      null,
      { message: {} }
    );
    assert.equal(viaQuery.status, 401, 'the query-string secret must be rejected');

    const wrongHeader = await api(
      srv.baseUrl,
      'POST',
      '/api/billing/webhook/play-rtdn',
      null,
      { message: {} },
      { 'x-rtdn-secret': 'not_the_secret' }
    );
    assert.equal(wrongHeader.status, 401);

    const viaHeader = await api(
      srv.baseUrl,
      'POST',
      '/api/billing/webhook/play-rtdn',
      null,
      { message: {} },
      { 'x-rtdn-secret': 'rtdn_test_secret' }
    );
    assert.ok(viaHeader.status < 400, `a valid header must be accepted, got ${viaHeader.status}`);
  } finally {
    await srv.close();
  }
});

test('emergency stop is a viewer action, not a remote kill switch', async () => {
  const srv = await startTestServer();
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'sec_host');
    await fundAdult(ledger, 'sec_viewer');
    await fundAdult(ledger, 'sec_other');

    const created = await api(srv.baseUrl, 'POST', '/api/streams', 'host_tok', { title: 'بث اختبار' });
    assert.equal(created.status, 201);
    const streamId = created.json.stream.id;

    // A stranger who is not watching cannot end someone's stream.
    const stranger = await api(
      srv.baseUrl,
      'POST',
      `/api/streams/${streamId}/emergency-stop`,
      'other_tok',
      { reason: 'إزعاج' }
    );
    assert.equal(stranger.status, 403);
    assert.equal(stranger.json.error, 'NOT_A_VIEWER');
    assert.ok(srv.realtimeEngine.getStream(streamId), 'the stream must still be live');

    // The host ends their own stream with the normal end call, not this one.
    const host = await api(
      srv.baseUrl,
      'POST',
      `/api/streams/${streamId}/emergency-stop`,
      'host_tok',
      { reason: 'إزعاج' }
    );
    assert.equal(host.status, 400);
    assert.equal(host.json.error, 'HOST_CANNOT_EMERGENCY_STOP');

    // A real viewer still can, and it still records the report and sample.
    const joined = await api(srv.baseUrl, 'POST', `/api/streams/${streamId}/join`, 'viewer_tok', {
      viewerName: 'Viewer'
    });
    assert.equal(joined.status, 200, JSON.stringify(joined.json));
    const viewer = await api(
      srv.baseUrl,
      'POST',
      `/api/streams/${streamId}/emergency-stop`,
      'viewer_tok',
      { reason: 'تهديد' }
    );
    assert.equal(viewer.status, 200, JSON.stringify(viewer.json));
    assert.equal(viewer.json.streamEnded, true);
    assert.equal(viewer.json.report.reportType, 'EMERGENCY_STREAM_STOP');
  } finally {
    await srv.close();
  }
});

test('emergency stop is rate limited per user', async () => {
  const srv = await startTestServer();
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'sec_host');
    await fundAdult(ledger, 'sec_viewer');

    let lastStatus = 0;
    for (let i = 0; i < 4; i += 1) {
      const created = await api(srv.baseUrl, 'POST', '/api/streams', 'host_tok', { title: `بث ${i}` });
      assert.equal(created.status, 201);
      const streamId = created.json.stream.id;
      const joined = await api(srv.baseUrl, 'POST', `/api/streams/${streamId}/join`, 'viewer_tok', {
        viewerName: 'Viewer'
      });
      assert.equal(joined.status, 200);
      const stop = await api(
        srv.baseUrl,
        'POST',
        `/api/streams/${streamId}/emergency-stop`,
        'viewer_tok',
        { reason: 'سبب' }
      );
      lastStatus = stop.status;
      if (i < 3) {
        assert.equal(stop.status, 200, `stop ${i + 1} should be allowed`);
      }
    }
    assert.equal(lastStatus, 429, 'the fourth stop in an hour is refused');
  } finally {
    await srv.close();
  }
});

test('a direct call cannot reach someone who blocked you, or someone you blocked', async () => {
  const srv = await startTestServer();
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'sec_host');
    await fundAdult(ledger, 'sec_viewer');
    await fundAdult(ledger, 'sec_other');

    // sec_viewer blocked sec_host: sec_host can no longer ring them.
    await ledger.blockUser({ blockerUid: 'sec_viewer', blockedUid: 'sec_host' });
    const blockedCall = await api(srv.baseUrl, 'POST', '/api/calls/initiate', 'host_tok', {
      calleeId: 'sec_viewer',
      callType: 'AUDIO'
    });
    assert.equal(blockedCall.status, 403);
    assert.equal(blockedCall.json.error, 'CALL_BLOCKED');

    // The other direction is refused too, with the same message so nobody learns
    // who blocked whom.
    await ledger.blockUser({ blockerUid: 'sec_other', blockedUid: 'sec_host' });
    const reverseCall = await api(srv.baseUrl, 'POST', '/api/calls/initiate', 'other_tok', {
      calleeId: 'sec_host',
      callType: 'AUDIO'
    });
    assert.equal(reverseCall.status, 403);
    assert.equal(reverseCall.json.error, 'CALL_BLOCKED');

    // A call between two people with no block still works.
    await ledger.unblockUser({ blockerUid: 'sec_other', blockedUid: 'sec_host' });
    const allowed = await api(srv.baseUrl, 'POST', '/api/calls/initiate', 'host_tok', {
      calleeId: 'sec_other',
      callType: 'AUDIO'
    });
    assert.equal(allowed.status, 201, JSON.stringify(allowed.json));
  } finally {
    await srv.close();
  }
});
