// Who may act on whom. The status route and the moderation report route both ended in a status
// write, and neither checked the reviewer against the target: a moderation admin could lock out a
// super admin, and a moderator could resolve a report against themselves or one they filed.
//
// The rules now live in src/adminAuthority.js and both stores call them, so the memory store and
// the Postgres twin cannot drift. These tests pin the rules through the store's own entry points.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const env = { BANK_ENCRYPTION_KEY: 'k'.repeat(32) };

function newStore() {
  return new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000, env });
}

function makeAdmin(store, uid, adminRole) {
  const { user } = store._ensureUserSync({ uid });
  user.displayName = uid;
  user.isAdmin = true;
  user.adminRole = adminRole;
  return uid;
}

test('a moderation admin cannot change a super admin status', async () => {
  const store = newStore();
  makeAdmin(store, 'mod_1', 'MODERATION_ADMIN');
  makeAdmin(store, 'super_1', 'SUPER_ADMIN');
  await assert.rejects(
    () => store.setUserStatus({ reviewerUid: 'mod_1', targetUid: 'super_1', status: 'SUSPENDED', reason: 'test' }),
    (err) => err.code === 'TARGET_OUTRANKS_REVIEWER' && err.statusCode === 403
  );
  assert.equal(store.users.get('super_1').status, 'ACTIVE', 'and the target is untouched');
});

test('no admin acts on another admin at their own level, and a super admin may act below it', async () => {
  const store = newStore();
  makeAdmin(store, 'super_1', 'SUPER_ADMIN');
  makeAdmin(store, 'super_2', 'SUPER_ADMIN');
  makeAdmin(store, 'mod_1', 'MODERATION_ADMIN');

  await assert.rejects(
    () => store.setUserStatus({ reviewerUid: 'super_1', targetUid: 'super_2', status: 'BANNED' }),
    (err) => err.code === 'TARGET_OUTRANKS_REVIEWER'
  );
  const out = await store.setUserStatus({ reviewerUid: 'super_1', targetUid: 'mod_1', status: 'SUSPENDED', reason: 'review' });
  assert.equal(out.user.status, 'SUSPENDED');
});

test('nobody changes their own status', async () => {
  const store = newStore();
  makeAdmin(store, 'super_1', 'SUPER_ADMIN');
  await assert.rejects(
    () => store.setUserStatus({ reviewerUid: 'super_1', targetUid: 'super_1', status: 'BANNED' }),
    (err) => err.code === 'SELF_STATUS_CHANGE' && err.statusCode === 403
  );
});

test('a moderator decides neither their own report nor the report they filed', async () => {
  const store = newStore();
  makeAdmin(store, 'mod_1', 'MODERATION_ADMIN');
  store._ensureUserSync({ uid: 'target_1' });
  const against = await store.createModerationReport({ reportType: 'USER_PROFILE', targetUserId: 'mod_1', reporterUid: 'someone', reason: 'abuse' });
  await assert.rejects(
    () => store.resolveModerationReport({ reviewerUid: 'mod_1', reportId: against.id, status: 'RESOLVED', actionTaken: 'BAN_USER' }),
    (err) => err.code === 'SELF_MODERATION' && err.statusCode === 403
  );
  const filed = await store.createModerationReport({ reportType: 'USER_PROFILE', targetUserId: 'target_1', reporterUid: 'mod_1', reason: 'abuse' });
  await assert.rejects(
    () => store.resolveModerationReport({ reviewerUid: 'mod_1', reportId: filed.id, status: 'RESOLVED', actionTaken: 'WARNING' }),
    (err) => err.code === 'SELF_MODERATION'
  );
  assert.equal(store.moderationReports.get(filed.id).status, 'PENDING_REVIEW', 'a refused decision leaves the report alone');
});

test('a report ban meets the same guard as the status route', async () => {
  const store = newStore();
  makeAdmin(store, 'mod_1', 'MODERATION_ADMIN');
  makeAdmin(store, 'super_1', 'SUPER_ADMIN');
  const report = await store.createModerationReport({ reportType: 'USER_PROFILE', targetUserId: 'super_1', reporterUid: 'someone', reason: 'abuse' });
  await assert.rejects(
    () => store.resolveModerationReport({ reviewerUid: 'mod_1', reportId: report.id, status: 'RESOLVED', actionTaken: 'BAN_USER' }),
    (err) => err.code === 'TARGET_OUTRANKS_REVIEWER'
  );
  assert.equal(store.users.get('super_1').status, 'ACTIVE');
  assert.equal(store.moderationReports.get(report.id).status, 'PENDING_REVIEW');
});

test('a report decision takes only the actions the server knows', async () => {
  const store = newStore();
  makeAdmin(store, 'mod_1', 'MODERATION_ADMIN');
  store._ensureUserSync({ uid: 'target_1' });
  const report = await store.createModerationReport({ reportType: 'USER_PROFILE', targetUserId: 'target_1', reporterUid: 'someone', reason: 'abuse' });

  await assert.rejects(
    () => store.resolveModerationReport({ reviewerUid: 'mod_1', reportId: report.id, status: 'CLOSED_FOREVER', actionTaken: 'WARNING' }),
    (err) => err.code === 'INVALID_REPORT_STATUS' && err.statusCode === 400
  );
  await assert.rejects(
    () => store.resolveModerationReport({ reviewerUid: 'mod_1', reportId: report.id, status: 'RESOLVED', actionTaken: 'DELETE_EVERYTHING' }),
    (err) => err.code === 'INVALID_REPORT_ACTION' && err.statusCode === 400
  );
  assert.equal(store.users.get('target_1').status, 'ACTIVE');
});

test('a moderator can still ban an ordinary account through a report', async () => {
  const store = newStore();
  makeAdmin(store, 'mod_1', 'MODERATION_ADMIN');
  store._ensureUserSync({ uid: 'target_1' });
  const report = await store.createModerationReport({ reportType: 'USER_PROFILE', targetUserId: 'target_1', reporterUid: 'someone', reason: 'abuse' });
  const out = await store.resolveModerationReport({ reviewerUid: 'mod_1', reportId: report.id, status: 'RESOLVED', actionTaken: 'BAN_USER' });
  assert.equal(out.status, 'RESOLVED');
  assert.equal(out.actionTaken, 'BAN_USER');
  assert.equal(store.users.get('target_1').status, 'BANNED', 'the report ban wrote the status through the shared path');
  const audit = store.auditLogs.filter((a) => a.action === 'USER_STATUS_UPDATED' && a.targetId === 'target_1');
  assert.equal(audit.length, 1, 'and it left the same audit row the status route leaves');
});
