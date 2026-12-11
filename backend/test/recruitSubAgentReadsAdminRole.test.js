// recruitSubAgent is an agency and commission path, and it asked a boolean whether the account was
// an admin. The boolean is a mirror: written from the role in the memory store and derived from it
// in the Postgres mapping, so this was the same shape as the age gate in #934 rather than a hole.
// But the file's own resolver says what to do about that shape: "`isAdmin` is never consulted - a
// bare boolean is not a role" (resolveAdminRoleSync in ledgerStore.js). Both stores now ask the
// resolver, and so does the match request's allowUnverifiedAdmin in server.js, which read the same
// boolean three lines above the gender filter.
//
// One table, both implementations, every case with its answer written out. The memory store is the
// discriminating half: put `!user.isAdmin` back at its recruitSubAgent line and this file goes red.
// The Postgres half cannot redden that way, because `_mapUser` (ledgerStore.js:6875) sets `isAdmin`
// from the resolved role and never reads the row's `is_admin`, so the Postgres store answers from
// the role whichever field its call site asks for. That half is a guard on the mapping, not a
// discriminator for the edit, and the comment above it says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, PostgresLedgerStore } from '../src/ledgerStore.js';

// One row per account state the check can be handed. `allowed` is what recruitSubAgent must answer.
const CASES = [
  {
    label: 'the boolean true and no role at all',
    account: { isAdmin: true, adminRole: undefined, isAgent: false },
    allowed: false,
    why: 'a bare boolean is not a role'
  },
  {
    label: 'the boolean true and an explicit NONE role',
    account: { isAdmin: true, adminRole: 'NONE', isAgent: false },
    allowed: false,
    why: 'the mirror disagrees with the role, and the role is the authority'
  },
  {
    label: 'the boolean true and a role this file does not recognise',
    account: { isAdmin: true, adminRole: 'SUPERUSER', isAgent: false },
    allowed: false,
    why: 'an unrecognised role resolves to NONE, so it grants nothing'
  },
  {
    label: 'a real role and the boolean false',
    account: { isAdmin: false, adminRole: 'AGENCY_MANAGER', isAgent: false },
    allowed: true,
    why: 'the role carries it, not the mirror'
  },
  {
    label: 'a real role and the boolean true',
    account: { isAdmin: true, adminRole: 'SUPER_ADMIN', isAgent: false },
    allowed: true,
    why: 'the ordinary admin, whose mirror happens to agree'
  },
  {
    label: 'an agent with no role',
    account: { isAdmin: false, adminRole: 'NONE', isAgent: true },
    allowed: true,
    why: 'the agency itself, which this path exists for and which this change must not narrow'
  },
  {
    label: 'neither an agent nor an admin',
    account: { isAdmin: false, adminRole: 'NONE', isAgent: false },
    allowed: false,
    why: 'the ordinary account, refused before and after'
  }
];

const isAgentRequired = (err) => err && err.code === 'AGENT_REQUIRED';

test('the memory store answers each account state from the role', async () => {
  for (const row of CASES) {
    const store = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000 });
    const user = store._ensureUserSync({ uid: 'u_agency_mem' }).user;
    user.isAdmin = row.account.isAdmin;
    if (row.account.adminRole === undefined) delete user.adminRole;
    else user.adminRole = row.account.adminRole;
    user.isAgent = row.account.isAgent;

    if (row.allowed) {
      await assert.doesNotReject(
        () => store.recruitSubAgent({ agentUid: 'u_agency_mem', subAgentName: 'Sub One' }),
        `${row.label}: ${row.why}`
      );
    } else {
      await assert.rejects(
        () => store.recruitSubAgent({ agentUid: 'u_agency_mem', subAgentName: 'Sub One' }),
        isAgentRequired,
        `${row.label}: ${row.why}`
      );
    }
  }
});

