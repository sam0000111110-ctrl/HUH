// Dev auth is a door, not a default. It opened whenever NODE_ENV was anything other than the exact
// string 'production', so a deploy that never set NODE_ENV accepted `Bearer dev:<any uid>` as that
// user: no signature, no expiry, any account. It now takes an explicit ALLOW_DEV_AUTH=true *and* a
// named non-production NODE_ENV, and a refused dev token gets a clean 401 instead of falling
// through to Firebase verification.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { authenticateRequest } from '../src/authMiddleware.js';

const devReq = (uid = 'someone') => ({
  headers: { authorization: `Bearer dev:${uid}` },
  socket: { remoteAddress: '203.0.113.9' }
});

function env(extra = {}) {
  return {
    LIVEKIT_URL: 'wss://lk.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    ...extra
  };
}

const refuses = (err) => {
  assert.equal(err.code, 'DEV_AUTH_DISABLED', `expected DEV_AUTH_DISABLED, got ${err.code || err.message}`);
  assert.equal(err.statusCode, 401);
  return true;
};

test('an unset NODE_ENV refuses a dev token even with the flag on', async () => {
  await assert.rejects(authenticateRequest(devReq(), env({ ALLOW_DEV_AUTH: 'true' })), refuses);
});

test('production refuses a dev token even with the flag on', async () => {
  await assert.rejects(authenticateRequest(devReq(), env({ ALLOW_DEV_AUTH: 'true', NODE_ENV: 'production' })), refuses);
});

test('without the flag a dev token is refused in a non-production environment', async () => {
  await assert.rejects(authenticateRequest(devReq(), env({ NODE_ENV: 'test' })), refuses);
});

test('the flag plus a named non-production environment accepts the dev token', async () => {
  for (const nodeEnv of ['test', 'development', 'staging']) {
    const user = await authenticateRequest(devReq('dev_user'), env({ ALLOW_DEV_AUTH: 'true', NODE_ENV: nodeEnv }));
    assert.ok(user, `dev auth works in ${nodeEnv} when it is asked for`);
    assert.equal(user.uid, 'dev_user');
  }
});
