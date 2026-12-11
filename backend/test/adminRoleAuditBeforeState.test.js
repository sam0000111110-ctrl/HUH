// The audit row for a role change recorded only the state after the write, so a promotion and a
// demotion left the same shape of row: `adminRole: 'SUPER_ADMIN'` tells a reader that somebody is an
// admin now, never that somebody was not one before, and the previous role could not be recovered
// from the trail at all. That is the fact a review after the incident needs.
//
// This file pins the before-state on both stores. The Postgres half runs only when AUDIT_PG_URL or
// DATABASE_URL is set, so a plain `npm test` prints SKIP for it: the backend job alone does not
// exercise it, the `postgres-money` job does.

process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, createLedgerStore } from '../src/ledgerStore.js';

const URL = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL ? false : 'no Postgres configured (set AUDIT_PG_URL)';

const env = { ...process.env, DATABASE_URL: URL, BANK_ENCRYPTION_KEY: 'audit-before-state-key' };
let seq = 0;
const uid = (p) => `${p}_${process.pid}_${Date.now().toString(36)}_${++seq}`;

const ROLE_FIELDS = [
  'isAgent',
  'isHost',
  'isAdmin',
  'adminRole',
  'agentCommissionPercent',
  'hostCommissionPercent',
  'agencyName'
];

async function roleRows(store, targetUid) {
  const rows = await store.getAuditLogs({ action: 'ADMIN_UPDATE_USER_ROLES', targetId: targetUid });
  return rows;
}

function assertCarriesBeforeAndAfter(row, expected) {
  assert.ok(row, 'the role change must have written an audit row');
  assert.ok(row.details && typeof row.details === 'object', 'the row must carry details');
  assert.ok(row.details.previous, `the row must carry the state before the write, got ${JSON.stringify(row.details)}`);
  for (const field of ROLE_FIELDS) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(row.details.previous, field),
      `previous must name ${field}, so a reader can diff the row without guessing`
    );
  }
  assert.equal(row.details.previous.adminRole, expected.beforeRole, 'the previous admin role');
  assert.equal(row.details.adminRole, expected.afterRole, 'the admin role the write left behind');
  assert.equal(row.details.previous.isAdmin, expected.beforeIsAdmin, 'the previous isAdmin');
}

test('memory: a promotion records the role the account held before it', async () => {
  const store = new MemoryLedgerStore({ env });
  const reviewer = uid('rev');
  const target = uid('target');
  await store.ensureUser({ uid: reviewer, displayName: 'Reviewer' });
  await store.ensureUser({ uid: target, displayName: 'Target' });

  await store.adminSetUserRolesAndCommission({
    reviewerUid: reviewer,
    reviewerAdminRole: 'SUPER_ADMIN',
    targetUid: target,
    adminRole: 'MODERATION_ADMIN'
  });

  const rows = await roleRows(store, target);
  assert.equal(rows.length, 1, 'one write, one row');
  assertCarriesBeforeAndAfter(rows[0], { beforeRole: 'NONE', afterRole: 'MODERATION_ADMIN', beforeIsAdmin: false });
});

test('memory: a demotion is distinguishable from a promotion in the row itself', async () => {
  const store = new MemoryLedgerStore({ env });
  const reviewer = uid('rev');
  const target = uid('target');
  await store.ensureUser({ uid: reviewer, displayName: 'Reviewer' });
  await store.ensureUser({ uid: target, displayName: 'Target' });

  await store.adminSetUserRolesAndCommission({
    reviewerUid: reviewer,
    reviewerAdminRole: 'SUPER_ADMIN',
    targetUid: target,
    adminRole: 'FINANCE_ADMIN'
  });
  await store.adminSetUserRolesAndCommission({
    reviewerUid: reviewer,
    reviewerAdminRole: 'SUPER_ADMIN',
    targetUid: target,
    adminRole: 'NONE'
  });

  const rows = await roleRows(store, target);
  assert.equal(rows.length, 2, 'two writes, two rows');
  // Newest first in the memory store.
  const demotion = rows[0];
  const promotion = rows[1];
  assertCarriesBeforeAndAfter(demotion, { beforeRole: 'FINANCE_ADMIN', afterRole: 'NONE', beforeIsAdmin: true });
  assertCarriesBeforeAndAfter(promotion, { beforeRole: 'NONE', afterRole: 'FINANCE_ADMIN', beforeIsAdmin: false });
});

