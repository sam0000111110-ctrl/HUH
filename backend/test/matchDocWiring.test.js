import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { FirebaseAdminBridge } from '../src/firebaseAdminBridge.js';

function startTestServer({ documents = [] } = {}) {
  const env = {
    LIVEKIT_URL: 'wss://test.livekit.local',
    LIVEKIT_API_KEY: 'lk_test_key',
    LIVEKIT_API_SECRET: 'lk-test'
  };
  const adminBridge = {
    setDocument: async (args) => {
      documents.push(args);
      return { configured: true, ok: true };
    }
  };
  const tokens = {
    u1_tok: { uid: 'doc_user_1', name: 'U1', email: 'u1@huh.app', isAdmin: false },
    u2_tok: { uid: 'doc_user_2', name: 'U2', email: 'u2@huh.app', isAdmin: false }
  };
  const { server, getLedger, realtimeEngine } = createCallServer({
    env,
    tokenVerifier: async (token) => tokens[token] || null,
    firebaseAdminBridge: adminBridge
  });
  realtimeEngine.roomCloser = async () => ({ ok: true });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        getLedger,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

async function api(baseUrl, method, path, token, body = null) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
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

test('a completed match creates the Firestore matches/{matchId} doc with both participants', async () => {
  const documents = [];
  const srv = await startTestServer({ documents });
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'doc_user_1');
    await fundAdult(ledger, 'doc_user_2');

    const q1 = await api(srv.baseUrl, 'POST', '/api/match/join', 'u1_tok', {
      chatType: 'TEXT',
      countryCode: 'SA',
      userGender: 'FEMALE',
      genderFilter: 'ANY',
      countryFilter: 'ANY'
    });
    assert.equal(q1.status, 200);
    assert.equal(q1.json.status, 'WAITING');
    assert.equal(documents.length, 0, 'queuing alone must not write a match doc');

    const q2 = await api(srv.baseUrl, 'POST', '/api/match/join', 'u2_tok', {
      chatType: 'TEXT',
      countryCode: 'AE',
      userGender: 'MALE',
      genderFilter: 'FEMALE',
      countryFilter: 'SA'
    });
    assert.equal(q2.status, 200);
    assert.equal(q2.json.status, 'MATCHED');

    assert.equal(documents.length, 1, 'exactly one match doc write per completed match');
    const write = documents[0];
    assert.equal(write.path, `matches/${q2.json.matchId}`);
    assert.deepEqual(
      [...write.fields.participantIds].sort(),
      ['doc_user_1', 'doc_user_2'],
      'the doc must name both participants or the chat rules deny both sides'
    );
    assert.equal(write.fields.matchId, q2.json.matchId);
    assert.equal(write.fields.chatType, 'TEXT');
    assert.equal(write.fields.createdBy, 'server');
  } finally {
    await srv.close();
  }
});

test('FirebaseAdminBridge.setDocument encodes Firestore typed values and merges by field path', async () => {
  const calls = [];
  const bridge = new FirebaseAdminBridge({
    env: { FIREBASE_PROJECT_ID: 'huh-test' },
    customTransport: async (action, payload) => {
      calls.push({ action, payload });
      return { configured: true, ok: true };
    }
  });
  const result = await bridge.setDocument({
    path: '/matches/m_1',
    fields: { matchId: 'm_1', participantIds: ['a', 'b'], createdAt: new Date('2026-01-01T00:00:00.000Z') }
  });
  assert.deepEqual(result, { configured: true, ok: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, 'firestore:setDocument');
  assert.equal(calls[0].payload.path, 'matches/m_1');
  assert.deepEqual(calls[0].payload.fields.participantIds, ['a', 'b']);

  // Without a service account the write is skipped instead of throwing, so a
  // backend without Firestore credentials keeps working for non-Firestore paths.
  const unconfigured = new FirebaseAdminBridge({ env: {} });
  assert.deepEqual(await unconfigured.setDocument({ path: 'matches/m_2', fields: { a: 1 } }), {
    configured: false,
    skipped: true
  });
});
