// The Postgres half of per-admin permissions, run against a real database.
//
// The memory store is pinned end to end in adminPermissionsGrants.test.js. Its Postgres twin is a
// faithful mirror that nothing executed until this file: the store body, the backfill body, and the
// clause that clears a stored list when the role changes - the one line that silently wipes an
// admin's grants if it is wrong. postgres-money sets AUDIT_PG_URL and fails the build when a
// database-backed test skips, so these cases run there rather than being silently excused.
//
// What this file deliberately does NOT claim: it does not test concurrency. The last-holder guard
// counts and then writes inside one transaction, serialised against every other admin write by the
// same advisory lock the role guard takes; adminGuardSerialization.test.js is where that window is
// driven, and this file asserts nothing either way about it.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PostgresLedgerStore } from '../src/ledgerStore.js';
import { runMigrations } from '../src/migrator.js';
import { closePoolAndDropDatabase } from './helpers/pgTeardown.js';
import { ADMIN_PERMISSIONS, ADMIN_ROLES } from '../src/authMiddleware.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

async function withDatabase(fn) {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const name = `huh_admin_perms_${process.pid}_${Date.now().toString(36)}`;
  const freshUrl = new URL(URL_DB);
  freshUrl.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: freshUrl.toString(), max: 4 });
    await runMigrations(pool);
    const store = new PostgresLedgerStore({
      pool,
      env: { NODE_ENV: 'test', BANK_ENCRYPTION_KEY: 'k'.repeat(32) }
    });
    await store.ensureUser({ uid: 'boss', displayName: 'boss' });
    await store.ensureUser({ uid: 'subject', displayName: 'subject' });
    await store.adminSetUserRolesAndCommission({
      reviewerUid: 'boss', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'boss', isAdmin: true, adminRole: 'SUPER_ADMIN'
    });
    await store.adminSetUserRolesAndCommission({
      reviewerUid: 'boss', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'subject', isAdmin: true, adminRole: ADMIN_ROLES.FINANCE_ADMIN
    });
    await fn({ store, pool });
  } finally {
    await closePoolAndDropDatabase({ admin, pool, name }).catch((err) => { throw err; });
    await admin.end().catch(() => {});
  }
}

test('Postgres: a grant is stored, survives a same-role write, and is cleared by a role change', { skip, timeout: 180_000 }, async () => {
  await withDatabase(async ({ store, pool }) => {
    // PAYOUTS_IBAN_REVEAL used to be the permission this case granted; migration 054 removed it with
    // the stored account it opened, and a grant naming it is now refused (retireBankDetails.test.js
    // pins that). This case is about the row value and the clause that clears it, so it grants a
    // permission that still exists.
    const granted = await store.adminSetUserPermissions({
      reviewerUid: 'boss',
      targetUid: 'subject',
      permissions: [ADMIN_PERMISSIONS.PAYOUTS_REVIEW]
    });
    assert.deepEqual(granted.next, [ADMIN_PERMISSIONS.PAYOUTS_REVIEW]);
    const stored = await pool.query(`SELECT admin_permissions FROM users WHERE uid = 'subject'`);
    assert.deepEqual(stored.rows[0].admin_permissions, [ADMIN_PERMISSIONS.PAYOUTS_REVIEW], 'the list is a row value, not a memory field');

    // Same role: nothing about the preset changed, so the hand grant stays.
    await store.adminSetUserRolesAndCommission({
      reviewerUid: 'boss', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'subject', adminRole: ADMIN_ROLES.FINANCE_ADMIN
    });
    const kept = await pool.query(`SELECT admin_permissions FROM users WHERE uid = 'subject'`);
    assert.deepEqual(kept.rows[0].admin_permissions, [ADMIN_PERMISSIONS.PAYOUTS_REVIEW], 'a same-role write leaves the list alone');

    // Different role: "the preset applies" means the hand grants go.
    await store.adminSetUserRolesAndCommission({
      reviewerUid: 'boss', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'subject', adminRole: ADMIN_ROLES.MODERATION_ADMIN
    });
    const cleared = await pool.query(`SELECT admin_permissions, admin_role FROM users WHERE uid = 'subject'`);
    assert.equal(cleared.rows[0].admin_role, ADMIN_ROLES.MODERATION_ADMIN);
    assert.equal(cleared.rows[0].admin_permissions, null, 'a role change clears the stored list');
  });
});

test('Postgres: a write that leaves the role alone (null $9) does not clear the list', { skip, timeout: 180_000 }, async () => {
  await withDatabase(async ({ store, pool }) => {
    await store.adminSetUserPermissions({
      reviewerUid: 'boss',
      targetUid: 'subject',
      permissions: [ADMIN_PERMISSIONS.PAYOUTS_REVIEW]
    });
    // A host flag on the same account carries no role: $9 is null and the CASE must leave the list.
    await store.adminSetUserRolesAndCommission({
      reviewerUid: 'boss', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'subject', isHost: true
    });
    const row = await pool.query(`SELECT admin_permissions, admin_role FROM users WHERE uid = 'subject'`);
    assert.equal(row.rows[0].admin_role, ADMIN_ROLES.FINANCE_ADMIN, 'the role did not move');
    assert.deepEqual(row.rows[0].admin_permissions, [ADMIN_PERMISSIONS.PAYOUTS_REVIEW], 'a null role leaves the list alone');
  });
});

test('Postgres: the backfill writes every admin a preset list and is idempotent', { skip, timeout: 180_000 }, async () => {
  await withDatabase(async ({ store, pool }) => {
    // A second admin with no stored list, so the backfill has two rows to resolve.
    await store.ensureUser({ uid: 'second', displayName: 'second' });
    await store.adminSetUserRolesAndCommission({
      reviewerUid: 'boss', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'second', isAdmin: true, adminRole: ADMIN_ROLES.MODERATION_ADMIN
    });
    const first = await store.backfillAdminPermissions();
    assert.ok(first.updated >= 2, `expected at least two admins written, got ${JSON.stringify(first)}`);
    assert.deepEqual(first.unresolved, [], 'every admin role has a preset, so nothing is left unresolved');
    const rows = await pool.query(`SELECT uid, admin_permissions FROM users WHERE uid IN ('boss','second') ORDER BY uid`);
    for (const row of rows.rows) {
      assert.ok(Array.isArray(row.admin_permissions), `${row.uid} has a list after the backfill`);
    }
    const second = await store.backfillAdminPermissions();
    assert.equal(second.updated, 0, 'a second run writes nothing: the list is already there');
  });
});
