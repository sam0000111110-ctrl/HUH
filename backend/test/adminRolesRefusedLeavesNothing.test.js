// A refused admin call must leave the account exactly as it was. This store has no rollback, so a
// write that runs before a refusal stays applied - and two of the refusals in this method are about
// the role, which an admin can set in the same call as a rate.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

function snapshot(store, uid) {
  return JSON.parse(JSON.stringify(store.users.get(uid)));
}

async function fixture(uid) {
  const store = new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32) } });
  await store.ensureUser({ uid, displayName: uid });
  await store.ensureUser({ uid: 'reviewer', displayName: 'reviewer' });
  return store;
}

test('a refused primary cut leaves the account byte-identical', async () => {
  const store = await fixture('target_cut');
  // A real cut first, so "unchanged" is a value the refused call could have overwritten, not an
  // absence that also matches a write of undefined.
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'reviewer', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'target_cut',
    primaryCutPercent: 15
  });
  const before = snapshot(store, 'target_cut');
  assert.equal(before.primaryCutPercent, 15);
  const auditBefore = store.auditLogs.length;

  await assert.rejects(
    () => store.adminSetUserRolesAndCommission({
      reviewerUid: 'reviewer', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'target_cut',
      primaryCutPercent: 40, adminRole: 'PLATFORM_OWNER'
    }),
    (e) => e.code === 'INVALID_ADMIN_ROLE',
    'the role is refused'
  );

  assert.equal(snapshot(store, 'target_cut').primaryCutPercent, 15,
    'the refused cut must not be on the account');
  assert.deepEqual(snapshot(store, 'target_cut'), before,
    'nothing on the account changed, updatedAtMs included');
  assert.equal(store.auditLogs.length, auditBefore, 'a refused call writes no audit row');
});

test('a refused bare-boolean admin grant leaves the commission fields byte-identical', async () => {
  const store = await fixture('target_bool');
  const before = snapshot(store, 'target_bool');
  assert.equal(before.adminRole, 'NONE', 'the target is not an admin, so a bare boolean cannot grant');

  await assert.rejects(
    () => store.adminSetUserRolesAndCommission({
      reviewerUid: 'reviewer', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'target_bool',
      isAdmin: true, hostCommissionPercent: 20, isHost: true
    }),
    (e) => e.code === 'INVALID_ADMIN_ROLE',
    'granting admin on a bare boolean is refused'
  );

  assert.deepEqual(snapshot(store, 'target_bool'), before,
    'hostCommissionPercent, isHost and hostStatus must not be written before the refusal');
});

test('a valid call still writes the cut, the role and the host fields', async () => {
  const store = await fixture('target_ok');
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'reviewer', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'target_ok',
    primaryCutPercent: 30, adminRole: 'FINANCE_ADMIN', hostCommissionPercent: 25, isHost: true
  });
  const after = snapshot(store, 'target_ok');
  assert.equal(after.primaryCutPercent, 30, 'the cut is written when the call is accepted');
  assert.equal(after.adminRole, 'FINANCE_ADMIN');
  assert.equal(after.isAdmin, true);
  assert.equal(after.hostCommissionPercent, 25);
  assert.equal(after.isHost, true);
  assert.equal(after.hostStatus, 'APPROVED');
});
