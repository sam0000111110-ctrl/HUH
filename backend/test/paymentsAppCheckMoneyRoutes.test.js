import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createCallServer } from '../src/server.js';
import { createAppCheckVerifier } from '../src/appCheck.js';

const PN = '424242424242';
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
const b64 = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
function token({ aud = PN, key = privateKey } = {}) {
  const h = b64(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const p = b64(JSON.stringify({ aud, iss: `https://firebaseappcheck.googleapis.com/${aud}`, sub: '1:42:android:abc', iat: now, exp: now + 300 }));
  return `${h}.${p}.${b64(crypto.createSign('RSA-SHA256').update(`${h}.${p}`).sign(key))}`;
}

test('an unpinned verifier fails closed: a token from someone else\'s Firebase project is not accepted', async () => {
  const attacker = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const v = createAppCheckVerifier({ env: { APP_CHECK_MODE: 'enforce' }, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ keys: [jwk] }) }) });
  const verdict = await v.verify(token());
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reason, 'PROJECT_NUMBER_NOT_CONFIGURED');
  const pinned = createAppCheckVerifier({ env: { APP_CHECK_MODE: 'enforce', FIREBASE_PROJECT_NUMBER: PN }, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ keys: [jwk] }) }) });
  assert.equal((await pinned.verify(token({ aud: '999', key: attacker.privateKey }))).ok, false);
});

async function boot(extraEnv) {
  const { server } = createCallServer({
    env: { LIVEKIT_URL: 'wss://t.local', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's-12345678901234567890', FIREBASE_PROJECT_NUMBER: PN, ...extraEnv },
    tokenVerifier: async (t) => (t === 'tok' ? { uid: 'uidX', name: 'X', email: 'x@huh.app', isAdmin: false } : null),
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ keys: [jwk] }) })
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, appCheck) => fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok', ...(appCheck ? { 'X-Firebase-AppCheck': appCheck } : {}) },
    body: '{}'
  });
  return { post, close: () => new Promise((r) => server.close(r)) };
}

test('APP_CHECK_MONEY_MODE=enforce: money routes need a valid token, other routes are untouched', async () => {
  const s = await boot({ APP_CHECK_MONEY_MODE: 'enforce' });
  try {
    for (const route of ['/api/wallet/gift', '/api/payouts/request', '/api/billing/verify-play-purchase']) {
      const none = await s.post(route);
      assert.equal(none.status, 401, route);
      assert.equal((await none.json()).error, 'APP_CHECK_REQUIRED');
      assert.equal((await s.post(route, 'garbage')).status, 401);
      assert.equal((await s.post(route, token({ aud: '999' }))).status, 401, 'wrong project');
      assert.notEqual((await s.post(route, token())).status, 401, 'valid token passes the gate');
    }
    const other = await s.post('/api/match/leave');
    assert.notEqual((await other.json()).error, 'APP_CHECK_REQUIRED', 'non-money routes are not gated by the money flag');
  } finally { await s.close(); }
});

test('shadow and off never reject; enforce without a pinned project number rejects everything', async () => {
  for (const mode of ['shadow', 'off', undefined]) {
    const s = await boot(mode ? { APP_CHECK_MONEY_MODE: mode } : {});
    try {
      const r = await s.post('/api/wallet/gift');
      assert.notEqual((await r.json()).error, 'APP_CHECK_REQUIRED', `mode ${mode}`);
    } finally { await s.close(); }
  }
  const s = await boot({ APP_CHECK_MONEY_MODE: 'enforce', FIREBASE_PROJECT_NUMBER: '' });
  try {
    const r = await s.post('/api/wallet/gift', token());
    assert.equal(r.status, 401);
    assert.equal((await r.json()).reason, 'PROJECT_NUMBER_NOT_CONFIGURED');
  } finally { await s.close(); }
});
