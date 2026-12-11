// Per-admin permissions, phase 1: the vocabulary, the resolver, and the two reads.
//
// The guarantee this file exists for is that nothing widens. Every admin today is a role with no
// stored list, so each role must resolve to exactly the permissions it holds today - one test per
// role, comparing the resolved set with a list written out here rather than with the preset the
// catalogue publishes, because the preset is built from the same matrix the resolver reads and a
// comparison between them would move both sides together. A stored list narrows or extends that role,
// and the account that must never be narrowed is the super admin, whose set stays implicit.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ADMIN_PERMISSIONS,
  ADMIN_ROLES,
  SUPER_ADMIN_EXCLUDED_PERMISSIONS,
  adminPermissionCatalog,
  adminRolePresets,
  hasAdminPermission,
  normalizeAdminPermissions,
  resolveAdminPermissions
} from '../src/authMiddleware.js';
import { createCallServer } from '../src/server.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const as = (adminRole, adminPermissions) => ({ uid: `who_${adminRole}`, adminRole, adminPermissions });

test('every permission the platform has appears in the catalogue exactly once', () => {
  const catalog = adminPermissionCatalog();
  assert.equal(catalog.length, Object.values(ADMIN_PERMISSIONS).length);
  assert.equal(new Set(catalog.map((entry) => entry.name)).size, catalog.length);
  // The five money permissions are a list, not a judgement made at a rule site.
  assert.deepEqual(
    catalog.filter((entry) => entry.money).map((entry) => entry.name).sort(),
    [
      ADMIN_PERMISSIONS.BILLING_VOID,
      ADMIN_PERMISSIONS.COIN_TRANSFER_ADMIN,
      ADMIN_PERMISSIONS.ECONOMY_CONFIG_WRITE,
      ADMIN_PERMISSIONS.PAYOUTS_IBAN_REVEAL,
      ADMIN_PERMISSIONS.PAYOUTS_REVIEW
    ].sort()
  );
  for (const entry of catalog) {
    assert.ok(entry.group && typeof entry.group === 'string', `${entry.name} has a group`);
  }
});

// What each role holds, written out. Not read from the matrix: the resolver and the preset both come
// from `ROLE_PERMISSION_MATRIX`, so asserting one against the other compares the matrix with itself
// and passes a swap. This list is the independent side of the comparison - if a permission moves
// between roles, or a role gains one, the deepEqual below fails on the membership, not just the count.
const ROLE_HOLDS = {
  [ADMIN_ROLES.SUPER_ADMIN]: [
    ADMIN_PERMISSIONS.AGE_REVIEWS,
    ADMIN_PERMISSIONS.REPORTS_MODERATION,
    ADMIN_PERMISSIONS.USER_STATUS,
    ADMIN_PERMISSIONS.MODERATION_SAMPLES,
    ADMIN_PERMISSIONS.STREAM_TERMINATE,
    ADMIN_PERMISSIONS.PAYOUTS_REVIEW,
    ADMIN_PERMISSIONS.ECONOMY_CONFIG_READ,
    ADMIN_PERMISSIONS.ECONOMY_CONFIG_WRITE,
    ADMIN_PERMISSIONS.BILLING_VOID,
    ADMIN_PERMISSIONS.HOST_APPLICATIONS,
    ADMIN_PERMISSIONS.AGENCY_ROLES_WRITE,
    ADMIN_PERMISSIONS.ADMIN_ROLES_WRITE,
    ADMIN_PERMISSIONS.CALLS_READ,
    ADMIN_PERMISSIONS.CALLS_WRITE,
    ADMIN_PERMISSIONS.BADGES_READ,
    ADMIN_PERMISSIONS.BADGES_WRITE,
    ADMIN_PERMISSIONS.AUDIT_LOGS_READ,
    ADMIN_PERMISSIONS.APP_COPY_WRITE,
    ADMIN_PERMISSIONS.CONTENT_PURGE_READ,
    ADMIN_PERMISSIONS.CONTENT_PURGE_REQUEUE,
    ADMIN_PERMISSIONS.COIN_TRANSFER_ADMIN
  ],
  [ADMIN_ROLES.FINANCE_ADMIN]: [
    ADMIN_PERMISSIONS.PAYOUTS_REVIEW,
    ADMIN_PERMISSIONS.PAYOUTS_IBAN_REVEAL,
    ADMIN_PERMISSIONS.ECONOMY_CONFIG_READ,
    ADMIN_PERMISSIONS.BILLING_VOID,
    ADMIN_PERMISSIONS.CALLS_READ,
    ADMIN_PERMISSIONS.CALLS_WRITE,
    ADMIN_PERMISSIONS.AUDIT_LOGS_READ
  ],
  [ADMIN_ROLES.MODERATION_ADMIN]: [
    ADMIN_PERMISSIONS.AGE_REVIEWS,
    ADMIN_PERMISSIONS.REPORTS_MODERATION,
    ADMIN_PERMISSIONS.USER_STATUS,
    ADMIN_PERMISSIONS.MODERATION_SAMPLES,
    ADMIN_PERMISSIONS.STREAM_TERMINATE
  ],
  [ADMIN_ROLES.AGENCY_MANAGER]: [ADMIN_PERMISSIONS.HOST_APPLICATIONS, ADMIN_PERMISSIONS.AGENCY_ROLES_WRITE]
};

