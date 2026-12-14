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
import { grantLedgerAdminRole, seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';
import { MemoryLedgerStore, PLATFORM_TREASURY_UID } from '../src/ledgerStore.js';

const as = (adminRole, adminPermissions) => ({ uid: `who_${adminRole}`, adminRole, adminPermissions });

test('every permission the platform has appears in the catalogue exactly once', () => {
  const catalog = adminPermissionCatalog();
  assert.equal(catalog.length, Object.values(ADMIN_PERMISSIONS).length);
  assert.equal(new Set(catalog.map((entry) => entry.name)).size, catalog.length);
  // The money permissions are a list, not a judgement made at a rule site.
  assert.deepEqual(
    catalog.filter((entry) => entry.money).map((entry) => entry.name).sort(),
    [
      ADMIN_PERMISSIONS.AGENT_REWARDS_ADMIN,
      ADMIN_PERMISSIONS.BILLING_VOID,
      ADMIN_PERMISSIONS.COIN_TRANSFER_ADMIN,
      ADMIN_PERMISSIONS.ECONOMY_CONFIG_WRITE,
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
    ADMIN_PERMISSIONS.COIN_TRANSFER_ADMIN,
    ADMIN_PERMISSIONS.AGENT_REWARDS_ADMIN
  ],
  [ADMIN_ROLES.FINANCE_ADMIN]: [
    ADMIN_PERMISSIONS.PAYOUTS_REVIEW,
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

test('the super admin is implicit-all, and is never stored', () => {
  const resolved = resolveAdminPermissions(as(ADMIN_ROLES.SUPER_ADMIN));
  // The exclusion list is empty since migration 054 retired the one permission that was on it: a
  // permission that only opened a stored IBAN. The mechanism stays, and this asserts it is not
  // quietly holding something back.
  assert.deepEqual(SUPER_ADMIN_EXCLUDED_PERMISSIONS, []);
  assert.equal(resolved.length, Object.values(ADMIN_PERMISSIONS).length);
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

async function startServer(extraEnv = {}) {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  const env = {
    ...extraEnv,
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    ANDROID_PACKAGE_NAME: 'com.aistudio.ayer.live'
  };
  const tokenVerifier = async (token) => {
    const role = token.startsWith('u:') ? token.slice(2) : null;
    return role ? { uid: `who_${role}`, name: role, email: `${role}@example.com`, adminRole: role } : null;
  };
  // A second super admin, because two-person approval is unsatisfiable with one: only a super admin
  // holds ADMIN_ROLES_WRITE, so a lone super admin has nobody to approve him. That is the reason
  // PAYOUT_DESTINATION_TWO_PERSON is off while Sam is the only admin, and the fixture says so.
  seedLedgerAdminRolesSync(ledger, {
    ...Object.fromEntries(Object.values(ADMIN_ROLES).map((r) => [`who_${r}`, r])),
    who_SUPER_ADMIN_2: ADMIN_ROLES.SUPER_ADMIN
  });
  const { server } = createCallServer({ env, ledger, tokenVerifier });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, role, body) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { Authorization: `Bearer u:${role}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  return { call, ledger, close: () => new Promise((r) => server.close(r)) };
}

test('the catalogue is readable by any admin, and the resolved grant only by the permission that can change one', async () => {
  const srv = await startServer();
  try {
    const catalogAsModerator = await srv.call('GET', '/api/admin/permissions/catalog', ADMIN_ROLES.MODERATION_ADMIN);
    assert.equal(catalogAsModerator.status, 200, JSON.stringify(catalogAsModerator.json));
    assert.equal(catalogAsModerator.json.permissions.length, Object.values(ADMIN_PERMISSIONS).length);
    assert.deepEqual(catalogAsModerator.json.roles.FINANCE_ADMIN, adminRolePresets().FINANCE_ADMIN);
    assert.deepEqual(catalogAsModerator.json.superAdminExcluded, [], 'nothing is withheld from the super admin');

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


// --- phase 2: the write path and its refusals -------------------------------------------------

const SUPER = ADMIN_ROLES.SUPER_ADMIN;

test('a super admin grants a permission the role does not have, and the audit row says what changed', async () => {
  const srv = await startServer();
  try {
    const granted = await srv.call('POST', `/api/admin/users/who_${ADMIN_ROLES.MODERATION_ADMIN}/permissions`, SUPER, {
      permissions: [ADMIN_PERMISSIONS.CALLS_READ]
    });
    assert.equal(granted.status, 200, JSON.stringify(granted.json));
    assert.deepEqual(granted.json.explicit, [ADMIN_PERMISSIONS.CALLS_READ]);
    assert.deepEqual(granted.json.resolved, [ADMIN_PERMISSIONS.CALLS_READ], 'the stored list is what applies');
    assert.deepEqual(granted.json.added, [ADMIN_PERMISSIONS.CALLS_READ]);
    assert.deepEqual(granted.json.previous, null);

    const audit = srv.ledger.auditLogs.find((row) => row.action === 'ADMIN_PERMISSIONS_CHANGED');
    assert.ok(audit, 'an audit row is written');
    assert.equal(audit.targetId, `who_${ADMIN_ROLES.MODERATION_ADMIN}`);
    assert.deepEqual(audit.details.next, [ADMIN_PERMISSIONS.CALLS_READ]);
  } finally {
    await srv.close();
  }
});

test('nothing is withheld from the super admin, so the escalation rule is unreachable from the panel', async () => {
  const srv = await startServer();
  try {
    // Until migration 054 this test exercised the anti-escalation rule with the one permission a
    // super admin did not hold implicitly (the IBAN reveal). That permission is gone, the exclusion
    // list is empty, and the rule can no longer be reached through the route: only a super admin
    // holds ADMIN_ROLES_WRITE, and a super admin now resolves to the whole catalogue. The rule stays
    // in the route for the case an exclusion comes back, and the assertion here is the honest one -
    // the grant succeeds because the caller does hold what he hands out.
    const granted = await srv.call('POST', `/api/admin/users/who_${ADMIN_ROLES.MODERATION_ADMIN}/permissions`, SUPER, {
      permissions: [ADMIN_PERMISSIONS.PAYOUTS_REVIEW]
    });
    assert.equal(granted.status, 200, JSON.stringify(granted.json));
    assert.ok(granted.json.resolved.includes(ADMIN_PERMISSIONS.PAYOUTS_REVIEW));

    // And a role without ADMIN_ROLES_WRITE still cannot reach the route at all.
    const moderator = await srv.call('POST', `/api/admin/users/who_${ADMIN_ROLES.FINANCE_ADMIN}/permissions`, ADMIN_ROLES.MODERATION_ADMIN, {
      permissions: [ADMIN_PERMISSIONS.CALLS_READ]
    });
    assert.equal(moderator.status, 403);
    assert.equal(moderator.json.error, 'FORBIDDEN_ROLE_SCOPE');
  } finally {
    await srv.close();
  }
});

test('a holder cannot take ADMIN_ROLES_WRITE away from himself', async () => {
  const srv = await startServer();
  try {
    const self = await srv.call('POST', `/api/admin/users/who_${SUPER}/permissions`, SUPER, {
      permissions: [ADMIN_PERMISSIONS.CALLS_READ]
    });
    assert.equal(self.status, 409, JSON.stringify(self.json));
    assert.equal(self.json.error, 'ADMIN_SELF_LOCKOUT_REFUSED');
  } finally {
    await srv.close();
  }
});

test('a name the platform does not know is refused, not dropped', async () => {
  const srv = await startServer();
  try {
    const typo = await srv.call('POST', `/api/admin/users/who_${ADMIN_ROLES.FINANCE_ADMIN}/permissions`, SUPER, {
      permissions: [ADMIN_PERMISSIONS.CALLS_READ, 'PAYOUTS_REVEIW']
    });
    assert.equal(typo.status, 400, JSON.stringify(typo.json));
    assert.equal(typo.json.error, 'UNKNOWN_PERMISSION');
    assert.deepEqual(typo.json.permissions, ['PAYOUTS_REVEIW']);
  } finally {
    await srv.close();
  }
});

test('a grant on a role that holds nothing is refused, because a list beside NONE reads as a grant', async () => {
  const srv = await startServer();
  try {
    const nobody = await srv.call('POST', '/api/admin/users/not_an_admin/permissions', SUPER, {
      permissions: [ADMIN_PERMISSIONS.CALLS_READ]
    });
    assert.equal(nobody.status, 404, JSON.stringify(nobody.json));
  } finally {
    await srv.close();
  }
});

test('with the two-person payout flag on, a money permission needs a second holder', async () => {
  const srv = await startServer({ PAYOUT_DESTINATION_TWO_PERSON: 'true' });
  try {
    const alone = await srv.call('POST', `/api/admin/users/who_${ADMIN_ROLES.MODERATION_ADMIN}/permissions`, SUPER, {
      permissions: [ADMIN_PERMISSIONS.PAYOUTS_REVIEW]
    });
    assert.equal(alone.status, 409, JSON.stringify(alone.json));
    assert.equal(alone.json.error, 'PAYOUT_TWO_PERSON_REQUIRED');

    const seconded = await srv.call('POST', `/api/admin/users/who_${ADMIN_ROLES.MODERATION_ADMIN}/permissions`, SUPER, {
      permissions: [ADMIN_PERMISSIONS.PAYOUTS_REVIEW],
      approvedBy: 'who_SUPER_ADMIN_2'
    });
    assert.equal(seconded.status, 200, JSON.stringify(seconded.json));
    assert.deepEqual(seconded.json.resolved, [ADMIN_PERMISSIONS.PAYOUTS_REVIEW]);
  } finally {
    await srv.close();
  }
});


test('a finance admin can be edited, and his own list round-trips without losing a permission', async () => {
  // The escalation rule is about what a change ADDS. Comparing the whole resulting list with the
  // caller's set refused the finance admin's own list back to him - the one list the panel renders -
  // and the workaround, unchecking something, silently removed a permission for good.
  const srv = await startServer();
  try {
    const target = `who_${ADMIN_ROLES.FINANCE_ADMIN}`;
    const current = await srv.call('GET', `/api/admin/users/${target}/permissions`, SUPER);
    assert.equal(current.status, 200);
    assert.ok(current.json.resolved.includes(ADMIN_PERMISSIONS.BILLING_VOID), 'the finance preset holds BILLING_VOID');

    const roundTrip = await srv.call('POST', `/api/admin/users/${target}/permissions`, SUPER, { permissions: current.json.resolved });
    assert.equal(roundTrip.status, 200, JSON.stringify(roundTrip.json));
    assert.ok(roundTrip.json.resolved.includes(ADMIN_PERMISSIONS.BILLING_VOID), 'BILLING_VOID survives the round trip');

    // And an edit that removes one permission leaves the rest, BILLING_VOID included.
    const edited = await srv.call('POST', `/api/admin/users/${target}/permissions`, SUPER, {
      permissions: current.json.resolved.filter((permission) => permission !== ADMIN_PERMISSIONS.CALLS_READ)
    });
    assert.equal(edited.status, 200, JSON.stringify(edited.json));
    assert.equal(edited.json.resolved.includes(ADMIN_PERMISSIONS.CALLS_READ), false);
    assert.ok(edited.json.resolved.includes(ADMIN_PERMISSIONS.BILLING_VOID));
  } finally {
    await srv.close();
  }
});

test('with the flag on, removing a money permission needs an approver too, and the audit row names him', async () => {
  const srv = await startServer({ PAYOUT_DESTINATION_TWO_PERSON: 'true' });
  try {
    const target = `who_${ADMIN_ROLES.FINANCE_ADMIN}`;
    // The removal list holds no money permission at all, which is the case that separates the two
    // versions: with `touchesMoney` read from the stored list (null for every preset holder) the old
    // code saw nothing to check and allowed this with nobody named. Stripping one money permission
    // while leaving the others would have been caught either way, and the comment would have lied.
    const withoutPayouts = [ADMIN_PERMISSIONS.CALLS_READ];

    const removalAlone = await srv.call('POST', `/api/admin/users/${target}/permissions`, SUPER, { permissions: withoutPayouts });
    assert.equal(removalAlone.status, 409, JSON.stringify(removalAlone.json));
    assert.equal(removalAlone.json.error, 'PAYOUT_TWO_PERSON_REQUIRED');

    const removalSeconded = await srv.call('POST', `/api/admin/users/${target}/permissions`, SUPER, {
      permissions: withoutPayouts,
      approvedBy: 'who_SUPER_ADMIN_2'
    });
    assert.equal(removalSeconded.status, 200, JSON.stringify(removalSeconded.json));
    const audit = srv.ledger.auditLogs.find((row) => row.action === 'ADMIN_PERMISSIONS_CHANGED');
    assert.equal(audit.details.approvedBy, 'who_SUPER_ADMIN_2', 'the named approver is in the trail');
  } finally {
    await srv.close();
  }
});

test('the store refuses an unknown name and a bare string, so a direct caller cannot empty a list', async () => {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  seedLedgerAdminRolesSync(ledger, { admin_a: ADMIN_ROLES.FINANCE_ADMIN, admin_b: ADMIN_ROLES.SUPER_ADMIN });
  await ledger.adminSetUserPermissions({ reviewerUid: 'admin_b', targetUid: 'admin_a', permissions: [ADMIN_PERMISSIONS.CALLS_READ] });
  await assert.rejects(
    () => ledger.adminSetUserPermissions({ reviewerUid: 'admin_b', targetUid: 'admin_a', permissions: ['PAYOUTS_REVEIW'] }),
    (error) => error.code === 'UNKNOWN_PERMISSION'
  );
  await assert.rejects(
    () => ledger.adminSetUserPermissions({ reviewerUid: 'admin_b', targetUid: 'admin_a', permissions: ADMIN_PERMISSIONS.CALLS_READ }),
    (error) => error.code === 'INVALID_PERMISSIONS'
  );
  // Neither refusal wrote anything.
  const after = await ledger.getUserGateStateReadOnly('admin_a');
  assert.deepEqual(after.user.adminPermissions, [ADMIN_PERMISSIONS.CALLS_READ]);
});

test('the last holder of ADMIN_ROLES_WRITE cannot lose it, and the treasury does not count as a holder', async () => {
  // Called at the store, because through the route it is unreachable today: the only holder of
  // ADMIN_ROLES_WRITE is a super admin, so a caller who is not him would be a second holder. It is
  // still the rule that survives a second super admin being demoted, so it is pinned here.
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  // The treasury is a system row with no sign-in, so it can never be the admin that is left: it is
  // seeded here holding SUPER_ADMIN on purpose, and the refusal below must still fire.
  seedLedgerAdminRolesSync(ledger, { solo: ADMIN_ROLES.SUPER_ADMIN, [PLATFORM_TREASURY_UID]: ADMIN_ROLES.SUPER_ADMIN });
  await assert.rejects(
    () => ledger.adminSetUserPermissions({ reviewerUid: 'someone', targetUid: 'solo', permissions: [] }),
    (error) => error.code === 'LAST_PERMISSION_HOLDER_REFUSED'
  );
  // With a second holder the same call is allowed - that is what makes the refusal about the last one.
  seedLedgerAdminRolesSync(ledger, { second: ADMIN_ROLES.SUPER_ADMIN });
  const allowed = await ledger.adminSetUserPermissions({ reviewerUid: 'second', targetUid: 'solo', permissions: [] });
  assert.deepEqual(allowed.next, []);
});

test('a grant on a role that holds nothing is refused as such, not as a missing user', async () => {
  const srv = await startServer();
  try {
    await srv.ledger.ensureUser({ uid: 'plain_user', displayName: 'عادي', email: 'plain@example.com' });
    const notAdmin = await srv.call('POST', '/api/admin/users/plain_user/permissions', SUPER, { permissions: [] });
    assert.equal(notAdmin.status, 409, JSON.stringify(notAdmin.json));
    assert.equal(notAdmin.json.error, 'NOT_AN_ADMIN');
  } finally {
    await srv.close();
  }
});

// The role control is the one place that clears a stored list. Changing the role means "the preset
// applies", so the hand grants go with it. Only the memory store is pinned here: the Postgres clause
// is the same rule in SQL and nothing in this file runs it, so it stays غير متحقق until the database
// harness row covers it by name. Do not read this test as proof for the SQL half.
for (const [label, makeStore] of [
  ['memory', () => new MemoryLedgerStore({})] // memory only - see the comment above
]) {
  test(`${label} store: a role change drops the stored permission list`, async () => {
    const ledger = makeStore();
    for (const uid of ['boss', 'subject']) {
      await ledger.ensureUser({ uid, displayName: uid, email: `${uid}@example.com` });
    }
    // The reviewer's role travels on the call: the store reads the claimed role there, exactly as
    // the route passes it from the authenticated request.
    await ledger.adminSetUserRolesAndCommission({ reviewerUid: 'boss', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'boss', isAdmin: true, adminRole: 'SUPER_ADMIN' });
    await ledger.adminSetUserRolesAndCommission({ reviewerUid: 'boss', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'subject', isAdmin: true, adminRole: ADMIN_ROLES.FINANCE_ADMIN });
    await ledger.adminSetUserPermissions({
      reviewerUid: 'boss',
      targetUid: 'subject',
      permissions: [ADMIN_PERMISSIONS.BILLING_VOID]
    });
    const held = ledger.users.get('subject');
    assert.deepEqual(held.adminPermissions, [ADMIN_PERMISSIONS.BILLING_VOID]);
    // Same role: the list survives, because nothing about the preset changed.
    await ledger.adminSetUserRolesAndCommission({ reviewerUid: 'boss', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'subject', adminRole: ADMIN_ROLES.FINANCE_ADMIN });
    assert.deepEqual(ledger.users.get('subject').adminPermissions, [ADMIN_PERMISSIONS.BILLING_VOID]);
    // Different role: the preset applies and the hand grant is gone.
    await ledger.adminSetUserRolesAndCommission({ reviewerUid: 'boss', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'subject', adminRole: ADMIN_ROLES.MODERATION_ADMIN });
    assert.equal(ledger.users.get('subject').adminPermissions, null);
    assert.ok(!resolveAdminPermissions(ledger.users.get('subject')).includes(ADMIN_PERMISSIONS.BILLING_VOID));
  });
}

// The two-person rule is a presence check: it proves a second holder of ADMIN_ROLES_WRITE was named.
// A holder that cannot sign in is not a second person, and the platform treasury is the case that
// matters - it is a ledger row born SUPER_ADMIN (so on paper it holds ADMIN_ROLES_WRITE), it has no
// sign-in, and nothing about it can approve a grant. Naming it satisfied the rule with one person.
test('the platform treasury cannot be the second approver: a ledger row is not a person', async () => {
  const srv = await startServer({ PAYOUT_DESTINATION_TWO_PERSON: 'true' });
  try {
    // The row exists on any deployment that has minted platform revenue, and it is born SUPER_ADMIN.
    await srv.ledger.ensureUser({ uid: PLATFORM_TREASURY_UID });
    const row = await srv.ledger.getUserGateStateReadOnly(PLATFORM_TREASURY_UID);
    assert.equal(row.user.adminRole, ADMIN_ROLES.SUPER_ADMIN, 'the row this test is about really holds SUPER_ADMIN');
    assert.equal(
      hasAdminPermission(row.user, ADMIN_PERMISSIONS.ADMIN_ROLES_WRITE),
      true,
      'and on paper it holds the permission the approver check reads, so the refusal is not vacuous'
    );

    const refused = await srv.call('POST', `/api/admin/users/who_${ADMIN_ROLES.MODERATION_ADMIN}/permissions`, SUPER, {
      permissions: [ADMIN_PERMISSIONS.PAYOUTS_REVIEW],
      approvedBy: PLATFORM_TREASURY_UID
    });
    assert.equal(refused.status, 409, JSON.stringify(refused.json));
    assert.equal(refused.json.error, 'PAYOUT_TWO_PERSON_REQUIRED');
    assert.equal(
      srv.ledger.auditLogs.some((entry) => entry.action === 'ADMIN_PERMISSIONS_CHANGED'),
      false,
      'and nothing was written'
    );

    // A real second holder is still accepted, so the refusal is about the row and not about the flag.
    const seconded = await srv.call('POST', `/api/admin/users/who_${ADMIN_ROLES.MODERATION_ADMIN}/permissions`, SUPER, {
      permissions: [ADMIN_PERMISSIONS.PAYOUTS_REVIEW],
      approvedBy: 'who_SUPER_ADMIN_2'
    });
    assert.equal(seconded.status, 200, JSON.stringify(seconded.json));
  } finally {
    await srv.close();
  }
});

test('an approver that cannot act is refused, and the same uid works once it can', async () => {
  const srv = await startServer({ PAYOUT_DESTINATION_TWO_PERSON: 'true' });
  try {
    const approver = srv.ledger.users.get('who_SUPER_ADMIN_2');
    approver.status = 'SUSPENDED';
    const suspended = await srv.call('POST', `/api/admin/users/who_${ADMIN_ROLES.MODERATION_ADMIN}/permissions`, SUPER, {
      permissions: [ADMIN_PERMISSIONS.PAYOUTS_REVIEW],
      approvedBy: 'who_SUPER_ADMIN_2'
    });
    assert.equal(suspended.status, 409, JSON.stringify(suspended.json));
    assert.equal(suspended.json.error, 'PAYOUT_TWO_PERSON_REQUIRED');

    approver.status = 'ACTIVE';
    const active = await srv.call('POST', `/api/admin/users/who_${ADMIN_ROLES.MODERATION_ADMIN}/permissions`, SUPER, {
      permissions: [ADMIN_PERMISSIONS.PAYOUTS_REVIEW],
      approvedBy: 'who_SUPER_ADMIN_2'
    });
    assert.equal(active.status, 200, JSON.stringify(active.json));
  } finally {
    await srv.close();
  }
});
