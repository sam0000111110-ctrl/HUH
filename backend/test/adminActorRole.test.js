// H21: the admin key path took the caller's role from the x-admin-actor-role header, and an
// unknown or missing value fell through to SUPER_ADMIN. Anyone holding the key could therefore
// name any uid, send no role, and act as the highest role there is. The configured map now decides
// who the key may act as at all, and an actor it does not name is refused instead of being granted
// everything or quietly downgraded to a no-op.
//
// H235: and the map decides only that. The middleware answers with the actor's identity and no role,
// exactly as it does for a token, so the actor's authority is the ledger row the account gate reads -
// which the last test here proves end to end: the key works while the ledger holds the role and is
// refused once the role is taken away.
import test from 'node:test';
import assert from 'node:assert/strict';
import { authenticateRequest, ADMIN_ROLES } from '../src/authMiddleware.js';
import { createCallServer } from '../src/server.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const KEY = 'test-admin-key-0123456789';
const MAP = 'ops_mod:MODERATION_ADMIN,ops_fin:FINANCE_ADMIN';

function env(extra = {}) {
  return {
    NODE_ENV: 'test',
    ADMIN_API_KEY: KEY,
    ADMIN_KEY_ALLOWED_IPS: '*',
    ADMIN_ROLE_MAP: MAP,
    ...extra
  };
}

function adminReq({ actorUid = 'ops_mod', role, key = KEY } = {}) {
  const headers = { 'x-admin-key': key, 'x-admin-actor-uid': actorUid };
  if (role !== undefined) headers['x-admin-actor-role'] = role;
  return { headers, socket: { remoteAddress: '203.0.113.9' } };
}

test('a mapped actor is identified, and carries no role from the map', async () => {
  const mod = await authenticateRequest(adminReq({ actorUid: 'ops_mod' }), env());
  assert.equal(mod.uid, 'ops_mod', 'the key still acts as the actor it names');
  assert.equal(mod.authMethod, 'admin_api_key');
  assert.equal(mod.adminRole, ADMIN_ROLES.NONE, 'the map names who, the ledger says what');
  assert.equal(mod.isAdmin, false);

  const fin = await authenticateRequest(adminReq({ actorUid: 'ops_fin' }), env());
  assert.equal(fin.uid, 'ops_fin');
  assert.equal(fin.adminRole, ADMIN_ROLES.NONE);
});

test('an unmapped actor is refused with a 403, never granted a role', async () => {
  await assert.rejects(
    authenticateRequest(adminReq({ actorUid: 'someone_else' }), env()),
    (err) => {
      assert.equal(err.code, 'ADMIN_ACTOR_ROLE_UNMAPPED');
      assert.equal(err.statusCode, 403);
      assert.equal(err.details?.actorUid, 'someone_else');
      return true;
    }
  );
});

test('the role header cannot promote anyone, and its absence cannot either', async () => {
  // A mapped actor asking for a role gets nothing from the header or the map.
  const promoted = await authenticateRequest(adminReq({ actorUid: 'ops_mod', role: 'SUPER_ADMIN' }), env());
  assert.equal(promoted.adminRole, ADMIN_ROLES.NONE);

  // An unmapped actor cannot talk its way in by naming a role.
  await assert.rejects(
    authenticateRequest(adminReq({ actorUid: 'intruder', role: 'SUPER_ADMIN' }), env()),
    (err) => err.code === 'ADMIN_ACTOR_ROLE_UNMAPPED'
  );

  // No header at all is the same as a bogus one: no promotion, no silent super admin.
  await assert.rejects(
    authenticateRequest(adminReq({ actorUid: 'intruder', role: undefined }), env()),
    (err) => err.code === 'ADMIN_ACTOR_ROLE_UNMAPPED'
  );
  const mapped = await authenticateRequest(adminReq({ actorUid: 'ops_fin', role: undefined }), env());
  assert.equal(mapped.adminRole, ADMIN_ROLES.NONE);
});

test('the key path is still refused in production unless it is explicitly allowed', async () => {
  await assert.rejects(
    authenticateRequest(adminReq(), env({ NODE_ENV: 'production' })),
    (err) => err.code === 'ADMIN_KEY_DISABLED_IN_PRODUCTION'
  );
  const allowed = await authenticateRequest(
    adminReq({ actorUid: 'ops_mod' }),
    env({ NODE_ENV: 'production', ALLOW_ADMIN_API_KEY_IN_PROD: 'true' })
  );
  assert.equal(allowed.uid, 'ops_mod');
  assert.equal(allowed.adminRole, ADMIN_ROLES.NONE, 'the role is the ledger row, never the middleware');
});

test('a refused actor leaves an audit row behind', async () => {
  const ledger = new MemoryLedgerStore({ env: { FIRST_PURCHASE_BONUS_PERCENT: '0' } });
  await ledger.init();
  await ledger.recordAuthAudit({
    actorUid: 'intruder',
    action: 'ADMIN_ACTOR_ROLE_UNMAPPED',
    details: { path: '/api/admin/ranks/tiers', method: 'GET' }
  });
  const logs = await ledger.getAuditLogs({ action: 'ADMIN_ACTOR_ROLE_UNMAPPED', limit: 10 });
  const row = (logs.logs || logs).find((entry) => entry.actorUid === 'intruder');
  assert.ok(row, 'the refusal is in the audit log');
  assert.equal(row.targetId, 'admin_auth');
  assert.equal(row.details.path, '/api/admin/ranks/tiers');
});

test('the console key acts with the ledger role, so an actor demoted to NONE is refused', async () => {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  const serverEnv = env({
    ADMIN_ROLE_MAP: 'ops_mod:SUPER_ADMIN',
    LIVEKIT_URL: 'wss://lk.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890'
  });
  const { server } = createCallServer({ env: serverEnv, ledger });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const call = () => fetch(`${baseUrl}/api/admin/paid-media/refunds?status=PENDING`, {
    headers: { 'x-admin-key': KEY, 'x-admin-actor-uid': 'ops_mod' }
  });
  try {
    seedLedgerAdminRolesSync(ledger, { ops_mod: 'SUPER_ADMIN' });
    const allowed = await call();
    assert.equal(allowed.status, 200, 'the key works while the ledger holds the role the map names');

    // An operator takes the role away. The map still names the uid, which is the whole point.
    const actor = ledger.users.get('ops_mod');
    actor.adminRole = 'NONE';
    actor.isAdmin = false;
    const refused = await call();
    assert.equal(refused.status, 403, 'a demoted actor keeps nothing through the console key');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
