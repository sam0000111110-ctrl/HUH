// The backfill that lets a rule read `admin_permissions` and nothing else.
//
// It has to be idempotent, because it will run more than once, and it has to be visible when it
// cannot resolve a row: a role with no preset would leave NULL behind, and a rule reading the array
// would then see an empty list and refuse an admin everything - silently.
import test from 'node:test';
import assert from 'node:assert/strict';
import { adminRolePresets, resolveAdminPermissions } from '../src/authMiddleware.js';
import { MemoryLedgerStore, PLATFORM_TREASURY_UID } from '../src/ledgerStore.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

const seed = () => {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  seedLedgerAdminRolesSync(ledger, {
    a_super: 'SUPER_ADMIN',
    b_finance: 'FINANCE_ADMIN',
    c_moderation: 'MODERATION_ADMIN',
    d_agency: 'AGENCY_MANAGER',
    [PLATFORM_TREASURY_UID]: 'SUPER_ADMIN'
  });
  return ledger;
};

test('every admin row resolves to its preset after the backfill', async () => {
  const ledger = seed();
  const presets = adminRolePresets();
  const before = await ledger.getUserGateStateReadOnly('b_finance');
  // The memory store leaves the field absent and the Postgres mapper returns null; both mean "no
  // list", which is the state the backfill exists for.
  assert.equal(before.user.adminPermissions ?? null, null, 'nothing is stored before it runs');

  const result = await ledger.backfillAdminPermissions();
  assert.equal(result.unresolved.length, 0);
  assert.ok(result.updated >= 5, `updated ${result.updated}`);

  for (const [uid, role] of [['a_super', 'SUPER_ADMIN'], ['b_finance', 'FINANCE_ADMIN'], ['c_moderation', 'MODERATION_ADMIN'], ['d_agency', 'AGENCY_MANAGER']]) {
    const row = await ledger.getUserGateStateReadOnly(uid);
    assert.deepEqual(row.user.adminPermissions, presets[role], `${uid} carries the ${role} preset`);
    // And what the checks read is unchanged by materialising it: the resolved set equals the preset.
    assert.deepEqual(resolveAdminPermissions(row.user), presets[role]);
  }
});

test('running it twice changes nothing the second time', async () => {
  const ledger = seed();
  const first = await ledger.backfillAdminPermissions();
  const afterFirst = (await ledger.getUserGateStateReadOnly('b_finance')).user.adminPermissions;
  const second = await ledger.backfillAdminPermissions();
  assert.equal(second.updated, 0, 'the second run updates nothing');
  assert.deepEqual(second.byRole, {});
  assert.deepEqual((await ledger.getUserGateStateReadOnly('b_finance')).user.adminPermissions, afterFirst);
  assert.ok(first.updated > 0);
});

test('a stored list is never rewritten by the backfill, edited or not', async () => {
  const ledger = seed();
  await ledger.adminSetUserPermissions({ reviewerUid: 'a_super', targetUid: 'c_moderation', permissions: ['CALLS_READ'] });
  await ledger.backfillAdminPermissions();
  const row = await ledger.getUserGateStateReadOnly('c_moderation');
  assert.deepEqual(row.user.adminPermissions, ['CALLS_READ'], 'an edited grant survives');
});

test('an admin whose role has no preset is named rather than skipped', async () => {
  const ledger = seed();
  // A role string nothing recognises: normalizeAdminRole would resolve it to NONE on the way in, so
  // the row is written directly, which is how a legacy or hand-edited row looks.
  ledger.users.set('e_legacy', { uid: 'e_legacy', displayName: 'قديم', adminRole: 'ADMIN', status: 'ACTIVE' });
  const result = await ledger.backfillAdminPermissions();
  assert.deepEqual(result.unresolved, [{ uid: 'e_legacy', adminRole: 'ADMIN' }]);
  const row = await ledger.getUserGateStateReadOnly('e_legacy');
  assert.equal(row.user.adminPermissions ?? null, null, 'and it is left alone rather than guessed at');
});

test('the treasury row is materialised like any other admin', async () => {
  const ledger = seed();
  await ledger.backfillAdminPermissions();
  const row = await ledger.getUserGateStateReadOnly(PLATFORM_TREASURY_UID);
  assert.deepEqual(row.user.adminPermissions, adminRolePresets().SUPER_ADMIN);
});
