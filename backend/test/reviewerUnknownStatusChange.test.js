// The status change is the second place that resolved its reviewer by creating it. A ban is the
// write an operator makes about somebody else, so the reviewer named on it is the authenticated
// caller: an account that exists. Minting it on the way in means a refused or mistyped call leaves
// an account behind, and on this path the call is not refused at all - the row simply survives.
//
// One actor is not a person: the automatic report threshold has no account and never should have
// one. It is a closed set of one, answered with a reviewer that has no authority, which is exactly
// what the row it used to mint carried.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, PostgresLedgerStore, createLedgerStore } from '../src/ledgerStore.js';

const URL = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL ? false : 'no Postgres configured (set AUDIT_PG_URL)';

const env = { ...process.env, DATABASE_URL: URL, BANK_ENCRYPTION_KEY: 'reviewer-status-key' };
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
  admin_role: 'NONE',
  is_agent: false,
  is_host: false,
  host_status: 'NONE',
  agent_commission_percent: 20,
  host_commission_percent: 50,
  primary_cut_percent: 0,
  agency_id: '',
  agency_name: '',
  referral_code: 'ref',
  profile_visibility: 'PUBLIC',
  direct_message_permission: 'EVERYONE',
  status: 'ACTIVE',
  status_reason: null,
  status_updated_at: null,
  status_updated_by: null,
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

function fakePool({ reviewerExists, reviewerRole = 'MODERATION_ADMIN' }) {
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
          ? { rowCount: 1, rows: [userRow({ uid: params[0], admin_role: reviewerRole })] }
          : { rowCount: 0, rows: [] };
      }
      if (sql.startsWith('UPDATE users')) return { rowCount: 1, rows: [userRow({ status: params[0], status_updated_by: params[3] })] };
      if (sql.startsWith('INSERT INTO audit_logs')) return { rowCount: 1, rows: [] };
      if (/pg_advisory_xact_lock/.test(sql)) return { rowCount: 1, rows: [{}] }; // the admin guards' lock: a single-connection fake has nothing to serialize against
      throw new Error(`unhandled SQL: ${sql}`);
    }
  };
  return {
    pool: { query: (q, p) => client.query(q, p), connect: async () => client },
    statements,
    client
  };
}

function postgresStore(options) {
  const { pool, statements, client } = fakePool(options);
  return { store: new PostgresLedgerStore({ pool, env }), statements, client };
}

test('memory: an unknown reviewer on a status change is USER_NOT_FOUND, and leaves no row', async () => {
  const store = new MemoryLedgerStore({ env });
  await store.ensureUser({ uid: 'target_1', displayName: 'Target' });

  await assert.rejects(
    () => store.setUserStatus({ reviewerUid: 'ghost_reviewer', targetUid: 'target_1', status: 'BANNED' }),
    (e) => e.code === 'USER_NOT_FOUND' && e.statusCode === 404,
    'the reviewer is the caller, and a caller without an account is not a caller'
  );
  assert.equal(store.users.has('ghost_reviewer'), false, 'the refused call must not create the reviewer');
  assert.equal(store.users.get('target_1').status, 'ACTIVE', 'and must not change the target');
});

test('memory: the closed set is a name, not a prefix - a near miss is USER_NOT_FOUND', async () => {
  const store = new MemoryLedgerStore({ env });
  await store.ensureUser({ uid: 'target_1', displayName: 'Target' });

  // The set holds one exact string. A widening to a prefix, or to 'system', would still pass every
  // other test in this file, because they pin the real name and never probe a near miss.
  for (const near of ['system_report_threshold2', 'system_report', 'system']) {
    await assert.rejects(
      () => store.setUserStatus({ reviewerUid: near, targetUid: 'target_1', status: 'BANNED' }),
      (e) => e.code === 'USER_NOT_FOUND' && e.statusCode === 404,
      `${near} is not the name in the set, so it is read like any other reviewer and refused`
    );
    assert.equal(store.users.has(near), false, `${near} must not be created`);
  }
  assert.equal(store.users.get('target_1').status, 'ACTIVE', 'and no near miss changed the target');
});

