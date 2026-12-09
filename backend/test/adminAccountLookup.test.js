// H48: the confirmation step had no identity line.
//
// A ban and a role change are both aimed by a uid the operator types. Nothing in the app could
// tell that operator whose account that uid is, so a suspension aimed at the wrong person looked
// exactly like the right one. A shipped the confirmation dialog without the line rather than
// invent one client-side; this is the route it needs.
//
// Shape: GET /api/admin/users/:uid -> { account: { uid, displayName, status, isHost, agencyName } }
// Gated on USER_STATUS, the permission that already guards the ban this confirmation sits under,
// and nothing wider: an agency manager holds AGENCY_ROLES_WRITE, and reading a display name for
// any uid on the platform with it is the scoped-authority-reads-everything shape #462 closed.
// Unknown uid is a 404, not an empty object, and the lookup never creates the account it was
// asked about. No email, no phone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore, PostgresLedgerStore } from '../src/ledgerStore.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

const BANK_KEY = 'b'.repeat(64);

function startServer() {
  const ledger = new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: BANK_KEY } });
  // The gate reads the admin role from the ledger, so the fixture puts it there: a claim on a
  // token is a mirror of this, not the source of it.
  seedLedgerAdminRolesSync(ledger, {
    mod_1: 'MODERATION_ADMIN',
    agency_1: 'AGENCY_MANAGER',
    fin_1: 'FINANCE_ADMIN'
  });
  const env = {
    NODE_ENV: 'test',
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    BANK_ENCRYPTION_KEY: BANK_KEY
  };
  const tokens = {
    'session:mod': { uid: 'mod_1', name: 'Mod', email: 'mod@huh.app', isAdmin: true, adminRole: 'MODERATION_ADMIN' },
    'session:agency': { uid: 'agency_1', name: 'Agency', email: 'agency@huh.app', isAdmin: true, adminRole: 'AGENCY_MANAGER' },
    'session:finance': { uid: 'fin_1', name: 'Finance', email: 'fin@huh.app', isAdmin: true, adminRole: 'FINANCE_ADMIN' },
    'session:plain': { uid: 'plain_1', name: 'Plain', email: 'plain@huh.app', isAdmin: false, adminRole: 'NONE' }
  };
  const tokenVerifier = async (token) => tokens[token] || null;
  const { server } = createCallServer({ env, ledger, tokenVerifier });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, ledger, url: `http://127.0.0.1:${server.address().port}` })));
}

async function getAccount(url, token, uid) {
  const res = await fetch(`${url}/api/admin/users/${encodeURIComponent(uid)}`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  return { status: res.status, cacheControl: res.headers.get('cache-control'), json: await res.json().catch(() => null) };
}

test('H48: the lookup returns the identity line and nothing more', async () => {
  const { server, ledger, url } = await startServer();
  try {
    await ledger.ensureUser({ uid: 'host_7', displayName: 'سارة' });
    await ledger.adminSetUserRolesAndCommission({
      reviewerUid: 'super_x',
      reviewerAdminRole: 'SUPER_ADMIN',
      targetUid: 'host_7',
      isHost: true,
      agencyName: 'وكالة النيل'
    });
    const res = await getAccount(url, 'session:mod', 'host_7');
    assert.equal(res.status, 200, `expected 200, got ${res.status} ${JSON.stringify(res.json)}`);
    assert.deepEqual(res.json.account, {
      uid: 'host_7',
      displayName: 'سارة',
      status: 'ACTIVE',
      isHost: true,
      agencyName: 'وكالة النيل'
    });
    assert.equal(res.cacheControl, 'no-store', 'an operator lookup must not be cached');
  } finally {
    server.close();
  }
});

test('H48: an unknown uid is a 404, and the lookup does not create the account', async () => {
  const { server, ledger, url } = await startServer();
  try {
    const res = await getAccount(url, 'session:mod', 'ghost_1');
    assert.equal(res.status, 404, `expected 404, got ${res.status} ${JSON.stringify(res.json)}`);
    assert.equal(res.json.error, 'USER_NOT_FOUND');
    assert.equal(ledger.users.has('ghost_1'), false, 'a lookup must not fabricate the account it was asked about');
  } finally {
    server.close();
  }
});

test('H48: a role that cannot aim an account cannot read one', async () => {
  const { server, ledger, url } = await startServer();
  try {
    await ledger.ensureUser({ uid: 'someone_1', displayName: 'Someone' });
    const finance = await getAccount(url, 'session:finance', 'someone_1');
    assert.equal(finance.status, 403, `finance must not read an account, got ${finance.status} ${JSON.stringify(finance.json)}`);
    assert.equal(finance.json.account, undefined);
    // An agency manager can write roles, and could still not read a name with it: the write
    // permission is scoped to its own book, and this read is not scoped at all.
    const agency = await getAccount(url, 'session:agency', 'someone_1');
    assert.equal(agency.status, 403, `an agency manager must not read an account, got ${agency.status} ${JSON.stringify(agency.json)}`);
    assert.equal(agency.json.account, undefined);
    const plain = await getAccount(url, 'session:plain', 'someone_1');
    assert.equal(plain.status, 403, `a non-admin must not read an account, got ${plain.status}`);
  } finally {
    server.close();
  }
});

test('H48: the operator who can ban is the operator who can confirm the account', async () => {
  const { server, ledger, url } = await startServer();
  try {
    await ledger.ensureUser({ uid: 'agent_9', displayName: 'Agent Nine' });
    const mod = await getAccount(url, 'session:mod', 'agent_9');
    assert.equal(mod.status, 200, `USER_STATUS holder must read the line, got ${mod.status} ${JSON.stringify(mod.json)}`);
    assert.equal(mod.json.account.uid, 'agent_9');
  } finally {
    server.close();
  }
});

test('H48: both stores answer the same question the same way', async () => {
  const ledger = new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: BANK_KEY } });
  assert.equal(typeof PostgresLedgerStore.prototype.getAdminAccountSummary, 'function', 'the postgres store must implement the lookup');
  await ledger.ensureUser({ uid: 'known_1', displayName: 'Known' });
  const found = await ledger.getAdminAccountSummary('known_1');
  assert.deepEqual(found, { uid: 'known_1', displayName: 'Known', status: 'ACTIVE', isHost: false, agencyName: null });
  assert.equal(await ledger.getAdminAccountSummary('nobody_1'), null);
  assert.equal(ledger.users.has('nobody_1'), false);
});
