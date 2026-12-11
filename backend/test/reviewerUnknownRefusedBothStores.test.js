// An unknown reviewer uid is not a scope problem, and the two stores used to answer it as two
// different things: the memory store refused USER_NOT_FOUND, while the Postgres twin ensured the
// row first, so the same call answered FORBIDDEN_AGENCY_SCOPE - telling an operator their target is
// outside their agency when the real fact is that the reviewer has no account at all. The row it
// wrote was rolled back, which is exactly why this needed a test: the refusal's clean record
// depended on something unrelated to the refusal.
//
// The reviewer is the authenticated caller. Nothing in a role change should create it.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, PostgresLedgerStore, createLedgerStore } from '../src/ledgerStore.js';

const URL = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL ? false : 'no Postgres configured (set AUDIT_PG_URL)';

const env = { ...process.env, DATABASE_URL: URL, BANK_ENCRYPTION_KEY: 'reviewer-not-found-key' };
const AGENCY = 'ag_reviewer_parity';
let seq = 0;
const uid = (p) => `${p}_${process.pid}_${Date.now().toString(36)}_${++seq}`;

const userRow = (extra = {}) => ({
  uid: 'u_1',
  display_name: 'u_1',
  email: '',
  photo_url: null,
  bio: '',
  country: '',
  country_code: '',
  gender: '',
  dob: null,
  age_years: 0,
  age_verified: false,
  age_verification_status: 'UNVERIFIED',
  is_admin: false,
  is_agent: false,
  is_host: false,
  host_status: 'NONE',
  agent_commission_percent: 20,
  host_commission_percent: 50,
  primary_cut_percent: 0,
  agency_id: AGENCY,
  agency_name: 'agency',
  referral_code: 'ref',
  profile_visibility: 'PUBLIC',
  direct_message_permission: 'EVERYONE',
  accepted_terms_at: null,
  accepted_privacy_at: null,
  deleted_at: null,
  created_at: new Date(1_750_000_000_000),
  updated_at: new Date(1_750_000_000_000),
  ...extra
});

const walletRow = () => ({
  uid: 'u_1',
  points_balance: 0,
  free_coins_remaining: 0,
  host_earnings_coins: 0,
  sub_agents_earnings_coins: 0,
  reserved_payout_coins: 0,
  platform_revenue_coins: 0,
  total_accumulated_points: 0,
  total_points_spent: 0,
  last_daily_claim_ms: 0
});

// A pool that answers only what this method reads before the reviewer lookup, and records every
// statement so the test can say what was written, not only what was returned.
function fakePool({ reviewerExists }) {
  const statements = [];
  const client = {
    release() {},
    async query(q, params = []) {
      const sql = String(q).trim();
      statements.push({ sql, params });
      if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(sql)) return { rowCount: 0, rows: [] };
      if (sql.startsWith('INSERT INTO users')) return { rowCount: 1, rows: [] };
      if (sql.startsWith('INSERT INTO wallet_accounts')) return { rowCount: 1, rows: [] };
      if (sql.startsWith('SELECT * FROM wallet_accounts')) return { rowCount: 1, rows: [walletRow()] };
      if (sql.startsWith('SELECT * FROM users WHERE uid = $1 FOR UPDATE')) return { rowCount: 1, rows: [userRow()] };
      if (sql.startsWith('SELECT * FROM users WHERE uid = $1')) {
        return reviewerExists
          ? { rowCount: 1, rows: [userRow({ uid: params[0], agency_id: AGENCY })] }
          : { rowCount: 0, rows: [] };
      }
      if (sql.startsWith('SELECT * FROM economy_config')) return { rowCount: 0, rows: [] };
      if (sql.startsWith('UPDATE users SET')) return { rowCount: 1, rows: [userRow({ host_commission_percent: 40 })] };
      if (sql.startsWith('INSERT INTO audit_logs')) return { rowCount: 1, rows: [] };
      if (/pg_advisory_xact_lock/.test(sql)) return { rowCount: 1, rows: [{}] }; // the admin guards' lock: a single-connection fake has nothing to serialize against
      throw new Error(`unhandled SQL: ${sql}`);
    }
  };
  return {
    pool: { query: (q, p) => client.query(q, p), connect: async () => client },
    statements
  };
}

function postgresStore(options) {
  const { pool, statements } = fakePool(options);
  const store = new PostgresLedgerStore({ pool, env });
  return { store, statements };
}

const call = (reviewerUid, targetUid) => ({
  reviewerUid,
  reviewerAdminRole: 'AGENCY_MANAGER',
  targetUid,
  hostCommissionPercent: 40
});

