// The two admin guards that count rows, "the last SUPER_ADMIN" in adminSetUserRolesAndCommission and
// "the last holder of ADMIN_ROLES_WRITE" in adminSetUserPermissions, count and then write. Counting
// inside a transaction is not enough: under READ COMMITTED two transactions can each count the other's
// holder as present, both pass the guard, and both commit with nobody left holding the role or the
// permission. Both guards take pg_advisory_xact_lock(9102441), the same key in both, so the count and
// the write it guards cannot interleave with another admin write.
//
// This file drives that window instead of describing it. Each case sends both removals through the
// store and holds every transaction that reaches the guard's own count until both have counted, which
// is exactly the interleaving the lock exists to prevent. Delete either lock call and the matching case
// stops holding them apart: both removals proceed and the assertion that exactly one holder is left
// fails with zero.
//
// The barrier is on the store's own connections, deliberately. A second connection taking the lock by
// hand proves Postgres locks, not that the store takes the lock: that version stays green with both
// lock calls deleted, which is how the previous revision of this file failed.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PostgresLedgerStore, PLATFORM_TREASURY_UID } from '../src/ledgerStore.js';
import { runMigrations } from '../src/migrator.js';
import { closePoolAndDropDatabase } from './helpers/pgTeardown.js';
import { ADMIN_PERMISSIONS, ADMIN_ROLES } from '../src/authMiddleware.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

// How long the first transaction is held at the count waiting for the second to reach it. When the
// lock is in place the second one never arrives, so this is the cost of a green run: half a second per
// case. When the lock is gone both arrive within a few milliseconds and the wait ends immediately.
const BARRIER_WAIT_MS = 500;

const PERMISSION = ADMIN_PERMISSIONS.ADMIN_ROLES_WRITE;

async function withDatabase(prefix, fn) {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const name = `${prefix}_${process.pid}_${Date.now().toString(36)}`;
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
    await fn({ store, pool, admin });
  } finally {
    await closePoolAndDropDatabase({ admin, pool, name }).catch((err) => { throw err; });
    await admin.end().catch(() => {});
  }
}

// Holds every transaction that runs the guard's count until two of them have counted, or until the
// wait runs out because the lock kept the second one out. `restore()` must be called before the pool is
// used for anything else: the wrapper returns the client without a callback, so `pool.query` would
// never complete through it.
function holdAtCount(pool, matches) {
  let arrivals = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const realConnect = pool.connect.bind(pool);
  const open = () => { clearTimeout(timer); release(); };
  const timer = setTimeout(open, BARRIER_WAIT_MS);
  pool.connect = async () => {
    const client = await realConnect();
    const query = client.query.bind(client);
    client.query = async (text, params, callback) => {
      if (typeof params === 'function') { callback = params; params = undefined; }
      // pool.query passes a callback and waits for it rather than for a returned promise, so that form
      // is handed straight through: only the store's promise-form statements are held.
      if (typeof callback === 'function') return query(text, params, callback);
      const result = await query(text, params);
      const sql = typeof text === 'string' ? text : (text && text.text) || '';
      if (matches(sql)) {
        arrivals += 1;
        if (arrivals >= 2) open();
        await gate;
      }
      return result;
    };
    return client;
  };
  return {
    arrivals: () => arrivals,
    restore: () => { pool.connect = realConnect; clearTimeout(timer); }
  };
}

const countSuperAdmins = async (pool) => Number((await pool.query(
  `SELECT count(*)::int AS n FROM users WHERE admin_role = 'SUPER_ADMIN' AND uid <> $1`,
  [PLATFORM_TREASURY_UID]
)).rows[0].n);

// The guard's own rule, so the count the test reads is the count the guard refuses on.
const countPermissionHolders = async (pool) => Number((await pool.query(
  `SELECT count(*)::int AS n FROM users
    WHERE uid <> $1 AND COALESCE(admin_role, 'NONE') <> 'NONE'
      AND (COALESCE(admin_role, 'NONE') = 'SUPER_ADMIN' OR $2 = ANY(COALESCE(admin_permissions, '{}')))`,
  [PLATFORM_TREASURY_UID, PERMISSION]
)).rows[0].n);

const codes = (results) => results
  .filter((result) => result.status === 'rejected')
  .map((result) => result.reason && result.reason.code);

test('Postgres: two removals of the last two SUPER_ADMINs leave one, and the loser is refused', { skip, timeout: 180_000 }, async () => {
  await withDatabase('huh_admin_lock', async ({ store, pool }) => {
    for (const uid of ['admin_a', 'admin_b']) {
      await store.adminSetUserRolesAndCommission({
        reviewerUid: PLATFORM_TREASURY_UID, reviewerAdminRole: ADMIN_ROLES.SUPER_ADMIN, targetUid: uid, isAdmin: true, adminRole: ADMIN_ROLES.SUPER_ADMIN
      });
    }
    assert.equal(await countSuperAdmins(pool), 2, 'both accounts start as SUPER_ADMIN');

    const demote = (uid) => store.adminSetUserRolesAndCommission({
      reviewerUid: PLATFORM_TREASURY_UID, reviewerAdminRole: ADMIN_ROLES.SUPER_ADMIN, targetUid: uid, adminRole: ADMIN_ROLES.NONE
    });
    const barrier = holdAtCount(pool, (sql) => sql.includes("admin_role = 'SUPER_ADMIN' AND uid <> $1"));
    let results;
    try {
      results = await Promise.allSettled([demote('admin_a'), demote('admin_b')]);
    } finally {
      barrier.restore();
    }

    const left = await countSuperAdmins(pool);
    assert.equal(left, 1, `the deployment was left with ${left} SUPER_ADMINs: the second removal read a count that the first was about to change`);
    assert.deepEqual(codes(results), ['LAST_ADMIN_REFUSED'], 'the removal that lost has to be the one the guard refuses');
  });
});

test('Postgres: two removals of the last two ADMIN_ROLES_WRITE holders leave one, and the loser is refused', { skip, timeout: 180_000 }, async () => {
  await withDatabase('huh_perm_lock', async ({ store, pool }) => {
    for (const uid of ['admin_a', 'admin_b']) {
      await store.adminSetUserRolesAndCommission({
        reviewerUid: PLATFORM_TREASURY_UID, reviewerAdminRole: ADMIN_ROLES.SUPER_ADMIN, targetUid: uid, isAdmin: true, adminRole: ADMIN_ROLES.FINANCE_ADMIN
      });
      await store.adminSetUserPermissions({ reviewerUid: PLATFORM_TREASURY_UID, targetUid: uid, permissions: [PERMISSION] });
    }
    assert.equal(await countPermissionHolders(pool), 2, 'both accounts start holding ADMIN_ROLES_WRITE');

    const revoke = (uid) => store.adminSetUserPermissions({
      reviewerUid: PLATFORM_TREASURY_UID, targetUid: uid, permissions: []
    });
    const barrier = holdAtCount(pool, (sql) => sql.includes('ANY(COALESCE(admin_permissions'));
    let results;
    try {
      results = await Promise.allSettled([revoke('admin_a'), revoke('admin_b')]);
    } finally {
      barrier.restore();
    }

    const left = await countPermissionHolders(pool);
    assert.equal(left, 1, `the permission was left with ${left} holders: the second revocation read a count that the first was about to change`);
    assert.deepEqual(codes(results), ['LAST_PERMISSION_HOLDER_REFUSED'], 'the revocation that lost has to be the one the guard refuses');
  });
});