test('memory: a moderator with an account still bans', async () => {
  const store = new MemoryLedgerStore({ env });
  await store.ensureUser({ uid: 'mod_1', displayName: 'Mod' });
  await store.ensureUser({ uid: 'target_1', displayName: 'Target' });
  store.users.get('mod_1').adminRole = 'MODERATION_ADMIN';

  const out = await store.setUserStatus({ reviewerUid: 'mod_1', targetUid: 'target_1', status: 'BANNED', reason: 'x' });
  assert.equal(out.user.status, 'BANNED', 'the control: the lookup refuses a ghost, not a moderator');
});

test('memory: the tenth report still bans the account, end to end, and mints no account for itself', async () => {
  const store = new MemoryLedgerStore({ env });
  await store.ensureUser({ uid: 'target_1', displayName: 'Target' });

  let tenth = null;
  for (let i = 0; i < 10; i += 1) {
    // The threshold counts only filings the caller allowed to count; that verdict is made at the
    // report route (src/reportTrust.js). This suite is about the ban landing, so it says yes.
    tenth = await store.createModerationReport({
      reportType: 'USER_PROFILE', targetUserId: 'target_1', reporterUid: `reporter_${i}`, reason: 'abuse', countsTowardBan: true
    });
  }
  assert.equal(tenth.thresholdBan && tenth.thresholdBan.applied, true, 'ten distinct reporters still ban the account');
  assert.equal(store.users.get('target_1').status, 'BANNED', 'the ban lands, it does not merely not throw');
  assert.equal(store.users.has('system_report_threshold'), false,
    'the threshold is not a person and must not become an account');

  const row = store.auditLogs.filter((r) => r.action === 'USER_STATUS_UPDATED' && r.targetId === 'target_1').pop();
  assert.ok(row, 'the ban is in the trail');
  assert.equal(row.actorUid, 'system_report_threshold');
  assert.equal(row.details.actorKind, 'SYSTEM', 'and the row says a machine did it, not a person');
});

test('postgres: the same unknown reviewer is USER_NOT_FOUND, and no row is written for it', async () => {
  const { store, statements } = postgresStore({ reviewerExists: false });

  await assert.rejects(
    () => store.setUserStatus({ reviewerUid: 'ghost_reviewer', targetUid: 'u_1', status: 'BANNED' }),
    (e) => e.code === 'USER_NOT_FOUND' && e.statusCode === 404,
    'the two stores answer the same call the same way'
  );
  assert.deepEqual(
    statements.filter((s) => s.sql.startsWith('INSERT INTO users') && s.params[0] === 'ghost_reviewer'),
    [],
    'no users row for the reviewer'
  );
  assert.equal(
    statements.filter((s) => s.sql === 'SELECT * FROM users WHERE uid = $1' && s.params[0] === 'ghost_reviewer').length,
    1,
    'the reviewer is read once, and only read'
  );
  assert.deepEqual(statements.filter((s) => s.sql.startsWith('UPDATE users')), [], 'the target is not touched');
});

test('postgres: a reviewer with an account still bans', async () => {
  const { store, statements } = postgresStore({ reviewerExists: true });
  const out = await store.setUserStatus({ reviewerUid: 'mod_1', targetUid: 'u_1', status: 'BANNED' });
  assert.equal(out.user.status, 'BANNED');
  assert.ok(statements.some((s) => s.sql.startsWith('UPDATE users')), 'the write runs for a reviewer that exists');
});

test('postgres: the automatic report threshold resolves without a row and writes none', async () => {
  const { store, statements, client } = postgresStore({ reviewerExists: false });
  const out = await store._applyUserStatusTx(client, {
    reviewerUid: 'system_report_threshold', targetUid: 'u_1', status: 'BANNED', reason: 'AUTO_REPORT_THRESHOLD'
  });
  assert.equal(out.user.status, 'BANNED', 'the threshold still bans');
  assert.deepEqual(
    statements.filter((s) => s.sql.startsWith('INSERT INTO users') && s.params[0] === 'system_report_threshold'),
    [],
    'and mints no account for itself'
  );
  const audit = statements.find((s) => s.sql.includes("'USER_STATUS_UPDATED'"));
  assert.ok(audit, 'the change is recorded');
  assert.equal(JSON.parse(audit.params[2]).actorKind, 'SYSTEM', 'and the row marks itself as automatic');
});

