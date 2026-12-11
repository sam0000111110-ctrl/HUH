// A refused admin call must not mint an account. `_ensureUserSync` creates the row it cannot find,
// so an admin call that reads its target that way and then refuses leaves a user behind - the same
// shape as a write that stays applied, one layer earlier in the method.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, PLATFORM_TREASURY_UID } from '../src/ledgerStore.js';

function storeState(store) {
  return {
    users: [...store.users.keys()].sort(),
    auditRows: store.auditLogs.length
  };
}

async function fixture() {
  const store = new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32) } });
  await store.ensureUser({ uid: 'reviewer', displayName: 'reviewer' });
  await store.ensureUser({ uid: 'target', displayName: 'target' });
  return store;
}

test('a refused call on a uid that does not exist leaves no user row behind', async () => {
  const store = await fixture();
  const before = storeState(store);
  assert.equal(store.users.has('ghost_target'), false);

  await assert.rejects(
    () => store.adminSetUserRolesAndCommission({
      reviewerUid: 'reviewer', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'ghost_target',
      adminRole: 'PLATFORM_OWNER'
    }),
    (e) => e.code === 'INVALID_ADMIN_ROLE',
    'the call is refused on its own bad role'
  );

  assert.equal(store.users.has('ghost_target'), false, 'the refused call must not create the target');
  assert.deepEqual(storeState(store), before, 'no row, no audit row, nothing else changed');
});

// The contract changed here on purpose, and this test is the record of it. It used to assert that a
// role change on an unknown uid created the row: "first touch still works". That is the same
// behaviour as minting an account from a typo, and the console now reads the target before it
// offers a role, so a uid that does not exist is a mistake it can name. A role change names an
// account; it does not bring one into existence. The row-creating path is unchanged for the calls
// that are not about privileges (a commission, a host flag), which is what keeps the refusal from
// being blanket - see the test below.
test('a role change on an unknown target is 404 and creates nothing', async () => {
  const store = await fixture();
  const before = storeState(store);
  assert.equal(store.users.has('brand_new'), false);
  await assert.rejects(
    () => store.adminSetUserRolesAndCommission({
      reviewerUid: 'reviewer', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'brand_new',
      adminRole: 'FINANCE_ADMIN', primaryCutPercent: 20
    }),
    (e) => e.code === 'USER_NOT_FOUND' && e.statusCode === 404,
    'a uid that does not exist is named, not minted'
  );
  assert.deepEqual(storeState(store), before, 'and nothing was written');
});

test('a commission change on an unknown target still creates the row', async () => {
  // The other half of the contract: this call is not about privileges, and it keeps creating the row
  // it is asked to price. If this ever 404s, the refusal above has become blanket.
  const store = await fixture();
  assert.equal(store.users.has('priced_target'), false);
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'reviewer', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'priced_target',
    agentCommissionPercent: 30
  });
  const created = store.users.get('priced_target');
  assert.ok(created, 'a non-privilege call still creates the row');
  assert.equal(created.agentCommissionPercent, 30);
});

test('a refused call does not create the reviewer either', async () => {
  const store = await fixture();
  const before = storeState(store);
  assert.equal(store.users.has('ghost_reviewer'), false);

  await assert.rejects(
    () => store.adminSetUserRolesAndCommission({
      reviewerUid: 'ghost_reviewer', reviewerAdminRole: 'FINANCE_ADMIN', targetUid: 'target',
      primaryCutPercent: 10
    }),
    (e) => e.code === 'USER_NOT_FOUND',
    'a reviewer that was never seen is refused, not created'
  );

  assert.equal(store.users.has('ghost_reviewer'), false, 'the refused call must not mint the reviewer');
  assert.deepEqual(storeState(store), before);
});

test('a blank target uid is refused and creates nothing', async () => {
  const store = await fixture();
  const before = storeState(store);

  await assert.rejects(
    () => store.adminSetUserRolesAndCommission({
      reviewerUid: 'reviewer', reviewerAdminRole: 'SUPER_ADMIN', targetUid: '   ',
      adminRole: 'FINANCE_ADMIN'
    }),
    (e) => e.code === 'INVALID_UID',
    'a blank uid is refused before anything is read or written'
  );

  assert.deepEqual(storeState(store), before);
});

test('an existing target is still updated, so the refusal is not blanket', async () => {
  const store = await fixture();
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'reviewer', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'target',
    adminRole: 'FINANCE_ADMIN', primaryCutPercent: 20
  });
  const stored = store.users.get('target');
  assert.equal(stored.adminRole, 'FINANCE_ADMIN');
  assert.equal(stored.isAdmin, true);
  assert.equal(stored.primaryCutPercent, 20);
});

test('the resolver guesses the treasury row it will create, not a plain one', async () => {
  // The platform treasury row is born isAdmin true / SUPER_ADMIN (:857), and it is created lazily.
  // A resolver that guessed NONE refused a bare-boolean call the real row accepts, and wrote a
  // `previous` state into the audit that never existed.
  const store = new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32) } });
  await store.ensureUser({ uid: 'reviewer', displayName: 'reviewer' });
  assert.equal(store.users.has(PLATFORM_TREASURY_UID), false, 'the treasury row is created lazily');

  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'reviewer', reviewerAdminRole: 'SUPER_ADMIN',
    targetUid: PLATFORM_TREASURY_UID, isAdmin: true
  });

  const treasury = store.users.get(PLATFORM_TREASURY_UID);
  assert.ok(treasury, 'the accepted call creates the row');
  assert.equal(treasury.adminRole, 'SUPER_ADMIN', 'the treasury row is born SUPER_ADMIN');
  assert.equal(treasury.isAdmin, true);
  const audit = store.auditLogs[0];
  assert.equal(audit.details.previous.adminRole, 'SUPER_ADMIN',
    'previous records the row that gets created, not the guess');
  assert.equal(audit.details.previous.isAdmin, true);
});