test('memory: the recorded previous state is a snapshot, not the account itself', async () => {
  const store = new MemoryLedgerStore({ env });
  const reviewer = uid('rev');
  const target = uid('target');
  await store.ensureUser({ uid: reviewer, displayName: 'Reviewer' });
  await store.ensureUser({ uid: target, displayName: 'Target' });
  // The actor needs a real SUPER_ADMIN row of its own: the last-admin guard counts admin rows, not
  // the role a caller claims, so without this the target would be the only admin in the store and
  // its demotion below would be refused before the audit row this test is about could be written.
  await store.adminSetUserRolesAndCommission({
    reviewerUid: reviewer,
    reviewerAdminRole: 'SUPER_ADMIN',
    targetUid: reviewer,
    adminRole: 'SUPER_ADMIN'
  });

  await store.adminSetUserRolesAndCommission({
    reviewerUid: reviewer,
    reviewerAdminRole: 'SUPER_ADMIN',
    targetUid: target,
    adminRole: 'SUPER_ADMIN'
  });

  const [firstRow] = await roleRows(store, target);
  // If the row held the live user object, the write below would rewrite the history of the write
  // above it: the older row's `previous` would follow the account to whatever it holds now. The
  // second role is deliberately not NONE - the first write left NONE behind, so a live reference
  // would still satisfy an assertion that expects NONE, and the test would pass on the very bug it
  // names.
  await store.adminSetUserRolesAndCommission({
    reviewerUid: reviewer,
    reviewerAdminRole: 'SUPER_ADMIN',
    targetUid: target,
    adminRole: 'FINANCE_ADMIN'
  });
  const rows = await roleRows(store, target);
  assert.equal(rows.length, 2, 'two writes, two rows');
  const older = rows[1];
  assert.equal(older.details.previous.adminRole, 'NONE', 'the older row must still say what was true when it was written');
  assert.equal(older.details.adminRole, 'SUPER_ADMIN', 'the older row must still say what that write left behind');
  assert.equal(rows[0].details.previous.adminRole, 'SUPER_ADMIN', 'the newer row must see the state the older write left');
  assert.equal(firstRow.details.previous.adminRole, 'NONE', 'a row read before the later write must not move either');
});

test('postgres: a promotion records the role the account held before it', { skip }, async () => {
  const store = await createLedgerStore(env);
  const reviewer = uid('rev');
  const target = uid('target');
  await store.ensureUser({ uid: reviewer, displayName: 'Reviewer' });
  await store.ensureUser({ uid: target, displayName: 'Target' });

  await store.adminSetUserRolesAndCommission({
    reviewerUid: reviewer,
    reviewerAdminRole: 'SUPER_ADMIN',
    targetUid: target,
    adminRole: 'AGENCY_MANAGER'
  });
  await store.adminSetUserRolesAndCommission({
    reviewerUid: reviewer,
    reviewerAdminRole: 'SUPER_ADMIN',
    targetUid: target,
    adminRole: 'NONE'
  });

  const rows = await roleRows(store, target);
  assert.equal(rows.length, 2, 'two writes, two rows');
  const before = rows.map((r) => r.details.previous && r.details.previous.adminRole).sort();
  assert.deepEqual(before, ['AGENCY_MANAGER', 'NONE'], 'both the promotion and the demotion name what came before');
  const after = rows.map((r) => r.details.adminRole).sort();
  assert.deepEqual(after, ['AGENCY_MANAGER', 'NONE'], 'and what each write left behind');
  for (const row of rows) {
    for (const field of ROLE_FIELDS) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(row.details.previous, field),
        `previous must name ${field} in the Postgres row too`
      );
    }
  }
});
