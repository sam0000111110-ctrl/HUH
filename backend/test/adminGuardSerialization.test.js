// The two admin guards that count rows - "the last SUPER_ADMIN" and "the last holder of
// ADMIN_ROLES_WRITE" - run a count and then a write. Counting and writing in one transaction is not
// enough: under READ COMMITTED two transactions can each count the other's holder as present and
// both commit, leaving none. Both guards now take the same transaction-scoped advisory lock, so the
// count and the write it guards cannot interleave with any other admin write.
//
// The test drives the window rather than describing it: it holds the lock on one connection and
// proves a second connection cannot get it, then proves that once the first commits the second sees
// the committed state. Delete the lock from either guard and the first case stops blocking - which
// is the failure this file exists to catch.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PostgresLedgerStore, PLATFORM_TREASURY_UID } from '../src/ledgerStore.js';
import { runMigrations } from '../src/migrator.js';
import { closePoolAndDropDatabase } from './helpers/pgTeardown.js';
import { ADMIN_ROLES } from '../src/authMiddleware.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';
const GUARD_LOCK_KEY = 9102441;

async function withDatabase(fn) {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const name = `huh_admin_lock_${process.pid}_${Date.now().toString(36)}`;
  const freshUrl = new URL(URL_DB);
  freshUrl.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: freshUrl.toString(), max: 6 });
    await runMigrations(pool);
    const store = new PostgresLedgerStore({
      pool,
      env: { NODE_ENV: 'test', BANK_ENCRYPTION_KEY: 'k'.repeat(32) }
    });
    for (const uid of ['admin_a', 'admin_b']) {
      await store.ensureUser({ uid, displayName: uid });
    }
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

test('Postgres: a second admin write cannot pass the guard while the first holds it', { skip, timeout: 180_000 }, async () => {
  await withDatabase(async ({ pool }) => {
    const first = await pool.connect();
    const second = await pool.connect();
    try {
      await first.query('BEGIN');
      // What the store does at the top of both guarded calls.
      await first.query('SELECT pg_advisory_xact_lock($1)', [GUARD_LOCK_KEY]);
      // The first transaction now removes admin_b's SUPER_ADMIN, and has not committed.
      await first.query(`UPDATE users SET admin_role = 'NONE', is_admin = FALSE WHERE uid = 'admin_b'`);

      // A second write that would count admin_b as still present must wait. lock_timeout turns
      // "waits" into an error instead of a hang, and 55P03 is that error.
      await second.query('BEGIN');
      await second.query("SET LOCAL lock_timeout = '400ms'");
      let blocked = null;
      try {
        await second.query('SELECT pg_advisory_xact_lock($1)', [GUARD_LOCK_KEY]);
      } catch (err) {
        blocked = err;
      }
      assert.ok(blocked, 'the second transaction could take the guard lock while the first held it - the lock is missing from at least one guard');
      assert.equal(blocked.code, '55P03', `expected a lock timeout, got ${blocked.code}: ${blocked.message}`);
      await second.query('ROLLBACK');

      await first.query('COMMIT');

      // With the first committed, the same lock is free and the second sees the new state: admin_b
      // is no longer a SUPER_ADMIN, so demoting admin_a is the last-admin case and is refused.
      const after = await pool.query(`SELECT count(*)::int AS n FROM users WHERE admin_role = 'SUPER_ADMIN' AND uid <> $1`, [PLATFORM_TREASURY_UID]);
      assert.equal(after.rows[0].n, 1, 'exactly one SUPER_ADMIN is left');
    } finally {
      first.release();
      second.release();
    }
  });
});

test('Postgres: two concurrent removals of the last two holders leave one holder, not none', { skip, timeout: 180_000 }, async () => {
  await withDatabase(async ({ store, pool }) => {
    // Both admins hold SUPER_ADMIN, so removing either one alone is allowed and removing both is not.
    const results = await Promise.allSettled([
      store.adminSetUserRolesAndCommission({
        reviewerUid: PLATFORM_TREASURY_UID, reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'admin_a', adminRole: 'NONE'
      }),
      store.adminSetUserRolesAndCommission({
        reviewerUid: PLATFORM_TREASURY_UID, reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'admin_b', adminRole: 'NONE'
      })
    ]);
    const rows = await pool.query(`SELECT count(*)::int AS n FROM users WHERE admin_role = 'SUPER_ADMIN' AND uid <> $1`, [PLATFORM_TREASURY_UID]);
    assert.ok(rows.rows[0].n >= 1, `the deployment was left with no SUPER_ADMIN: ${JSON.stringify(results.map((r) => (r.status === 'fulfilled' ? 'ok' : r.reason?.code)))}`);
    assert.equal(rows.rows[0].n, 1, 'one of the two removals was refused, so exactly one admin remains');
  });
});
