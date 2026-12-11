// The admin-role rule was written twice: `ledgerStore.resolveAdminRoleSync` and
// `authMiddleware.normalizeAdminRole`, each with its own list of the same five roles, and nothing
// pinned them to each other. #937 made the ledger copy load-bearing in the match path by importing
// it in server.js, so a role added to one list and not the other would have diverged silently on a
// money path while the ledger copy's comment claimed it was the same resolution.
//
// The resolver is now one implementation: the ledger name delegates to authMiddleware.normalizeAdminRole
// (ledgerStore.js, resolveAdminRoleSync). The store does keep a list of its own, VALID_ADMIN_ROLES,
// because the admin role WRITE path uses it to refuse an unknown role - a different question from
// resolving one. That leaves two directions to pin, and this file pins both:
//
//   a role added to authMiddleware.ADMIN_ROLES but not to VALID_ADMIN_ROLES resolves on the read path
//   and is refused on the write path (test 2 and test 3);
//   a role added to VALID_ADMIN_ROLES but not to ADMIN_ROLES would be writable and resolve to NONE
//   (test 2 asserts the two sets are equal as sets, which is the only form of that claim a test can
//   check: tests 1 and 3 both read the auth list, so a store-only role is invisible to them).
//
// The expected value of every input is written out rather than derived, so a change to either side
// has to come through a commit that edits this file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, resolveAdminRoleSync, VALID_ADMIN_ROLES } from '../src/ledgerStore.js';
import { normalizeAdminRole, ADMIN_ROLES } from '../src/authMiddleware.js';

// Every state a stored role string can arrive in. The expected value is what both functions must
// answer: a recognised role in any casing or padding resolves to itself, and everything else is NONE.
const CASES = [
  { input: 'NONE', expected: 'NONE', why: 'the explicit no-role value' },
  { input: 'SUPER_ADMIN', expected: 'SUPER_ADMIN', why: 'a recognised role' },
  { input: 'FINANCE_ADMIN', expected: 'FINANCE_ADMIN', why: 'a recognised role' },
  { input: 'MODERATION_ADMIN', expected: 'MODERATION_ADMIN', why: 'a recognised role' },
  { input: 'AGENCY_MANAGER', expected: 'AGENCY_MANAGER', why: 'a recognised role' },
  { input: 'super_admin', expected: 'SUPER_ADMIN', why: 'lower case resolves to the same role' },
  { input: 'agency_manager', expected: 'AGENCY_MANAGER', why: 'lower case resolves to the same role' },
  { input: '  SUPER_ADMIN  ', expected: 'SUPER_ADMIN', why: 'padding is trimmed' },
  { input: '\tfinance_admin\n', expected: 'FINANCE_ADMIN', why: 'other whitespace is trimmed too' },
  { input: 'SUPERUSER', expected: 'NONE', why: 'an unrecognised role grants nothing' },
  { input: 'SUPER-ADMIN', expected: 'NONE', why: 'a near miss is not a role' },
  { input: 'super admin', expected: 'NONE', why: 'a space is not an underscore' },
  { input: 'Admin', expected: 'NONE', why: 'the short form was never a role' },
  { input: '', expected: 'NONE', why: 'blank grants nothing' },
  { input: '   ', expected: 'NONE', why: 'blank grants nothing' },
  { input: null, expected: 'NONE', why: 'absent grants nothing' },
  { input: undefined, expected: 'NONE', why: 'absent grants nothing' },
  { input: 0, expected: 'NONE', why: 'a falsy non-string grants nothing' },
  { input: true, expected: 'NONE', why: 'a boolean is not a role' },
  { input: {}, expected: 'NONE', why: 'an object is not a role' }
];

test('both names for the rule answer every input the same way, with the answer written out', () => {
  for (const row of CASES) {
    const viaStore = resolveAdminRoleSync(row.input);
    const viaAuth = normalizeAdminRole(row.input);
    assert.equal(viaStore, row.expected, `ledgerStore.resolveAdminRoleSync(${JSON.stringify(row.input)}): ${row.why}`);
    assert.equal(viaAuth, row.expected, `authMiddleware.normalizeAdminRole(${JSON.stringify(row.input)}): ${row.why}`);
    assert.equal(viaStore, viaAuth, `the two names disagree on ${JSON.stringify(row.input)}`);
  }
});

test("every role the auth middleware names is accepted by the store's resolver", () => {
  // The drift this file exists to catch: a role added to authMiddleware.ADMIN_ROLES and not to a
  // second list in ledgerStore. There is no second list now, and this asserts that a role added
  // there is accepted by the store's resolver on the same commit.
  const roles = Object.values(ADMIN_ROLES);
  assert.deepEqual(
    roles.slice().sort(),
    ['AGENCY_MANAGER', 'FINANCE_ADMIN', 'MODERATION_ADMIN', 'NONE', 'SUPER_ADMIN'],
    'a role was added or removed in authMiddleware: check that ledgerStore needs no second edit, then update this list'
  );
  // The two lists must be the same set, in both directions. A role the write path accepts and the
  // resolver cannot name would be stored as an admin role that grants nothing; a role the resolver
  // accepts and the write path refuses could never be granted. Neither is a state to discover later.
  assert.deepEqual(
    [...VALID_ADMIN_ROLES].sort(),
    [...roles].sort(),
    'the store write list and the auth resolver list have diverged: a role in one and not the other is a bug in either direction'
  );
  for (const role of roles) {
    assert.equal(resolveAdminRoleSync(role), role, `${role} is not accepted by the store resolver`);
    assert.equal(resolveAdminRoleSync(role.toLowerCase()), role, `${role} in lower case is not accepted`);
  }
});

test('the admin role write path accepts every role the auth middleware names', async () => {
  // The other direction from test 2: the write path validates against the store's own list, so a
  // role added to authMiddleware alone would resolve on the read path and be refused here with
  // INVALID_ADMIN_ROLE. Driving the real method is what makes that refusal visible.
  const store = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000 });
  store._ensureUserSync({ uid: 'u_reviewer' }).user;
  // A role change names an account that exists, so the target is created here the way the console
  // would have it: read first, then written.
  for (const role of Object.values(ADMIN_ROLES)) store._ensureUserSync({ uid: `u_target_${role.toLowerCase()}` });
  for (const role of Object.values(ADMIN_ROLES)) {
    await assert.doesNotReject(
      () =>
        store.adminSetUserRolesAndCommission({
          reviewerUid: 'u_reviewer',
          reviewerAdminRole: 'SUPER_ADMIN',
          targetUid: `u_target_${role.toLowerCase()}`,
          adminRole: role
        }),
      `${role} is accepted by the resolver but refused by the write path`
    );
  }
  // And the write path still refuses a role nobody named, which is what the list is for.
  await assert.rejects(
    () =>
      store.adminSetUserRolesAndCommission({
        reviewerUid: 'u_reviewer',
        reviewerAdminRole: 'SUPER_ADMIN',
        targetUid: 'u_target_unknown',
        adminRole: 'PLATFORM_OWNER'
      }),
    (err) => err && err.code === 'INVALID_ADMIN_ROLE'
  );
});
