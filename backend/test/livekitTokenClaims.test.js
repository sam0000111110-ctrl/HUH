// What the LiveKit webhook token must carry is part of the check, not a detail of whoever sends it.
//
// Two claims were unenforced. `exp` was optional: the verifier only compared it when it was already
// a number, so a token minted without one never expired and a single captured Authorization header
// could end a broadcast by room name for as long as the secret lived. And the issuer was never
// looked at, so a token signed with this deployment's secret under any other key name verified as
// ours.
//
// The minting side settles what a good token looks like: `createParticipantToken` and
// `createRoomAdminToken` both set `iss: apiKey`, and LiveKit's own webhook sender builds its token
// through `auth.NewAccessToken(apiKey, apiSecret)`, whose `ToJWT` writes `iss` from that key and
// `exp` from a five-minute validity. So requiring both is requiring what is already sent, not a new
// contract: no token already in the wild is refused by this, which is why it is not behind a flag.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createCallServer } from '../src/server.js';
import { signHs256Jwt, verifyHs256Jwt } from '../src/livekitJwt.js';

const SECRET = 'lk_secret_12345678901234567890';
const API_KEY = 'lk_test_key';
const now = () => Math.floor(Date.now() / 1000);
const sha = (body) => crypto.createHash('sha256').update(body, 'utf8').digest('base64');

test('a token with no exp at all is refused', () => {
  const noExp = signHs256Jwt({ iss: API_KEY, nbf: now() - 5 }, SECRET);
  assert.throws(() => verifyHs256Jwt(noExp, SECRET, now(), API_KEY), /exp/i);
});

test('an exp that is present but not a number is refused', () => {
  const stringExp = signHs256Jwt({ iss: API_KEY, exp: String(now() + 300) }, SECRET);
  assert.throws(() => verifyHs256Jwt(stringExp, SECRET, now(), API_KEY), /exp/i);
});

test('an expired token is still refused, now on the claim it must carry', () => {
  const expired = signHs256Jwt({ iss: API_KEY, exp: now() - 1 }, SECRET);
  assert.throws(() => verifyHs256Jwt(expired, SECRET, now(), API_KEY), /expired/i);
});

test('a token from a different issuer is refused', () => {
  const foreign = signHs256Jwt({ iss: 'lk_another_project', exp: now() + 300 }, SECRET);
  assert.throws(() => verifyHs256Jwt(foreign, SECRET, now(), API_KEY), /issuer/i);
});

test('a good token is still accepted, with the claims it was minted with', () => {
  const good = signHs256Jwt({ iss: API_KEY, nbf: now() - 5, exp: now() + 300, sub: 'uid1' }, SECRET);
  const claims = verifyHs256Jwt(good, SECRET, now(), API_KEY);
  assert.equal(claims.iss, API_KEY);
  assert.equal(claims.sub, 'uid1');
  assert.equal(typeof claims.exp, 'number');
});

// The verifier is only half of it: what the route passes in is what actually decides. A token that
// is correctly signed and correctly bound to its body, but minted under another key name, has to be
// refused at the route, or the check above is a function nobody calls with the issuer.
function startServer(env) {
  const { server } = createCallServer({ env });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

async function post(baseUrl, body, token) {
  const res = await fetch(`${baseUrl}/api/webhooks/livekit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body
  });
  return res.status;
}

test('the webhook route refuses a token from another issuer and still accepts its own', async () => {
  const env = { LIVEKIT_URL: 'wss://test.livekit.local', LIVEKIT_API_KEY: API_KEY, LIVEKIT_API_SECRET: SECRET };
  const srv = await startServer(env);
  try {
    const body = JSON.stringify({ event: 'room_finished', room: { name: 'no_such_room' } });
    const own = signHs256Jwt({ iss: API_KEY, exp: now() + 300, sha256: sha(body) }, SECRET);
    const foreign = signHs256Jwt({ iss: 'lk_another_project', exp: now() + 300, sha256: sha(body) }, SECRET);
    const noExp = signHs256Jwt({ iss: API_KEY, sha256: sha(body) }, SECRET);

    assert.equal(await post(srv.baseUrl, body, foreign), 401, 'a correctly signed token from another issuer');
    assert.equal(await post(srv.baseUrl, body, noExp), 401, 'a correctly signed token with no expiry');
    assert.equal(await post(srv.baseUrl, body, own), 200, 'the deployment\'s own token still gets through');
  } finally {
    await srv.close();
  }
});