test('memory: an unknown reviewer is USER_NOT_FOUND, and no reviewer row is left behind', async () => {
  const store = new MemoryLedgerStore({ env });
  await store.ensureUser({ uid: 'target_1', displayName: 'Target' });

  await assert.rejects(
    () => store.adminSetUserRolesAndCommission(call('ghost_reviewer', 'target_1')),
    (e) => e.code === 'USER_NOT_FOUND' && e.statusCode === 404,
    'an unknown reviewer is a missing account, not a scope problem'
  );
  assert.equal(store.users.has('ghost_reviewer'), false, 'a refused call must not create the reviewer');
  assert.equal(store.users.get('target_1').hostCommissionPercent, 50, 'and must not touch the target');
});

test('memory: a reviewer in the same agency still gets through', async () => {
  const store = new MemoryLedgerStore({ env });
  await store.ensureUser({ uid: 'reviewer_1', displayName: 'Reviewer' });
  await store.ensureUser({ uid: 'target_1', displayName: 'Target' });
  // The agency is the only thing this branch compares, and it is set here rather than driven
  // through the agency flows, which is the part of the method this test is not about.
  store.users.get('reviewer_1').agencyId = AGENCY;
  store.users.get('target_1').agencyId = AGENCY;

  await store.adminSetUserRolesAndCommission(call('reviewer_1', 'target_1'));
  assert.equal(store.users.get('target_1').hostCommissionPercent, 40, 'the control the refusal must not break');
});

test('postgres: the same unknown reviewer is USER_NOT_FOUND, not FORBIDDEN_AGENCY_SCOPE', async () => {
  const { store, statements } = postgresStore({ reviewerExists: false });

  await assert.rejects(
    () => store.adminSetUserRolesAndCommission(call('ghost_reviewer', 'u_1')),
    (e) => e.code === 'USER_NOT_FOUND' && e.statusCode === 404,
    'the two stores answer the same call the same way'
  );

  const reviewerInserts = statements.filter(
    (s) => s.sql.startsWith('INSERT INTO users') && s.params[0] === 'ghost_reviewer'
  );
  assert.deepEqual(reviewerInserts, [], 'the refused call must not write a users row for the reviewer');
  const reviewerSelects = statements.filter(
    (s) => s.sql === 'SELECT * FROM users WHERE uid = $1' && s.params[0] === 'ghost_reviewer'
  );
  assert.equal(reviewerSelects.length, 1, 'the reviewer is read once, and only read');
});

test('postgres: a reviewer in the same agency still gets through', async () => {
  const { store, statements } = postgresStore({ reviewerExists: true });

  const updated = await store.adminSetUserRolesAndCommission(call('reviewer_1', 'u_1'));
  assert.equal(updated.uid, 'u_1', 'the control: the lookup refuses an unknown reviewer, not every reviewer');
  assert.ok(statements.some((s) => s.sql.startsWith('UPDATE users SET')), 'and the write still runs');
});

test('postgres: a real database refuses the ghost reviewer and writes no row for it', { skip }, async () => {
  const store = await createLedgerStore(env);
  const target = uid('target');
  const ghost = uid('ghost_reviewer');
  await store.ensureUser({ uid: target, displayName: 'Target' });
  await store.pool.query(`UPDATE users SET agency_id = $1 WHERE uid = $2`, [AGENCY, target]);
  const auditBefore = await store.getAuditLogs({ action: 'ADMIN_UPDATE_USER_ROLES', targetId: target });

  await assert.rejects(
    () => store.adminSetUserRolesAndCommission(call(ghost, target)),
    (e) => e.code === 'USER_NOT_FOUND' && e.statusCode === 404,
    'a real Postgres answers the missing reviewer with the code the memory store uses'
  );

  const ghostRows = await store.pool.query(`SELECT count(*)::int AS n FROM users WHERE uid = $1`, [ghost]);
  assert.equal(ghostRows.rows[0].n, 0, 'the refusal leaves no account behind, and does not rely on a rollback to do it');
  const auditAfter = await store.getAuditLogs({ action: 'ADMIN_UPDATE_USER_ROLES', targetId: target });
  assert.equal(auditAfter.length, auditBefore.length, 'and writes no audit row for a change it refused');
});

test('postgres: a real reviewer in the same agency still gets through', { skip }, async () => {
  const store = await createLedgerStore(env);
  const reviewer = uid('reviewer');
  const target = uid('target');
  await store.ensureUser({ uid: reviewer, displayName: 'Reviewer' });
  await store.ensureUser({ uid: target, displayName: 'Target' });
  await store.pool.query(`UPDATE users SET agency_id = $1 WHERE uid = ANY($2::text[])`, [AGENCY, [reviewer, target]]);

  await store.adminSetUserRolesAndCommission(call(reviewer, target));

  const after = await store.pool.query(`SELECT host_commission_percent FROM users WHERE uid = $1`, [target]);
  assert.equal(after.rows[0].host_commission_percent, 40, 'the control: a reviewer that exists is not refused');
});