test('postgres: a real database refuses the ghost reviewer and writes no row for it', { skip }, async () => {
  const store = await createLedgerStore(env);
  const target = uid('target');
  const ghost = uid('ghost_reviewer');
  await store.ensureUser({ uid: target, displayName: 'Target' });

  await assert.rejects(
    () => store.setUserStatus({ reviewerUid: ghost, targetUid: target, status: 'BANNED' }),
    (e) => e.code === 'USER_NOT_FOUND' && e.statusCode === 404,
    'a real Postgres answers the missing reviewer the way the memory store does'
  );

  const ghostRows = await store.pool.query(`SELECT count(*)::int AS n FROM users WHERE uid = $1`, [ghost]);
  assert.equal(ghostRows.rows[0].n, 0, 'the refusal leaves no account behind');
  const targetRows = await store.pool.query(`SELECT status FROM users WHERE uid = $1`, [target]);
  assert.equal(targetRows.rows[0].status, 'ACTIVE', 'and does not change the target');
});

test('postgres: the closed set is a name, not a prefix - a near miss is USER_NOT_FOUND', { skip }, async () => {
  const store = await createLedgerStore(env);
  const target = uid('near_miss_target');
  await store.ensureUser({ uid: target, displayName: 'Target' });

  const near = 'system_report_threshold2';
  await assert.rejects(
    () => store.setUserStatus({ reviewerUid: near, targetUid: target, status: 'BANNED' }),
    (e) => e.code === 'USER_NOT_FOUND' && e.statusCode === 404,
    'the database answers a near miss the way the memory store does'
  );
  const nearRows = await store.pool.query(`SELECT count(*)::int AS n FROM users WHERE uid = $1`, [near]);
  assert.equal(nearRows.rows[0].n, 0, 'and writes no account for it');
  const targetRows = await store.pool.query(`SELECT status FROM users WHERE uid = $1`, [target]);
  assert.equal(targetRows.rows[0].status, 'ACTIVE');
});

test('postgres: a real moderator still bans, and the threshold bans without an account', { skip }, async () => {
  const store = await createLedgerStore(env);
  const superAdmin = uid('super');
  const moderator = uid('mod');
  const target = uid('target');
  const thresholdTarget = uid('threshold_target');
  await store.ensureUser({ uid: superAdmin, displayName: 'Super' });
  await store.ensureUser({ uid: moderator, displayName: 'Mod' });
  await store.ensureUser({ uid: target, displayName: 'Target' });
  await store.ensureUser({ uid: thresholdTarget, displayName: 'Threshold target' });
  await store.adminSetUserRolesAndCommission({
    reviewerUid: superAdmin, reviewerAdminRole: 'SUPER_ADMIN', targetUid: moderator, adminRole: 'MODERATION_ADMIN'
  });

  await store.setUserStatus({ reviewerUid: moderator, targetUid: target, status: 'BANNED', reason: 'x' });
  const banned = await store.pool.query(`SELECT status FROM users WHERE uid = $1`, [target]);
  assert.equal(banned.rows[0].status, 'BANNED', 'the control: a reviewer that exists is not refused');

  await store._withTx((c) => store._applyUserStatusTx(c, {
    reviewerUid: 'system_report_threshold', targetUid: thresholdTarget, status: 'BANNED', reason: 'AUTO_REPORT_THRESHOLD'
  }));
  const thresholdBanned = await store.pool.query(`SELECT status FROM users WHERE uid = $1`, [thresholdTarget]);
  assert.equal(thresholdBanned.rows[0].status, 'BANNED', 'the threshold still bans');
  const systemRows = await store.pool.query(`SELECT count(*)::int AS n FROM users WHERE uid = 'system_report_threshold'`);
  assert.equal(systemRows.rows[0].n, 0, 'and it has no account');
  const audit = await store.pool.query(
    `SELECT details FROM audit_logs WHERE action = 'USER_STATUS_UPDATED' AND target_id = $1`, [thresholdTarget]
  );
  assert.equal(audit.rows[0].details.actorKind, 'SYSTEM', 'the audit row says a machine did it');
  const humanAudit = await store.pool.query(
    `SELECT details FROM audit_logs WHERE action = 'USER_STATUS_UPDATED' AND target_id = $1`, [target]
  );
  assert.equal(humanAudit.rows[0].details.actorKind, undefined, 'and a person\'s row carries no such mark');
});