for (const role of [ADMIN_ROLES.SUPER_ADMIN, ADMIN_ROLES.FINANCE_ADMIN, ADMIN_ROLES.MODERATION_ADMIN, ADMIN_ROLES.AGENCY_MANAGER]) {
  test(`${role} with no stored list resolves to exactly the permissions it holds today`, () => {
    const holds = [...ROLE_HOLDS[role]].sort();
    // The count is what catches a widening that adds nothing recognisable; the list catches a swap.
    assert.equal(holds.length, new Set(holds).size, `${role} has no duplicates in the written-out list`);
    assert.deepEqual(resolveAdminPermissions(as(role)), holds);
    assert.deepEqual(adminRolePresets()[role], holds, 'and the catalogue publishes the same list');
    for (const permission of Object.values(ADMIN_PERMISSIONS)) {
      assert.equal(hasAdminPermission(as(role), permission), holds.includes(permission), `${role} / ${permission}`);
    }
  });
}

test('the super admin is implicit-all except the IBAN, and is never stored', () => {
  const resolved = resolveAdminPermissions(as(ADMIN_ROLES.SUPER_ADMIN));
  assert.equal(resolved.length, Object.values(ADMIN_PERMISSIONS).length - SUPER_ADMIN_EXCLUDED_PERMISSIONS.length);
  assert.equal(resolved.includes(ADMIN_PERMISSIONS.PAYOUTS_IBAN_REVEAL), false);
  // A stored list cannot narrow him: the implicit set wins, which is what keeps a new permission from
  // silently missing the one account that has to keep up with the platform.
  assert.deepEqual(resolveAdminPermissions(as(ADMIN_ROLES.SUPER_ADMIN, [ADMIN_PERMISSIONS.CALLS_READ])), resolved);
});

test('a stored list is what the checks read, in both directions', () => {
  const moderator = as(ADMIN_ROLES.MODERATION_ADMIN, [ADMIN_PERMISSIONS.PAYOUTS_REVIEW]);
  assert.equal(hasAdminPermission(moderator, ADMIN_PERMISSIONS.PAYOUTS_REVIEW), true, 'granted beyond the role');
  assert.equal(hasAdminPermission(moderator, ADMIN_PERMISSIONS.REPORTS_MODERATION), false, 'and the role it came from no longer applies');

  const narrowed = as(ADMIN_ROLES.FINANCE_ADMIN, [ADMIN_PERMISSIONS.CALLS_READ]);
  assert.equal(hasAdminPermission(narrowed, ADMIN_PERMISSIONS.PAYOUTS_REVIEW), false);
  assert.equal(hasAdminPermission(narrowed, ADMIN_PERMISSIONS.CALLS_READ), true);

  // An empty list is a decision, not a missing value: it means this account holds nothing.
  const emptied = as(ADMIN_ROLES.MODERATION_ADMIN, []);
  assert.deepEqual(resolveAdminPermissions(emptied), []);
  assert.equal(hasAdminPermission(emptied, ADMIN_PERMISSIONS.REPORTS_MODERATION), false);
});

