import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { verifyFirebaseIdToken, resetFirebaseCertCache } from '../src/authMiddleware.js';

/**
 * The Firebase signing certificates are on the path of every authenticated request, so the failure
 * modes here are whole-API failures rather than one request's: a refresh that fails used to reject
 * every token until the cache expired, and a rotated key used to be refused until it did.
 *
 * Each case runs against the module's own cache, reset first, because the cache is process state.
 */

const PROJECT = 'huh-test';
const KEY_A = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const KEY_B = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = (pair) => pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function idToken({ kid = 'kid-a', key = KEY_A.privateKey, sub = 'user-1' } = {}) {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' }));
  const payload = b64url(
    JSON.stringify({
      sub,
      iat: nowSec,
      exp: nowSec + 600,
      aud: PROJECT,
      iss: `https://securetoken.google.com/${PROJECT}`
    })
  );
  const signature = b64url(crypto.createSign('RSA-SHA256').update(`${header}.${payload}`).sign(key));
  return `${header}.${payload}.${signature}`;
}

function certsResponse(keys, { maxAge = 3600 } = {}) {
  return {
    ok: true,
    status: 200,
    headers: { get: (name) => (String(name).toLowerCase() === 'cache-control' ? `public, max-age=${maxAge}` : null) },
    json: async () => keys
  };
}

const keyAOnly = { 'kid-a': pem(KEY_A) };
const keyBOnly = { 'kid-b': pem(KEY_B) };
const bothKeys = { 'kid-a': pem(KEY_A), 'kid-b': pem(KEY_B) };

/** A fetch stub that answers from a script and counts how many times it was called. */
function scriptedFetch(script) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    const step = script[Math.min(calls.length - 1, script.length - 1)];
    return step();
  };
  impl.calls = calls;
  return impl;
}

const failing = (status = 503) => () => {
  const err = new Error(`certificate fetch failed ${status}`);
  err.status = status;
  return Promise.reject(err);
};

test.beforeEach(() => resetFirebaseCertCache());

test('a Google outage after a warm cache still verifies tokens instead of rejecting every one', async () => {
  // max-age=0 makes the entry stale immediately, so the next call takes the refresh path - which is
  // the path that used to throw and reject the token.
  const fetchImpl = scriptedFetch([() => certsResponse(keyAOnly, { maxAge: 0 }), failing(503), failing(503)]);
  const warm = await verifyFirebaseIdToken(idToken(), { projectId: PROJECT, fetchImpl });
  assert.equal(warm.uid, 'user-1');

  const duringOutage = await verifyFirebaseIdToken(idToken(), { projectId: PROJECT, fetchImpl });
  assert.equal(duringOutage.uid, 'user-1', 'the cached keys must keep serving through the outage');
});

test('a failing refresh is not attempted again on every request', async () => {
  const fetchImpl = scriptedFetch([() => certsResponse(keyAOnly, { maxAge: 0 }), failing(503)]);
  await verifyFirebaseIdToken(idToken(), { projectId: PROJECT, fetchImpl });
  const before = fetchImpl.calls.length;

  for (let i = 0; i < 5; i += 1) {
    const user = await verifyFirebaseIdToken(idToken(), { projectId: PROJECT, fetchImpl });
    assert.equal(user.uid, 'user-1');
  }
  // The retry inside the refresh is allowed its one extra attempt; five more requests are not five
  // more attempts at Google.
  assert.ok(
    fetchImpl.calls.length - before <= 2,
    `a failed refresh was retried on every request: ${fetchImpl.calls.length - before} attempts for 5 requests`
  );
});

test('a rotated key is picked up by refetching instead of being refused until the cache expires', async () => {
  // The cache is warm and fresh with the old key only, which is the state a rotation lands in.
  const fetchImpl = scriptedFetch([() => certsResponse(keyAOnly), () => certsResponse(bothKeys)]);
  const first = await verifyFirebaseIdToken(idToken(), { projectId: PROJECT, fetchImpl });
  assert.equal(first.uid, 'user-1');
  assert.equal(fetchImpl.calls.length, 1);

  const rotated = await verifyFirebaseIdToken(idToken({ kid: 'kid-b', key: KEY_B.privateKey }), {
    projectId: PROJECT,
    fetchImpl,
    minForcedRefreshMs: 0
  });
  assert.equal(rotated.uid, 'user-1', 'a token signed with a newly published key must verify');
  assert.equal(fetchImpl.calls.length, 2, 'the unknown kid should trigger exactly one refetch');
});

test('a flood of tokens naming a key Google does not publish cannot flood Google', async () => {
  const fetchImpl = scriptedFetch([() => certsResponse(keyAOnly)]);
  await verifyFirebaseIdToken(idToken(), { projectId: PROJECT, fetchImpl });
  const before = fetchImpl.calls.length;

  for (let i = 0; i < 5; i += 1) {
    await assert.rejects(
      verifyFirebaseIdToken(idToken({ kid: 'kid-made-up', key: KEY_B.privateKey }), { projectId: PROJECT, fetchImpl }),
      /Unknown Firebase signing key ID/
    );
  }
  assert.ok(
    fetchImpl.calls.length - before <= 1,
    `five unknown-kid tokens caused ${fetchImpl.calls.length - before} refreshes`
  );
});

test('the certificate fetch has a deadline, so a hanging Google does not hold the request', { timeout: 5_000 }, async () => {
  // A fetch that honours the signal and never answers: the shape of a request whose socket has gone
  // quiet. A promise that ignores the signal could not be aborted by anything, so it would prove
  // nothing about the deadline.
  const never = (url, init = {}) =>
    new Promise((resolve, reject) => {
      // A real socket would hold the event loop open; this fake has to as well, or an unref'd
      // deadline has nothing to fire into.
      const keepAlive = setTimeout(() => {}, 2_000);
      if (init.signal) {
        init.signal.addEventListener('abort', () => {
          clearTimeout(keepAlive);
          reject(init.signal.reason);
        });
      }
    });
  const startedAt = Date.now();
  await assert.rejects(
    verifyFirebaseIdToken(idToken(), { projectId: PROJECT, fetchImpl: never, timeoutMs: 60 }),
    (err) => {
      assert.equal(err.code, 'OUTBOUND_TIMEOUT', `expected a timeout, got ${err.name}: ${err.message}`);
      return true;
    }
  );
  assert.ok(Date.now() - startedAt < 3_000, 'the deadline did not bound the fetch');
});

test('a transient 5xx on the certificate fetch is retried rather than failing the request', async () => {
  const fetchImpl = scriptedFetch([failing(503), () => certsResponse(keyAOnly)]);
  const user = await verifyFirebaseIdToken(idToken(), { projectId: PROJECT, fetchImpl });
  assert.equal(user.uid, 'user-1');
  assert.equal(fetchImpl.calls.length, 2);
});

test('a signature that does not match the published key is still refused', async () => {
  const fetchImpl = scriptedFetch([() => certsResponse(keyAOnly)]);
  await assert.rejects(
    verifyFirebaseIdToken(idToken({ key: KEY_B.privateKey }), { projectId: PROJECT, fetchImpl }),
    /Invalid Firebase token signature/
  );
});
