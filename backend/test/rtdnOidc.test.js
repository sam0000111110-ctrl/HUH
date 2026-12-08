import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createPubsubOidcVerifier, resolveRtdnAuthMode, bearerToken } from '../src/pubsubOidc.js';
import { createCallServer } from '../src/server.js';

process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const AUD = 'https://api.example.test/api/billing/webhook/play-rtdn';
const EMAIL = 'rtdn-push@proj.iam.gserviceaccount.com';
const KID = 'k1';
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' };
const b64 = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');

function token(over = {}, key = privateKey) {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = { iss: 'https://accounts.google.com', aud: AUD, email: EMAIL, email_verified: true, iat: nowSec, exp: nowSec + 300, ...over };
  const head = b64(JSON.stringify({ alg: 'RS256', kid: KID, typ: 'JWT' }));
  const body = b64(JSON.stringify(payload));
  const sig = b64(crypto.createSign('RSA-SHA256').update(`${head}.${body}`).sign(key));
  return `${head}.${body}.${sig}`;
}
const fetchJwks = async () => ({ ok: true, status: 200, json: async () => ({ keys: [jwk] }) });
const cfg = { PLAY_RTDN_OIDC_AUDIENCE: AUD, PLAY_RTDN_OIDC_EMAIL: EMAIL };

test('mode defaults to secret and parses oidc/either', () => {
  assert.equal(resolveRtdnAuthMode({}), 'secret');
  assert.equal(resolveRtdnAuthMode({ PLAY_RTDN_AUTH: 'nonsense' }), 'secret');
  assert.equal(resolveRtdnAuthMode({ PLAY_RTDN_AUTH: 'OIDC' }), 'oidc');
  assert.equal(resolveRtdnAuthMode({ PLAY_RTDN_AUTH: 'either' }), 'either');
  assert.equal(bearerToken('Bearer abc.def'), 'abc.def');
  assert.equal(bearerToken('Basic x'), '');
});

test('valid token passes; every wrong claim or signature fails', async () => {
  const v = createPubsubOidcVerifier({ env: cfg, fetchImpl: fetchJwks });
  assert.equal((await v.verify(token())).ok, true);
  const nowSec = Math.floor(Date.now() / 1000);
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const cases = [
    [token({ aud: 'https://evil.test' }), 'INVALID_AUDIENCE'],
    [token({ email: 'attacker@x.iam.gserviceaccount.com' }), 'EMAIL_NOT_ALLOWED'],
    [token({ email_verified: false }), 'EMAIL_NOT_VERIFIED'],
    [token({ iss: 'https://evil.test' }), 'INVALID_ISSUER'],
    [token({ exp: nowSec - 3600 }), 'EXPIRED'],
    [token({}, other), 'INVALID_SIGNATURE'],
    ['garbage', 'MALFORMED_TOKEN'],
    ['', 'MISSING_TOKEN']
  ];
  for (const [t, reason] of cases) assert.equal((await v.verify(t)).reason, reason);
});

test('unconfigured verifier fails closed', async () => {
  const v = createPubsubOidcVerifier({ env: {}, fetchImpl: fetchJwks });
  assert.equal((await v.verify(token())).reason, 'OIDC_NOT_CONFIGURED');
});

async function boot(extra) {
  const env = { LIVEKIT_URL: 'wss://t.local', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's', PLAY_RTDN_SECRET: 'rtdn_secret', ...extra };
  const { server } = createCallServer({ env, tokenVerifier: async () => null, fetchImpl: fetchJwks });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}
const post = (base, headers) => fetch(`${base}/api/billing/webhook/play-rtdn`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ testNotification: { version: '1.0' } })
}).then((r) => r.status);

test('route: default mode is unchanged (secret header only)', async () => {
  const s = await boot({});
  try {
    assert.equal(await post(s.base, { 'x-rtdn-secret': 'rtdn_secret' }), 200);
    assert.equal(await post(s.base, { authorization: `Bearer ${token()}` }), 401);
  } finally { await s.close(); }
});

test('route: oidc mode accepts only a valid token', async () => {
  const s = await boot({ ...cfg, PLAY_RTDN_AUTH: 'oidc' });
  try {
    assert.equal(await post(s.base, { authorization: `Bearer ${token()}` }), 200);
    assert.equal(await post(s.base, { 'x-rtdn-secret': 'rtdn_secret' }), 401);
    assert.equal(await post(s.base, { authorization: `Bearer ${token({ aud: 'x' })}` }), 401);
    assert.equal(await post(s.base, {}), 401);
  } finally { await s.close(); }
});

test('route: either mode accepts a token or the secret', async () => {
  const s = await boot({ ...cfg, PLAY_RTDN_AUTH: 'either' });
  try {
    assert.equal(await post(s.base, { authorization: `Bearer ${token()}` }), 200);
    assert.equal(await post(s.base, { 'x-rtdn-secret': 'rtdn_secret' }), 200);
    assert.equal(await post(s.base, { 'x-rtdn-secret': 'wrong' }), 401);
  } finally { await s.close(); }
});

test('route: an unsigned RTDN needs an explicit flag, and production refuses without a secret', async () => {
  // No secret and no flag: the old gate was `NODE_ENV !== 'production'`, which meant any deployment
  // that was not spelled exactly 'production' accepted an unsigned notification that can void a
  // purchase and create debt.
  const closed = await boot({ PLAY_RTDN_SECRET: '' });
  try {
    assert.equal(await post(closed.base, {}), 503);
  } finally { await closed.close(); }

  // The flag is the only way to accept one, and it is off unless somebody says so.
  const open = await boot({ PLAY_RTDN_SECRET: '', ALLOW_UNAUTHENTICATED_RTDN: 'true' });
  try {
    assert.equal(await post(open.base, {}), 200);
  } finally { await open.close(); }

  // Production keeps refusing with no secret whatever the flag says.
  const prod = await boot({
    PLAY_RTDN_SECRET: '', NODE_ENV: 'production', ALLOW_UNAUTHENTICATED_RTDN: 'true',
    BANK_ENCRYPTION_KEY: 'k'.repeat(32)
  });
  try {
    assert.equal(await post(prod.base, {}), 503);
  } finally { await prod.close(); }
});
