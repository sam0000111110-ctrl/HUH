// The authenticated identity carries no authority. The ledger row is the authority, read at the
// account gate, and the deployment's ADMIN_ROLE_MAP/ADMIN_UIDS is only the source
// `/api/auth/sync` adopts a first admin from, once, with an audit row.
//
// #747 moved the gate and `/api/auth/sync` onto the ledger, but `authenticateRequest` still merged
// the token's `adminRole` claim (and the configured map) into the request user, so the middleware
// answered `{adminRole: 'SUPER_ADMIN', isAdmin: true}` for a token that claimed it and for a uid the
// map named, and the admin-console key path returned the map's role as `isAdmin: true`. No route
// read those fields - every admin route reads the ledger-built `effectiveUser` - so this closes a
// route-shaped hole rather than an exploitable one: the next route that reads `user.isAdmin` would
// have inherited exactly the hole #747 closed.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { authenticateRequest, ADMIN_ROLES } from '../src/authMiddleware.js';

const BASE_ENV = {
  LIVEKIT_URL: 'wss://livekit.test.invalid',
  LIVEKIT_API_KEY: 'lk_key',
  LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890'
};

const signedIn = (token = 'u:someone') => ({
  headers: { authorization: `Bearer ${token}` },
  socket: { remoteAddress: '203.0.113.9' }
});

// What a verifier hands back for a token whose claims were set out of band: Firebase's own verifier
// reads `adminRole` off the payload, so a test verifier does the same thing here.
const claimingVerifier = async (token) => {
  if (!token.startsWith('u:')) return null;
  return { uid: token.slice(2), name: token.slice(2), adminRole: ADMIN_ROLES.SUPER_ADMIN, isAdmin: true };
};

const plainVerifier = async (token) => {
  if (!token.startsWith('u:')) return null;
  return { uid: token.slice(2), name: token.slice(2) };
};

test('a token that claims SUPER_ADMIN hands the request no role', async () => {
  const user = await authenticateRequest(signedIn(), { ...BASE_ENV }, claimingVerifier);
  assert.equal(user.uid, 'someone', 'the request is still that account');
  assert.equal(user.adminRole, ADMIN_ROLES.NONE, 'a claim is not a role');
  assert.equal(user.isAdmin, false, 'a claim is not admin');
});

test('a uid the configured role map names hands the request no role either', async () => {
  const user = await authenticateRequest(
    signedIn('u:ops_finance'),
    { ...BASE_ENV, ADMIN_ROLE_MAP: 'ops_finance:FINANCE_ADMIN', ADMIN_UIDS: 'ops_root' },
    plainVerifier
  );
  assert.equal(user.adminRole, ADMIN_ROLES.NONE, 'the map is an adoption source, not runtime authority');
  assert.equal(user.isAdmin, false);
});

test('an admin-key request hands the request no role either', async () => {
  const req = {
    headers: {
      'x-admin-key': 'key_123',
      'x-admin-actor-uid': 'ops_finance'
    },
    socket: { remoteAddress: '127.0.0.1' }
  };
  const user = await authenticateRequest(req, {
    ...BASE_ENV,
    ADMIN_API_KEY: 'key_123',
    ADMIN_ROLE_MAP: 'ops_finance:FINANCE_ADMIN'
  });
  assert.equal(user.uid, 'ops_finance', 'the key still acts as the actor it names');
  assert.equal(user.authMethod, 'admin_api_key', 'the console path is still identified as itself');
  assert.equal(user.adminRole, ADMIN_ROLES.NONE, 'the map names who the key may act as, not what they may do');
  assert.equal(user.isAdmin, false);
});

test('a dev token hands the request no role', async () => {
  const user = await authenticateRequest(
    { headers: { authorization: 'Bearer dev:dev_user' }, socket: { remoteAddress: '203.0.113.9' } },
    { ...BASE_ENV, ALLOW_DEV_AUTH: 'true', NODE_ENV: 'development', ADMIN_UIDS: 'dev_user' }
  );
  assert.equal(user.uid, 'dev_user');
  assert.equal(user.adminRole, ADMIN_ROLES.NONE);
  assert.equal(user.isAdmin, false);
});
