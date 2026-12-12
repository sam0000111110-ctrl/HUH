import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createAppCheckVerifier } from '../src/appCheck.js';

/**
 * App Check runs before every /api/* request, so its JWKS handling decides whether a Google outage
 * is one refused request or the whole API. In enforce mode a `JWKS_UNAVAILABLE` verdict is a 401 on
 * every route, and with no negative cache each of those requests also waits out its own fetch.
 *
 * Every case drives the verifier through the same options production uses; the two timing knobs
 * (`jwksTtlMs`, `minRefreshIntervalMs`) are set per case so a rotation can be described without
 * waiting for real hours.
 */

const PROJECT_NUMBER = '424242424242';
const APP_ID = '1:424242424242:android:abcdef123456';
const KEY_A = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const KEY_B = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });

const jwkOf = (pair, kid) => ({ ...pair.publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' });
const JWK_A = jwkOf(KEY_A, 'kid-a');
const JWK_B = jwkOf(KEY_B, 'kid-b');

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function token({ kid = 'kid-a', key = KEY_A.privateKey } = {}) {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' }));
  const payload = b64url(
    JSON.stringify({
      aud: PROJECT_NUMBER,
      iss: `https://firebaseappcheck.googleapis.com/${PROJECT_NUMBER}`,
      sub: APP_ID,
      iat: nowSec,
      exp: nowSec + 300
    })
  );
  return `${header}.${payload}.${b64url(crypto.createSign('RSA-SHA256').update(`${header}.${payload}`).sign(key))}`;
}

function jwksResponse(keys) {
  return { ok: true, status: 200, json: async () => ({ keys }) };
}

function scriptedFetch(script) {
  const calls = [];
  const impl = async () => {
    calls.push(1);
    return script[Math.min(calls.length - 1, script.length - 1)]();
  };
  impl.calls = calls;
  return impl;
}

const failing = () => {
  const err = new Error('jwks 503');
  err.status = 503;
  return Promise.reject(err);
};

const baseEnv = { APP_CHECK_MODE: 'enforce', FIREBASE_PROJECT_NUMBER: PROJECT_NUMBER };

test('a JWKS outage after a warm cache verifies the token instead of failing every /api/* request', async () => {
  const fetchImpl = scriptedFetch([() => jwksResponse([JWK_A]), failing, failing]);
  const verifier = createAppCheckVerifier({ env: baseEnv, fetchImpl, jwksTtlMs: 0 });
  assert.equal((await verifier.verify(token())).ok, true);

  const duringOutage = await verifier.verify(token());
  assert.equal(duringOutage.ok, true, `expected the cached keys to serve: ${JSON.stringify(duringOutage)}`);
});

test('a failed JWKS refresh is not repeated on every request', async () => {
  const fetchImpl = scriptedFetch([() => jwksResponse([JWK_A]), failing]);
  const verifier = createAppCheckVerifier({ env: baseEnv, fetchImpl, jwksTtlMs: 0 });
  await verifier.verify(token());
  const before = fetchImpl.calls.length;

  for (let i = 0; i < 5; i += 1) {
    assert.equal((await verifier.verify(token())).ok, true);
  }
  assert.ok(
    fetchImpl.calls.length - before <= 2,
    `a failed refresh was attempted on every request: ${fetchImpl.calls.length - before} attempts for 5 requests`
  );
});

test('a rotated key is picked up by refetching instead of being refused for the rest of the cache', async () => {
  const fetchImpl = scriptedFetch([() => jwksResponse([JWK_A]), () => jwksResponse([JWK_A, JWK_B])]);
  const verifier = createAppCheckVerifier({ env: baseEnv, fetchImpl, minRefreshIntervalMs: 0 });
  assert.equal((await verifier.verify(token())).ok, true);
  assert.equal(fetchImpl.calls.length, 1);

  const rotated = await verifier.verify(token({ kid: 'kid-b', key: KEY_B.privateKey }));
  assert.equal(rotated.ok, true, `a token signed with a newly published key must verify: ${JSON.stringify(rotated)}`);
  assert.equal(fetchImpl.calls.length, 2, 'the unknown kid should trigger exactly one refetch');
});

test('a flood of tokens naming a key Google does not publish cannot flood Google', async () => {
  const fetchImpl = scriptedFetch([() => jwksResponse([JWK_A])]);
  const verifier = createAppCheckVerifier({ env: baseEnv, fetchImpl });
  await verifier.verify(token());
  const before = fetchImpl.calls.length;

  for (let i = 0; i < 5; i += 1) {
    assert.equal((await verifier.verify(token({ kid: 'kid-made-up', key: KEY_B.privateKey }))).reason, 'UNKNOWN_KEY_ID');
  }
  assert.ok(
    fetchImpl.calls.length - before <= 1,
    `five unknown-kid tokens caused ${fetchImpl.calls.length - before} refreshes`
  );
});

test('the JWKS fetch has a deadline, so a hanging Google does not hold every request', { timeout: 5_000 }, async () => {
  const never = (url, init = {}) =>
    new Promise((resolve, reject) => {
      const keepAlive = setTimeout(() => {}, 2_000);
      if (init.signal) {
        init.signal.addEventListener('abort', () => {
          clearTimeout(keepAlive);
          reject(init.signal.reason);
        });
      }
    });
  const verifier = createAppCheckVerifier({ env: baseEnv, fetchImpl: never, jwksTimeoutMs: 60 });
  const startedAt = Date.now();
  const verdict = await verifier.verify(token());
  assert.equal(verdict.reason, 'JWKS_UNAVAILABLE');
  assert.ok(Date.now() - startedAt < 3_000, 'the deadline did not bound the fetch');
});

test('a cold cache during an outage still fails closed, and recovers when Google answers again', async () => {
  const fetchImpl = scriptedFetch([failing, failing, () => jwksResponse([JWK_A])]);
  const verifier = createAppCheckVerifier({ env: baseEnv, fetchImpl, failureBackoffMs: 0 });
  assert.equal((await verifier.verify(token())).reason, 'JWKS_UNAVAILABLE');
  assert.equal((await verifier.verify(token())).ok, true, 'the verifier must recover once the JWKS answers');
});
