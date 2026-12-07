// H43: an unrecognised admin role must grant nothing, in every place that resolves one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAdminRole, resolveEffectiveAdminRole, hasAdminPermission, ADMIN_PERMISSIONS } from '../src/authMiddleware.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

test('an unrecognised role string resolves to NONE even when isAdmin is set', () => {
  assert.equal(normalizeAdminRole('SUPER_ADM'), 'NONE', 'a typo does not become SUPER_ADMIN');
  assert.equal(normalizeAdminRole('PLATFORM_OWNER'), 'NONE', 'a role from a newer server grants nothing here');
  assert.equal(resolveEffectiveAdminRole({ adminRole: 'PLATFORM_OWNER', isAdmin: true }), 'NONE');
  assert.equal(hasAdminPermission({ adminRole: 'PLATFORM_OWNER', isAdmin: true }, ADMIN_PERMISSIONS.WRITE_ECONOMY_CONFIG), false);
});

test('a blank role grants nothing, and a bare isAdmin boolean is not a role', () => {
  assert.equal(normalizeAdminRole(''), 'NONE');
  assert.equal(normalizeAdminRole(undefined), 'NONE');
  assert.equal(resolveEffectiveAdminRole({ adminRole: '', isAdmin: true }), 'NONE', 'the boolean cannot grant a role');
  assert.equal(hasAdminPermission({ adminRole: '', isAdmin: true }, ADMIN_PERMISSIONS.WRITE_ECONOMY_CONFIG), false);
});

test('a recognised role resolves to itself', () => {
  assert.equal(resolveEffectiveAdminRole({ adminRole: 'finance_admin', isAdmin: false }), 'FINANCE_ADMIN');
  assert.equal(resolveEffectiveAdminRole({ adminRole: 'NONE', isAdmin: true }), 'NONE', 'an explicit NONE is a decision, not a blank');
});

test('the ledger store refuses to write an unknown role, and refuses admin on a bare boolean', async () => {
  const store = new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32) } });
  await store.ensureUser({ uid: 'role_probe', displayName: 'probe' });
  await assert.rejects(
    () => store.adminSetUserRolesAndCommission({
      reviewerUid: 'role_probe', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'role_probe',
      isAdmin: true, adminRole: 'PLATFORM_OWNER'
    }),
    (e) => e.code === 'INVALID_ADMIN_ROLE',
    'an unknown role is refused, never stored as SUPER_ADMIN'
  );
  await assert.rejects(
    () => store.adminSetUserRolesAndCommission({
      reviewerUid: 'role_probe', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'role_probe', isAdmin: true
    }),
    (e) => e.code === 'INVALID_ADMIN_ROLE',
    'granting admin on a bare boolean is refused: an admin needs an explicit role'
  );
  const explicit = await store.adminSetUserRolesAndCommission({
    reviewerUid: 'role_probe', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'role_probe', adminRole: 'FINANCE_ADMIN'
  });
  const stored = (explicit && explicit.user) || explicit || {};
  const after = await store.getUserGateState('role_probe');
  assert.equal((stored.adminRole || after.user.adminRole), 'FINANCE_ADMIN', 'an explicit recognised role still works');
});

// The store that ships. Without this the file passes while Postgres keeps the hole: the same
// mistake the CI job had, where the memory store was under test and Postgres was the one deployed.
test('the Postgres store refuses the same two grants the memory store refuses', {
  skip: (process.env.AUDIT_PG_URL || process.env.DATABASE_URL) ? false : 'no Postgres configured (set AUDIT_PG_URL)'
}, async () => {
  const { createLedgerStore } = await import('../src/ledgerStore.js');
  const url = process.env.AUDIT_PG_URL || process.env.DATABASE_URL;
  const store = await createLedgerStore({ ...process.env, DATABASE_URL: url, NODE_ENV: 'test' });
  const probe = `pg_role_${process.pid}_${Date.now().toString(36)}`;
  await store.ensureUser({ uid: probe, displayName: probe });

  await assert.rejects(
    () => store.adminSetUserRolesAndCommission({
      reviewerUid: probe, reviewerAdminRole: 'SUPER_ADMIN', targetUid: probe,
      isAdmin: true, adminRole: 'PLATFORM_OWNER'
    }),
    (e) => e.code === 'INVALID_ADMIN_ROLE',
    'an unknown role is refused, never written as SUPER_ADMIN'
  );
  await assert.rejects(
    () => store.adminSetUserRolesAndCommission({
      reviewerUid: probe, reviewerAdminRole: 'SUPER_ADMIN', targetUid: probe, isAdmin: true
    }),
    (e) => e.code === 'INVALID_ADMIN_ROLE',
    'a bare boolean cannot grant admin in the shipping store either'
  );
  const explicit = await store.adminSetUserRolesAndCommission({
    reviewerUid: probe, reviewerAdminRole: 'SUPER_ADMIN', targetUid: probe, adminRole: 'FINANCE_ADMIN'
  });
  assert.equal((explicit.user || explicit).adminRole, 'FINANCE_ADMIN', 'an explicit recognised role still works');
  const row = await store.getUserGateState(probe);
  assert.equal(row.user.isAdmin, true, 'and the boolean follows the role');
});
