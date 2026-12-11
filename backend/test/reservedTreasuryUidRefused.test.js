// The platform treasury is a ledger row, not an account: `__platform__` is born `isAdmin: true` /
// `SUPER_ADMIN` (ledgerStore.js:921-922) so the platform's own money has an owner, and the
// last-admin guard excludes that uid from its count or the guard would be vacuous. Nothing refused
// the uid itself, so what kept it out was the fact that no Firebase account carries it - an
// assumption, and one a token minted with the project's service-account credentials, or a `dev:`
// token on a deploy that opted in, would have broken while every other guard still held.
//
// These tests pin the refusal at the one place every authenticated identity passes through, and
// take the uid from `ledgerStore.js` rather than repeating the string, so a rename of the constant
// fails here instead of silently reopening the door.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { authenticateRequest } from '../src/authMiddleware.js';
import { PLATFORM_TREASURY_UID } from '../src/ledgerStore.js';

const PROJECT_ID = 'huh-test-project';
const KID = 'test-key-1';
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const certPem = publicKey.export({ type: 'spki', format: 'pem' });

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');

function signToken(uid) {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', kid: KID, typ: 'JWT' }));
  const payload = b64url(JSON.stringify({
    sub: uid,
    aud: PROJECT_ID,
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    iat: nowSec,
    exp: nowSec + 300
  }));
  const signature = b64url(crypto.createSign('RSA-SHA256').update(`${header}.${payload}`).sign(privateKey));
  return `${header}.${payload}.${signature}`;
}

function certsFetch() {
  return async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'max-age=3600' },
    json: async () => ({ [KID]: certPem })
  });
}

function env(extra = {}) {
  return {
    LIVEKIT_URL: 'wss://lk.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    FIREBASE_PROJECT_ID: PROJECT_ID,
    ...extra
  };
}

const bearer = (token) => ({ headers: { authorization: `Bearer ${token}` }, socket: { remoteAddress: '203.0.113.9' } });

const refused = (err) => {
  assert.equal(err.code, 'RESERVED_UID_REFUSED', `expected RESERVED_UID_REFUSED, got ${err.code || err.message}`);
  assert.equal(err.statusCode, 403);
  return true;
};

test('a verified Firebase token for the treasury uid is refused', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = certsFetch();
  try {
    await assert.rejects(authenticateRequest(bearer(signToken(PLATFORM_TREASURY_UID)), env()), refused);
    // The same token shape for an ordinary account still resolves, so the refusal is about the uid.
    const user = await authenticateRequest(bearer(signToken('ordinary_account')), env());
    assert.equal(user.uid, 'ordinary_account');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('a dev token for the treasury uid is refused, not merely disabled', async () => {
  await assert.rejects(
    authenticateRequest(bearer(`dev:${PLATFORM_TREASURY_UID}`), env({ ALLOW_DEV_AUTH: 'true', NODE_ENV: 'test' })),
    refused
  );
  const user = await authenticateRequest(bearer('dev:ordinary_account'), env({ ALLOW_DEV_AUTH: 'true', NODE_ENV: 'test' }));
  assert.equal(user.uid, 'ordinary_account');
});

test('a custom verifier returning the treasury uid is refused', async () => {
  await assert.rejects(
    authenticateRequest(bearer('opaque'), env(), async () => ({ uid: PLATFORM_TREASURY_UID, name: 'treasury' })),
    refused
  );
  const user = await authenticateRequest(bearer('opaque'), env(), async () => ({ uid: 'ordinary_account' }));
  assert.equal(user.uid, 'ordinary_account');
});

test('the admin key may not act as the treasury uid either', async () => {
  // The role map names the treasury on purpose: with it unnamed the admin-key path refuses for
  // ADMIN_ACTOR_ROLE_UNMAPPED, which would pass this test without the guard existing at all.
  const adminEnv = env({
    ADMIN_API_KEY: 'admin_key_for_the_test',
    ADMIN_KEY_ALLOWED_IPS: '127.0.0.1',
    ADMIN_ROLE_MAP: `${PLATFORM_TREASURY_UID}:SUPER_ADMIN`
  });
  const req = {
    headers: { 'x-admin-key': 'admin_key_for_the_test', 'x-admin-actor-uid': PLATFORM_TREASURY_UID },
    socket: { remoteAddress: '127.0.0.1' }
  };
  await assert.rejects(authenticateRequest(req, adminEnv), refused);
});

// A padded uid is the same uid. The ledger trims what it is given before it keys a row
// (`ledgerStore.js:896`, `String(uid || '').trim()`), so a guard that compares exactly would let
// `'__platform__ '` through and the row it reaches is the treasury's. Two paths can carry a padded
// uid - a custom verifier that returns one, and a token whose `sub` has one - and both are covered
// here. The other two cannot: the admin-key path trims the header before the guard, and the dev
// path trims after the `dev:` prefix, so a padded uid never arrives from either and a test for it
// there could not fire.

test('a custom verifier returning a padded treasury uid is refused', async () => {
  await assert.rejects(
    authenticateRequest(bearer('opaque'), env(), async () => ({ uid: ` ${PLATFORM_TREASURY_UID} ` })),
    refused
  );
});

test('a verified token whose sub is a padded treasury uid is refused', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = certsFetch();
  try {
    await assert.rejects(authenticateRequest(bearer(signToken(` ${PLATFORM_TREASURY_UID}`)), env()), refused);
  } finally {
    globalThis.fetch = realFetch;
  }
});
