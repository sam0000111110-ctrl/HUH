import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createAppCheckVerifier, resolveAppCheckMode, isAppCheckExemptPath } from '../src/appCheck.js';

const PROJECT_NUMBER = '424242424242';
const APP_ID = '1:424242424242:android:abcdef123456';
const KID = 'test-key-1';

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' };

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function signToken({ exp, aud = PROJECT_NUMBER, iss = `https://firebaseappcheck.googleapis.com/${PROJECT_NUMBER}`, sub = APP_ID, kid = KID, key = privateKey } = {}) {
  const header = b64url(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' }));
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = b64url(JSON.stringify({ aud, iss, sub, iat: nowSec, exp: exp ?? nowSec + 300 }));
  const signingInput = `${header}.${payload}`;
  const signature = b64url(crypto.createSign('RSA-SHA256').update(signingInput).sign(key));
  return `${signingInput}.${signature}`;
}

function jwksFetch(counter = { calls: 0 }) {
  const impl = async () => {
    counter.calls += 1;
    return { ok: true, status: 200, json: async () => ({ keys: [jwk] }) };
  };
  impl.counter = counter;
  return impl;
}

const baseEnv = { APP_CHECK_MODE: 'enforce', FIREBASE_PROJECT_NUMBER: PROJECT_NUMBER };

test('mode parsing defaults to off and accepts shadow/enforce', () => {
  assert.equal(resolveAppCheckMode({}), 'off');
  assert.equal(resolveAppCheckMode({ APP_CHECK_MODE: 'nonsense' }), 'off');
  assert.equal(resolveAppCheckMode({ APP_CHECK_MODE: 'SHADOW' }), 'shadow');
  assert.equal(resolveAppCheckMode({ APP_CHECK_MODE: 'enforce' }), 'enforce');
});

test('a well-formed attested token verifies', async () => {
  const verifier = createAppCheckVerifier({ env: baseEnv, fetchImpl: jwksFetch() });
  const verdict = await verifier.verify(signToken());
  assert.equal(verdict.ok, true, JSON.stringify(verdict));
  assert.equal(verdict.appId, APP_ID);
});

test('missing, malformed and unsigned tokens are rejected', async () => {
  const verifier = createAppCheckVerifier({ env: baseEnv, fetchImpl: jwksFetch() });
  assert.equal((await verifier.verify('')).reason, 'MISSING_TOKEN');
  assert.equal((await verifier.verify('not-a-jwt')).reason, 'MALFORMED_TOKEN');
  const valid = signToken();
  const [h, p] = valid.split('.');
  assert.equal((await verifier.verify(`${h}.${p}.${b64url('nope')}`)).reason, 'INVALID_SIGNATURE');
});

test('expired tokens and wrong audience are rejected', async () => {
  const verifier = createAppCheckVerifier({ env: baseEnv, fetchImpl: jwksFetch() });
  const nowSec = Math.floor(Date.now() / 1000);
  assert.equal((await verifier.verify(signToken({ exp: nowSec - 600 }))).reason, 'EXPIRED');
  assert.equal((await verifier.verify(signToken({ aud: '999999999999' }))).reason, 'INVALID_AUDIENCE');
  assert.equal(
    (await verifier.verify(signToken({ iss: 'https://firebaseappcheck.googleapis.com/999999999999' }))).reason,
    'INVALID_ISSUER'
  );
});

test('a token signed by another key is rejected', async () => {
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const verifier = createAppCheckVerifier({ env: baseEnv, fetchImpl: jwksFetch() });
  const verdict = await verifier.verify(signToken({ key: other.privateKey }));
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reason, 'INVALID_SIGNATURE');
});

test('an unknown key id is rejected without trusting the token', async () => {
  const verifier = createAppCheckVerifier({ env: baseEnv, fetchImpl: jwksFetch() });
  assert.equal((await verifier.verify(signToken({ kid: 'rotated-out' }))).reason, 'UNKNOWN_KEY_ID');
});

test('the app id allowlist pins which builds may call the API', async () => {
  const verifier = createAppCheckVerifier({
    env: { ...baseEnv, APP_CHECK_ALLOWED_APP_IDS: '1:424242424242:android:otherapp' },
    fetchImpl: jwksFetch()
  });
  assert.equal((await verifier.verify(signToken())).reason, 'APP_ID_NOT_ALLOWED');
});

test('the key set is fetched once and reused', async () => {
  const fetchImpl = jwksFetch();
  const verifier = createAppCheckVerifier({ env: baseEnv, fetchImpl });
  await verifier.verify(signToken());
  await verifier.verify(signToken());
  assert.equal(fetchImpl.counter.calls, 1);
});

test('a key set outage fails closed with a reason instead of throwing', async () => {
  const verifier = createAppCheckVerifier({
    env: baseEnv,
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) })
  });
  const verdict = await verifier.verify(signToken());
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reason, 'JWKS_UNAVAILABLE');
});

test('shadow and off modes never enforce at the server layer', () => {
  assert.equal(createAppCheckVerifier({ env: {}, fetchImpl: jwksFetch() }).enabled, false);
  assert.equal(createAppCheckVerifier({ env: { APP_CHECK_MODE: 'shadow' }, fetchImpl: jwksFetch() }).enabled, true);
});

test('provider webhooks and health probes are exempt', () => {
  assert.equal(isAppCheckExemptPath('/api/webhooks/livekit'), true);
  assert.equal(isAppCheckExemptPath('/api/billing/webhook/play-rtdn'), true);
  assert.equal(isAppCheckExemptPath('/health'), true);
  assert.equal(isAppCheckExemptPath('/api/wallet/summary'), false);
});