test('an unknown or malformed entry narrows rather than widens', () => {
  assert.deepEqual(normalizeAdminPermissions(['payouts_review', 'NOT_A_PERMISSION', '', null, 7, 'PAYOUTS_REVIEW']), [
    ADMIN_PERMISSIONS.PAYOUTS_REVIEW
  ]);
  assert.equal(normalizeAdminPermissions('PAYOUTS_REVIEW'), null, 'a string is not a list');
  assert.equal(normalizeAdminPermissions(undefined), null);
  assert.equal(hasAdminPermission(as(ADMIN_ROLES.FINANCE_ADMIN, ['SUPER_ADMIN']), ADMIN_PERMISSIONS.PAYOUTS_REVIEW), false);
});

test('a role of NONE holds nothing, whatever list is stored beside it', () => {
  assert.deepEqual(resolveAdminPermissions(as(ADMIN_ROLES.NONE, [ADMIN_PERMISSIONS.PAYOUTS_REVIEW])), []);
  assert.equal(hasAdminPermission(as(ADMIN_ROLES.NONE), ADMIN_PERMISSIONS.CALLS_READ), false);
});

async function startServer() {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  const env = {
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    ANDROID_PACKAGE_NAME: 'com.aistudio.ayer.live'
  };
  const tokenVerifier = async (token) => {
    const role = token.startsWith('u:') ? token.slice(2) : null;
    return role ? { uid: `who_${role}`, name: role, email: `${role}@example.com`, adminRole: role } : null;
  };
  seedLedgerAdminRolesSync(ledger, Object.fromEntries(Object.values(ADMIN_ROLES).map((r) => [`who_${r}`, r])));
  const { server } = createCallServer({ env, ledger, tokenVerifier });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, role) => {
    const res = await fetch(`${baseUrl}${path}`, { method, headers: { Authorization: `Bearer u:${role}` } });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  return { call, close: () => new Promise((r) => server.close(r)) };
}

test('the catalogue is readable by any admin, and the resolved grant only by the permission that can change one', async () => {
  const srv = await startServer();
  try {
    const catalogAsModerator = await srv.call('GET', '/api/admin/permissions/catalog', ADMIN_ROLES.MODERATION_ADMIN);
    assert.equal(catalogAsModerator.status, 200, JSON.stringify(catalogAsModerator.json));
    assert.equal(catalogAsModerator.json.permissions.length, Object.values(ADMIN_PERMISSIONS).length);
    assert.deepEqual(catalogAsModerator.json.roles.FINANCE_ADMIN, adminRolePresets().FINANCE_ADMIN);
    assert.deepEqual(catalogAsModerator.json.superAdminExcluded, [ADMIN_PERMISSIONS.PAYOUTS_IBAN_REVEAL]);

    const grantsAsModerator = await srv.call('GET', `/api/admin/users/who_${ADMIN_ROLES.FINANCE_ADMIN}/permissions`, ADMIN_ROLES.MODERATION_ADMIN);
    assert.equal(grantsAsModerator.status, 403, JSON.stringify(grantsAsModerator.json));
    assert.equal(grantsAsModerator.json.error, 'FORBIDDEN_ROLE_SCOPE');

    const grantsAsSuper = await srv.call('GET', `/api/admin/users/who_${ADMIN_ROLES.FINANCE_ADMIN}/permissions`, ADMIN_ROLES.SUPER_ADMIN);
    assert.equal(grantsAsSuper.status, 200, JSON.stringify(grantsAsSuper.json));
    // No stored list: the panel says "from the role", and the resolved set is the preset.
    assert.equal(grantsAsSuper.json.explicit, null);
    assert.deepEqual(grantsAsSuper.json.resolved, adminRolePresets().FINANCE_ADMIN);
    assert.deepEqual(grantsAsSuper.json.added, []);
    assert.deepEqual(grantsAsSuper.json.removed, []);

    const missing = await srv.call('GET', '/api/admin/users/nobody_here/permissions', ADMIN_ROLES.SUPER_ADMIN);
    assert.equal(missing.status, 404);
  } finally {
    await srv.close();
  }
});