// The Postgres twin, driven through a pool that answers the user lookup and nothing else. The row
// carries is_admin and admin_role independently, which is the state the row is about: a stored
// account whose boolean says admin and whose role says none.
function makeStore(account) {
  const client = {
    query: async (sql, params = []) => {
      const text = String(sql).trim();
      if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(text)) return { rows: [], rowCount: 0 };
      if (/FROM wallet_accounts/i.test(text)) {
        return { rows: [{ uid: 'u_agency_pg', points_balance: 1000, held_balance: 0, lifetime_earned: 0, lifetime_spent: 0 }], rowCount: 1 };
      }
      // The sub-agent row is created by this call, so an INSERT ... RETURNING has to come back with
      // the row it wrote; an empty return is how the store reports a uid that already exists.
      if (/^INSERT INTO/i.test(text)) return { rows: [{ uid: params[0] }], rowCount: 1 };
      // Only the agency owner exists. Any other uid lookup is the sub-agent target check, and that
      // account is new by construction.
      if (/FROM users/i.test(text) && !params.includes('u_agency_pg')) return { rows: [], rowCount: 0 };
      if (/FROM users/i.test(text)) {
        return {
          rows: [
            {
              uid: 'u_agency_pg',
              display_name: 'Agency Owner',
              email: 'a@huh.app',
              status: 'ACTIVE',
              deleted_at: null,
              age_verified: true,
              is_admin: account.isAdmin,
              admin_role: account.adminRole === undefined ? null : account.adminRole,
              is_agent: account.isAgent
            }
          ],
          rowCount: 1
        };
      }
      return { rows: [], rowCount: 0 };
    },
    release: () => {}
  };
  return new PostgresLedgerStore({
    pool: { query: (sql, params) => client.query(sql, params), connect: async () => client, end: async () => {} },
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32) }
  });
}

// This half guards the mapping, not the edit. `_mapUser` (ledgerStore.js:6875) derives `isAdmin`
// from the resolved role, so a stored row carrying `is_admin: true` with `admin_role: null` reads as
// a non-admin here whatever the call site asks: reverting this store's recruitSubAgent line leaves
// this test green, and that is expected rather than a hole in the file. What it does catch is the
// mapping changing to trust the row's `is_admin`, which is the state the todo row described.
//
// The pool answers the role check and stops there. An allowed row is therefore asserted to get
// PAST the check rather than to finish the recruit, because the rest of that flow writes six tables
// and is covered end to end by the memory store above and by the existing agency tests.
test('the Postgres store answers from the role, through a mapper that already derives the boolean', async () => {
  for (const row of CASES) {
    const store = makeStore(row.account);
    if (row.allowed) {
      const outcome = await store
        .recruitSubAgent({ agentUid: 'u_agency_pg', subAgentName: 'Sub One' })
        .then(() => null)
        .catch((err) => err);
      assert.notEqual(outcome?.code, 'AGENT_REQUIRED', `${row.label}: ${row.why}`);
    } else {
      await assert.rejects(
        () => store.recruitSubAgent({ agentUid: 'u_agency_pg', subAgentName: 'Sub One' }),
        isAgentRequired,
        `${row.label}: ${row.why}`
      );
    }
  }
});

// The third site in this pass: server.js passed `Boolean(summary.user.isAdmin || effectiveUser.isAdmin)`
// as allowUnverifiedAdmin, three lines above the gender filter in the match request. The boolean is
// a mirror of the role there too, and this drives the real route: the same account, unverified, is
// refused when its role is NONE and let through when its role is real.
import { createCallServer } from '../src/server.js';

async function bootMatch() {
  const ledger = new MemoryLedgerStore({});
  await ledger.creditPlayPurchase({
    uid: 'u_unverified',
    packageId: 'pkg_100',
    productId: 'ayer_coins_100',
    coinsCredited: 100,
    priceUsd: 0.99,
    purchaseToken: 'ptok_unverified'
  });
  const { server } = createCallServer({
    env: { LIVEKIT_URL: 'wss://t.local', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's-12345678901234567890' },
    ledger,
    tokenVerifier: async (t) =>
      t === 'tok_unverified' ? { uid: 'u_unverified', name: 'U', email: 'u@huh.app', isAdmin: false } : null
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, token, payload = {}) => {
    const r = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload)
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  return { ledger, post, close: () => new Promise((r) => server.close(r)) };
}

test('the match request lets an unverified account through on its role, not on the boolean', async () => {
  const s = await bootMatch();
  try {
    const user = s.ledger._ensureUserSync({ uid: 'u_unverified' }).user;
    // Verified, so the account gate at server.js:2414 lets it through, but under 18, so the only
    // thing that can put it in the queue is allowUnverifiedAdmin. That is the state this asserts on:
    // an account the gate admits and the engine would refuse on age.
    user.ageYears = 15;
    user.ageVerified = true;

    user.isAdmin = true;
    user.adminRole = 'NONE';
    const refused = await s.post('/api/match/join', 'tok_unverified', { chatType: 'TEXT' });
    assert.equal(refused.status, 403, 'a boolean with no role does not stand in for one');
    assert.equal(refused.body.error, 'AGE_VERIFICATION_REQUIRED', 'the role says no admin, so the engine refuses on age');

    user.adminRole = 'SUPER_ADMIN';
    user.isAdmin = false;
    const allowed = await s.post('/api/match/join', 'tok_unverified', { chatType: 'TEXT' });
    assert.equal(allowed.status, 200, 'the role carries it, with the mirror false');
    assert.equal(allowed.body.status, 'WAITING');
  } finally {
    await s.close();
  }
});
