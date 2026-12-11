// An account that loses SUPER_ADMIN cannot get it back through the app: adoptConfiguredAdminRole
// only adopts a row that is still NONE, and the runbook's other route is a direct UPDATE that writes
// no audit row. So the two ways to leave the deployment with no admin that can sign in are refused
// before the write, in both stores.
//
// The two refusals cover different situations and only one of them is reachable by two admins
// demoting each other: a reviewer has to be SUPER_ADMIN to change an admin role, so if the target is
// not the reviewer there is by construction a second admin. The last-admin rule is the belt for the
// case the self rule cannot see: a reviewer whose claimed role is SUPER_ADMIN while the only real
// admin row is the target - the platform treasury driving the call, or a stale claim.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { MemoryLedgerStore, PostgresLedgerStore, PLATFORM_TREASURY_UID } from '../src/ledgerStore.js';
import { runMigrations } from '../src/migrator.js';
import { closePoolAndDropDatabase } from './helpers/pgTeardown.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

async function memoryStore() {
  const store = new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32) } });
  await store.ensureUser({ uid: 'admin_a', displayName: 'admin_a' });
  await store.ensureUser({ uid: 'admin_b', displayName: 'admin_b' });
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'admin_a', isAdmin: true, adminRole: 'SUPER_ADMIN'
  });
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'admin_b', isAdmin: true, adminRole: 'SUPER_ADMIN'
  });
  return store;
}

test('the memory store refuses an admin demoting themselves', async () => {
  const store = await memoryStore();
  const auditsBefore = store.auditLogs.length;
  await assert.rejects(
    () => store.adminSetUserRolesAndCommission({
      reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'admin_a', adminRole: 'NONE'
    }),
    (e) => e.code === 'ADMIN_SELF_DEMOTION_REFUSED' && e.statusCode === 409,
    'a self-demotion is refused even though a second admin exists'
  );
  assert.equal(store.users.get('admin_a').adminRole, 'SUPER_ADMIN', 'the role is where it was');
  assert.equal(store.auditLogs.length, auditsBefore, 'and nothing was written to the audit log');
});

test('the memory store refuses the last admin being demoted', async () => {
  const store = await memoryStore();
  // Demote admin_b first, leaving admin_a as the only admin, then have the treasury - a system row
  // whose claimed role is SUPER_ADMIN and which cannot sign in - try to demote admin_a.
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'admin_b', adminRole: 'NONE'
  });
  assert.equal(store.users.get('admin_a').adminRole, 'SUPER_ADMIN');
  const auditsBefore = store.auditLogs.length;
  await assert.rejects(
    () => store.adminSetUserRolesAndCommission({
      reviewerUid: PLATFORM_TREASURY_UID, reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'admin_a', adminRole: 'NONE'
    }),
    (e) => e.code === 'LAST_ADMIN_REFUSED' && e.statusCode === 409,
    'the only admin left cannot be demoted'
  );
  assert.equal(store.users.get('admin_a').adminRole, 'SUPER_ADMIN', 'the role is where it was');
  assert.equal(store.auditLogs.length, auditsBefore, 'and nothing was written to the audit log');
});

test('the memory store still demotes one of two admins, and still changes a non-admin role', async () => {
  const store = await memoryStore();
  const demoted = await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'admin_b', adminRole: 'NONE'
  });
  assert.equal(demoted.adminRole, 'NONE', 'one of two admins is demoted');
  assert.equal(store.users.get('admin_a').adminRole, 'SUPER_ADMIN', 'and the reviewer keeps their own role');
  // A host flag on the account that is now the only admin is not a demotion and must pass.
  const hosted = await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'admin_a', isHost: true, hostCommissionPercent: 60
  });
  assert.equal(hosted.isHost, true, 'a non-admin role change on the last admin is untouched by the guard');
});

// ---- Postgres ----

async function withDatabase(fn) {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const name = `huh_last_admin_${process.pid}_${Date.now().toString(36)}`;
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
    await store.ensureUser({ uid: 'admin_a', displayName: 'admin_a' });
    await store.ensureUser({ uid: 'admin_b', displayName: 'admin_b' });
    await store.adminSetUserRolesAndCommission({
      reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'admin_a', isAdmin: true, adminRole: 'SUPER_ADMIN'
    });
    await store.adminSetUserRolesAndCommission({
      reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'admin_b', isAdmin: true, adminRole: 'SUPER_ADMIN'
    });
    await fn({ store, pool });
  } finally {
    await closePoolAndDropDatabase({ admin, pool, name }).catch((err) => { throw err; });
    await admin.end().catch(() => {});
  }
}

test('Postgres: an admin cannot demote themselves, and the last admin cannot be demoted', { skip, timeout: 180_000 }, async () => {
  await withDatabase(async ({ store, pool }) => {
    await assert.rejects(
      () => store.adminSetUserRolesAndCommission({
        reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'admin_a', adminRole: 'NONE'
      }),
      (e) => e.code === 'ADMIN_SELF_DEMOTION_REFUSED' && e.statusCode === 409,
      'a self-demotion is refused'
    );
    const stillAdmin = await pool.query(`SELECT admin_role FROM users WHERE uid = 'admin_a'`);
    assert.equal(stillAdmin.rows[0].admin_role, 'SUPER_ADMIN', 'the row is unchanged in the database');

    const demoted = await store.adminSetUserRolesAndCommission({
      reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'admin_b', adminRole: 'NONE'
    });
    assert.equal(demoted.adminRole, 'NONE', 'one of two admins is demoted');

    await assert.rejects(
      () => store.adminSetUserRolesAndCommission({
        reviewerUid: PLATFORM_TREASURY_UID, reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'admin_a', adminRole: 'NONE'
      }),
      (e) => e.code === 'LAST_ADMIN_REFUSED' && e.statusCode === 409,
      'the only admin left cannot be demoted'
    );
    const lastAdmin = await pool.query(`SELECT admin_role FROM users WHERE uid = 'admin_a'`);
    assert.equal(lastAdmin.rows[0].admin_role, 'SUPER_ADMIN', 'and the row is unchanged after the refusal');
  });
});
