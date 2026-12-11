// The age gate reads a role, not a boolean that stands in for one.
//
// `assertAdultVerified` let an account past when `user.isAdmin` was true. That boolean is a mirror
// written only from `adminRole` (ledgerStore.js:4871-4875, and the Postgres mapping at :6875-6876),
// so it cannot be self-granted - this was not a hole. But a boolean standing in for a role in an age
// and money path is the shape firestore.test.js:443 dropped for the rules, and the resolver this
// file already documents says the same thing: "`isAdmin` is never consulted - a bare boolean is not
// a role" (ledgerStore.js:535-539). The gate now asks that resolver, so an account carrying the
// boolean and no role does not pass, and an account whose role is real passes whether or not the
// mirror agrees with it.
//
// The table is the coverage: one row per account state the gate can be handed, with the answer
// written out and the reason beside it.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, assertAdultVerified } from '../src/ledgerStore.js';

// Everything that is not the question, so each row carries only the two fields that are.
const BASE = { uid: 'u_gate', status: 'ACTIVE', deletedAt: null, underageLocked: false, ageVerified: false };

const GATE_CASES = [
  {
    label: 'the boolean and no role at all',
    user: { isAdmin: true },
    passes: false,
    why: 'a bare boolean is not a role'
  },
  {
    label: 'the boolean and an explicit NONE role',
    user: { isAdmin: true, adminRole: 'NONE' },
    passes: false,
    why: 'the mirror disagrees with the role, and the role is the authority'
  },
  {
    label: 'the boolean and a role string this file does not recognise',
    user: { isAdmin: true, adminRole: 'SUPERUSER' },
    passes: false,
    why: 'an unrecognised role resolves to NONE, so it grants nothing'
  },
  {
    label: 'a real role and the boolean false',
    user: { isAdmin: false, adminRole: 'MODERATION_ADMIN' },
    passes: true,
    why: 'the role carries it, not the mirror'
  },
  {
    label: 'a real role and the boolean true',
    user: { isAdmin: true, adminRole: 'SUPER_ADMIN' },
    passes: true,
    why: 'the ordinary admin, whose mirror happens to agree'
  },
  {
    label: 'verified and no role',
    user: { isAdmin: false, adminRole: 'NONE', ageVerified: true },
    passes: true,
    why: 'the ordinary verified account, unchanged by this'
  }
];

test('the age gate answers each account state from the role', () => {
  for (const gateCase of GATE_CASES) {
    const user = { ...BASE, ...gateCase.user };
    if (gateCase.passes) {
      assert.doesNotThrow(() => assertAdultVerified(user), `${gateCase.label}: ${gateCase.why}`);
    } else {
      assert.throws(
        () => assertAdultVerified(user),
        (err) => err && err.code === 'AGE_VERIFICATION_REQUIRED',
        `${gateCase.label}: ${gateCase.why}`
      );
    }
  }
});

test('the gate the store actually calls reads the role too', async () => {
  const store = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000 });

  // The state the row is about: a stored account carrying the boolean and no role.
  const flagOnly = store._ensureUserSync({ uid: 'u_flag_only' }).user;
  assert.equal(flagOnly.adminRole, 'NONE', 'the store creates accounts with no role, so this is that account');
  flagOnly.isAdmin = true;
  await assert.rejects(
    () => store.assertUserCanOperate('u_flag_only'),
    (err) => err && err.code === 'AGE_VERIFICATION_REQUIRED',
    'assertUserCanOperate let a boolean-only account past the age gate'
  );

  // And the same call passes for a real role, with the mirror false - the role is what it reads.
  const realAdmin = store._ensureUserSync({ uid: 'u_real_admin' }).user;
  realAdmin.adminRole = 'MODERATION_ADMIN';
  realAdmin.isAdmin = false;
  const passed = await store.assertUserCanOperate('u_real_admin');
  assert.equal(passed.user.uid, 'u_real_admin');
});
