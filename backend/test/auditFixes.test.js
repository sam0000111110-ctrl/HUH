// Fixes from the 6 December 2026 audit: webhook body binding, forwarded-for handling,
// production env guard.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { signHs256Jwt, verifyLivekitWebhook } from '../src/livekitJwt.js';
import { getClientIp, validateProductionEnv } from '../src/hardening.js';

const SECRET = 'lk_secret_12345678901234567890';
const sha = (body) => crypto.createHash('sha256').update(body, 'utf8').digest('base64');
const tokenFor = (body, extra = {}) => signHs256Jwt({ iss: 'lk_key', exp: Math.floor(Date.now() / 1000) + 300, sha256: sha(body), ...extra }, SECRET);

function startServer() {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000 });
  const env = { LIVEKIT_URL: 'wss://livekit.test.invalid', LIVEKIT_API_KEY: 'lk_key', LIVEKIT_API_SECRET: SECRET, ANDROID_PACKAGE_NAME: 'com.aistudio.ayer.live', BANK_ENCRYPTION_KEY: 'b'.repeat(64) };
  const { server } = createCallServer({ env, ledger, tokenVerifier: async () => null });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` })));
}

async function post(url, body, token) {
  const res = await fetch(`${url}/api/webhooks/livekit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: token } : {}) },
    body
  });
  return res.status;
}

test('webhook: a token is bound to the exact body it signed', async () => {
  const { server, url } = await startServer();
  try {
    const body = JSON.stringify({ event: 'room_finished', room: { name: 'no_such_room' } });
    assert.equal(await post(url, body, tokenFor(body)), 200);
    const other = JSON.stringify({ event: 'room_finished', room: { name: 'another_room' } });
    assert.equal(await post(url, other, tokenFor(body)), 401, 'replayed token with a different body');
    const noHash = signHs256Jwt({ iss: 'lk_key', exp: Math.floor(Date.now() / 1000) + 300 }, SECRET);
    assert.equal(await post(url, body, noHash), 401, 'token without a body hash');
    assert.equal(await post(url, body, null), 401, 'no token');
    const expired = tokenFor(body, { exp: Math.floor(Date.now() / 1000) - 10 });
    assert.equal(await post(url, body, expired), 401, 'expired token');
  } finally {
    server.close();
  }
});

test('verifyLivekitWebhook accepts the matching body and rejects a changed byte', () => {
  const body = '{"event":"room_started"}';
  assert.ok(verifyLivekitWebhook(tokenFor(body), SECRET, body));
  assert.throws(() => verifyLivekitWebhook(tokenFor(body), SECRET, body + ' '));
});

test('getClientIp ignores what the client put at the left of X-Forwarded-For', () => {
  const req = (xff) => ({ headers: { 'x-forwarded-for': xff }, socket: { remoteAddress: '10.0.0.1' } });
  // One trusted proxy appended the real client address; the left entry is attacker-chosen.
  assert.equal(getClientIp(req('1.2.3.4, 203.0.113.7'), { TRUST_PROXY: 'true' }), '203.0.113.7');
  assert.equal(getClientIp(req('203.0.113.7'), { TRUST_PROXY: 'true' }), '203.0.113.7');
  // Two trusted hops (for example a CDN and a load balancer).
  assert.equal(getClientIp(req('9.9.9.9, 203.0.113.7, 35.1.1.1'), { TRUST_PROXY: 'true', TRUST_PROXY_HOPS: '2' }), '203.0.113.7');
  // Rotating the spoofed left entry no longer changes the identity.
  const a = getClientIp(req('1.1.1.1, 203.0.113.7'), { TRUST_PROXY: 'true' });
  const b = getClientIp(req('2.2.2.2, 203.0.113.7'), { TRUST_PROXY: 'true' });
  assert.equal(a, b);
  // Without TRUST_PROXY the header is ignored.
  assert.equal(getClientIp(req('1.2.3.4'), {}), '10.0.0.1');
});

test('production boot refuses a missing purchase-account binding switch', () => {
  const base = {
    NODE_ENV: 'production', LIVEKIT_URL: 'wss://lk.example.org', LIVEKIT_API_KEY: 'k1', LIVEKIT_API_SECRET: 's1',
    FIREBASE_PROJECT_ID: 'huh-prod', DATABASE_URL: 'postgres://u:p@db.internal/huh', GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: '{}'
  };
  assert.deepEqual(validateProductionEnv(base).filter((p) => /OBFUSCATED/.test(p)), []);
  assert.equal(validateProductionEnv({ ...base, ALLOW_MISSING_OBFUSCATED_ACCOUNT_ID: 'true' }).filter((p) => /OBFUSCATED/.test(p)).length, 1);
});
