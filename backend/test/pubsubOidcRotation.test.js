import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createPubsubOidcVerifier } from '../src/pubsubOidc.js';

/**
 * The Play RTDN webhook verifies a Google-signed OIDC token against Google's published keys. Before
 * this, the keys were trusted for six hours flat and an unknown kid was refused outright, so a
 * rotation meant every purchase notification was rejected until the constant expired - up to six
 * hours in which a purchase is not acknowledged, softened only by the six-hourly reconciliation.
 */

const AUD = 'https://api.example.test/api/billing/webhook/play-rtdn';
const EMAIL = 'rtdn-push@proj.iam.gserviceaccount.com';
const KEY_A = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const KEY_B = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwkOf = (pair, kid) => ({ ...pair.publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' });
const JWK_A = jwkOf(KEY_A, 'kid-a');
const JWK_B = jwkOf(KEY_B, 'kid-b');

const b64 = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');

function token({ kid = 'kid-a', key = KEY_A.privateKey } = {}) {
  const nowSec = Math.floor(Date.now() / 1000);
  const head = b64(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' }));
  const body = b64(
    JSON.stringify({
      iss: 'https://accounts.google.com',
      aud: AUD,
      email: EMAIL,
      email_verified: true,
      iat: nowSec,
      exp: nowSec + 300
    })
  );
  return `${head}.${body}.${b64(crypto.createSign('RSA-SHA256').update(`${head}.${body}`).sign(key))}`;
}

function jwksResponse(keys, cacheControl = 'public, max-age=21600') {
  return {
    ok: true,
    status: 200,
    headers: { get: (name) => (String(name).toLowerCase() === 'cache-control' ? cacheControl : null) },
    json: async () => ({ keys })
  };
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
  const err = new Error('certs 503');
  err.status = 503;
  return Promise.reject(err);
};

const cfg = { PLAY_RTDN_OIDC_AUDIENCE: AUD, PLAY_RTDN_OIDC_EMAIL: EMAIL };

test('a key rotation is picked up on the next push instead of after six hours', async () => {
  const fetchImpl = scriptedFetch([() => jwksResponse([JWK_A]), () => jwksResponse([JWK_A, JWK_B])]);
  const verifier = createPubsubOidcVerifier({ env: cfg, fetchImpl, minRefreshIntervalMs: 0 });
  assert.equal((await verifier.verify(token())).ok, true);
  assert.equal(fetchImpl.calls.length, 1);

  const rotated = await verifier.verify(token({ kid: 'kid-b', key: KEY_B.privateKey }));
  assert.equal(rotated.ok, true, `a push signed with the new key must verify: ${JSON.stringify(rotated)}`);
  assert.equal(fetchImpl.calls.length, 2, 'the unknown kid should trigger exactly one refetch');
});

test('the keys are trusted for as long as Google says, not for a constant this file picked', async () => {
  let clock = Date.now();
  const fetchImpl = scriptedFetch([() => jwksResponse([JWK_A], 'public, max-age=60')]);
  const verifier = createPubsubOidcVerifier({ env: cfg, fetchImpl, now: () => clock });
  assert.equal((await verifier.verify(token())).ok, true);
  assert.equal(fetchImpl.calls.length, 1);

  clock += 30_000;
  assert.equal((await verifier.verify(token())).ok, true);
  assert.equal(fetchImpl.calls.length, 1, 'inside the advertised max-age the keys must not be refetched');

  clock += 60_000;
  assert.equal((await verifier.verify(token())).ok, true);
  assert.equal(fetchImpl.calls.length, 2, 'past the advertised max-age the keys must be refetched');
});

test('a Google outage after a warm cache still accepts the push', async () => {
  const fetchImpl = scriptedFetch([() => jwksResponse([JWK_A], 'public, max-age=0'), failing, failing]);
  const verifier = createPubsubOidcVerifier({ env: cfg, fetchImpl });
  assert.equal((await verifier.verify(token())).ok, true);

  const duringOutage = await verifier.verify(token());
  assert.equal(duringOutage.ok, true, `the cached keys must serve through the outage: ${JSON.stringify(duringOutage)}`);
});

test('the JWKS fetch has a deadline', { timeout: 5_000 }, async () => {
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
  const verifier = createPubsubOidcVerifier({ env: cfg, fetchImpl: never, jwksTimeoutMs: 60 });
  const startedAt = Date.now();
  const verdict = await verifier.verify(token());
  assert.equal(verdict.reason, 'JWKS_UNAVAILABLE');
  assert.ok(Date.now() - startedAt < 3_000, 'the deadline did not bound the fetch');
});

test('a cold cache during an outage still fails closed', async () => {
  const verifier = createPubsubOidcVerifier({ env: cfg, fetchImpl: scriptedFetch([failing]) });
  assert.equal((await verifier.verify(token())).reason, 'JWKS_UNAVAILABLE');
});
