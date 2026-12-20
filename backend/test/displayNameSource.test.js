// Two rules about a name other people read, and where each one is enforced.
//
// A live stream is published under a name its viewers see, and a match queue entry carries a name the
// partner's screen shows. Both used to come from the request body. The stream route was the plain
// case: hostUid stayed whoever had started the room, while the name on every viewer's screen was
// whatever the body said, so a room could be published under somebody else's name. The call route
// has always taken callerName from the account for exactly this reason; these two now do the same,
// and the body value is ignored rather than refused, because the honest client sends its own name
// there and a failure on it would break a broadcast over a value the server was replacing anyway.
//
// The second rule is the cap. The app cuts its own saves at 80 characters
// (FirestoreChatService.updateUserProfileFields takes .take(80)) and the profile create rule enforces
// the same number, but the server had no cap on the paths that write the name: POST /api/auth/sync
// stored whatever arrived, and that name is drawn in every chat, call screen, stream header and gift
// line. Over the cap is a refusal, not a cut - a name cut on the way in is a name the person did not
// choose, and the app draws what is stored, so nobody would see the difference until they compared.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { DISPLAY_NAME_MAX_LENGTH } from '../src/displayName.js';

const env = {
  LIVEKIT_URL: 'wss://test.livekit.local',
  LIVEKIT_API_KEY: 'lk_test_key',
  LIVEKIT_API_SECRET: 'lk-test'
};

// The token's name is the account's name as the verified token carries it; the ledger's own
// displayName is what the routes read first, and it is set to the uid in startServer below.
const tokens = {
  host_tok: { uid: 'host_1', name: 'Host From Token', email: 'h@huh.app', isAdmin: false }
};

async function startServer() {
  const { server, realtimeEngine, getLedger } = createCallServer({
    env,
    tokenVerifier: async (token) => tokens[token] || null
  });
  realtimeEngine.roomCloser = async () => ({ ok: true });
  const ledger = await getLedger();
  await ledger.ensureUser({ uid: 'host_1', displayName: 'host_1', email: 'host_1@huh.app' });
  await ledger.submitAgeVerification({
    uid: 'host_1', displayName: 'host_1', email: 'host_1@huh.app', dob: '1999-03-15',
    acceptedTermsAt: 1000, acceptedPrivacyAt: 1000
  });
  await ledger.reviewAgeVerification({ reviewerUid: 'host_1', targetUid: 'host_1', decision: 'APPROVED' });
  await ledger.creditPlayPurchase({
    uid: 'host_1', packageId: 'pkg_test', productId: 'ayer_coins_100', coinsCredited: 5000,
    priceUsd: 20, purchaseToken: 'pt_seed_host_1'
  });
  const baseUrl = await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
  });
  return { baseUrl, ledger, realtimeEngine, close: () => new Promise((r) => server.close(r)) };
}

async function api(baseUrl, path, { method = 'GET', token = null, body = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

test('a stream is published under the account name, never the name in the body', async () => {
  const srv = await startServer();
  try {
    const started = await api(srv.baseUrl, '/api/streams', {
      method: 'POST',
      token: 'host_tok',
      body: { title: 'بث', category: 'تعارف وسوالف', hostName: 'مضيف مشهور' }
    });
    assert.equal(started.status, 201, JSON.stringify(started.json));
    assert.equal(started.json.stream.hostUid, 'host_1');
    assert.equal(started.json.stream.hostName, 'host_1');
    // The name is also what the room's own listing hands every viewer.
    const listed = await api(srv.baseUrl, '/api/streams', { token: 'host_tok' });
    assert.equal(listed.status, 200);
    assert.equal(listed.json.streams[0].hostName, 'host_1');
  } finally {
    await srv.close();
  }
});

test('a body name longer than the cap does not reach the stream either', async () => {
  const srv = await startServer();
  try {
    const started = await api(srv.baseUrl, '/api/streams', {
      method: 'POST',
      token: 'host_tok',
      // 4000 characters: far over the cap, and under the 64 KB body limit readJsonBody applies,
      // so this is the case the route has to answer rather than the body reader refusing it.
      body: { title: 'بث', hostName: 'a'.repeat(4000) }
    });
    assert.equal(started.status, 201, JSON.stringify(started.json));
    assert.equal(started.json.stream.hostName, 'host_1');
  } finally {
    await srv.close();
  }
});

test('a match queue entry carries the account name, never the name in the body', async () => {
  const srv = await startServer();
  try {
    const joined = await api(srv.baseUrl, '/api/match/join', {
      method: 'POST',
      token: 'host_tok',
      body: { displayName: 'شخص تاني', chatType: 'TEXT' }
    });
    assert.equal(joined.status, 200, JSON.stringify(joined.json));
    assert.equal(joined.json.status, 'WAITING');
    const entry = srv.realtimeEngine.matchQueue.get('host_1');
    assert.ok(entry, 'the joiner should be waiting in the queue');
    assert.equal(entry.displayName, 'host_1');
  } finally {
    await srv.close();
  }
});

test('the sign-in sync refuses a display name over the cap instead of storing it', async () => {
  const srv = await startServer();
  try {
    const tooLong = await api(srv.baseUrl, '/api/auth/sync', {
      method: 'POST',
      token: 'host_tok',
      body: { displayName: 'a'.repeat(DISPLAY_NAME_MAX_LENGTH + 1) }
    });
    assert.equal(tooLong.status, 400, JSON.stringify(tooLong.json));
    assert.equal(tooLong.json.error, 'DISPLAY_NAME_TOO_LONG');
    // Nothing was stored: the account keeps the name it had.
    const stored = await srv.ledger.getUserGateState('host_1');
    assert.equal(stored.user.displayName, 'host_1');
  } finally {
    await srv.close();
  }
});

test('a name exactly at the cap is accepted and stored as sent', async () => {
  const srv = await startServer();
  try {
    const atCap = 'a'.repeat(DISPLAY_NAME_MAX_LENGTH);
    const synced = await api(srv.baseUrl, '/api/auth/sync', {
      method: 'POST',
      token: 'host_tok',
      body: { displayName: atCap }
    });
    assert.equal(synced.status, 200, JSON.stringify(synced.json));
    const stored = await srv.ledger.getUserGateState('host_1');
    assert.equal(stored.user.displayName, atCap);
  } finally {
    await srv.close();
  }
});

test('the age-verification submission is held to the same cap', async () => {
  const srv = await startServer();
  try {
    const tooLong = await api(srv.baseUrl, '/api/age-verification/submit', {
      method: 'POST',
      token: 'host_tok',
      body: {
        displayName: 'a'.repeat(DISPLAY_NAME_MAX_LENGTH + 1),
        dob: '1999-03-15',
        acceptedTermsAt: 1000,
        acceptedPrivacyAt: 1000
      }
    });
    assert.equal(tooLong.status, 400, JSON.stringify(tooLong.json));
    assert.equal(tooLong.json.error, 'DISPLAY_NAME_TOO_LONG');
  } finally {
    await srv.close();
  }
});
