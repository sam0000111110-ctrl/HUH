// The public profile API has to honour the same privacy setting the rules do.
//
// GET /api/users/:uid/public serves a display name, a rank and the gifts an account received, to any
// signed-in account. firestore.rules refuses a PRIVATE_HIDDEN profile to everyone but its owner and
// staff, and the API ignored the field entirely: an account that had chosen "completely hidden" was
// hidden in the app's lists and search and still served by the endpoint the profile screen and the
// gift feed call. Both stores now answer the same question the rules answer, and the route hands them
// the caller's identity and staff role.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { createCallServer } from '../src/server.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

const hidden = async () => {
  const store = new MemoryLedgerStore({});
  await store.ensureUser({ uid: 'hidden_1', displayName: 'Hidden' });
  store.users.get('hidden_1').profileVisibility = 'PRIVATE_HIDDEN';
  await store.ensureUser({ uid: 'public_1', displayName: 'Public' });
  return store;
};

test('a PRIVATE_HIDDEN profile is refused to another signed-in account', async () => {
  const store = await hidden();
  await assert.rejects(
    () => store.getPublicProfile('hidden_1', { viewerUid: 'someone_else' }),
    (err) => err?.code === 'PROFILE_HIDDEN' && err?.statusCode === 403
  );
  // The old call shape - no viewer at all - is the one the route used, and it must not be the way in.
  await assert.rejects(
    () => store.getPublicProfile('hidden_1'),
    (err) => err?.code === 'PROFILE_HIDDEN'
  );
});

test('the owner and staff still read it, which is what the rules allow', async () => {
  const store = await hidden();
  const own = await store.getPublicProfile('hidden_1', { viewerUid: 'hidden_1' });
  assert.equal(own.displayName, 'Hidden', 'the owner reads their own profile');
  const staff = await store.getPublicProfile('hidden_1', { viewerUid: 'mod_1', viewerIsStaff: true });
  assert.equal(staff.displayName, 'Hidden', 'staff read it, as the rules let them');
});

test('a PUBLIC profile is unchanged for everyone', async () => {
  const store = await hidden();
  const other = await store.getPublicProfile('public_1', { viewerUid: 'someone_else' });
  assert.equal(other.displayName, 'Public');
  assert.equal(other.uid, 'public_1');
});

async function startServer() {
  const tokens = {
    viewer_tok: { uid: 'viewer_1', name: 'Viewer', email: 'v@huh.app' },
    mod_tok: { uid: 'admin_mod', name: 'Mod', email: 'm@huh.app' },
    hidden_tok: { uid: 'hidden_1', name: 'Hidden', email: 'h@huh.app' }
  };
  const ledger = new MemoryLedgerStore({});
  seedLedgerAdminRolesSync(ledger, { admin_mod: 'MODERATION_ADMIN' });
  const created = createCallServer({
    env: { LIVEKIT_URL: 'wss://test.livekit.local', LIVEKIT_API_KEY: 'lk', LIVEKIT_API_SECRET: 'lk-test' },
    ledger,
    tokenVerifier: async (token) => tokens[token] || null
  });
  const server = await new Promise((resolve) => {
    created.server.listen(0, '127.0.0.1', () => resolve(created.server));
  });
  return {
    getLedger: created.getLedger,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => server.close(r))
  };
}

const get = async (baseUrl, path, token) => {
  const res = await fetch(`${baseUrl}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  return { status: res.status, json: await res.json().catch(() => ({})) };
};

async function adult(ledger, uid) {
  await ledger.ensureUser({ uid, displayName: uid, email: `${uid}@huh.app` });
  await ledger.submitAgeVerification({
    uid,
    displayName: uid,
    email: `${uid}@huh.app`,
    dob: '1995-03-15',
    acceptedTermsAt: 1000,
    acceptedPrivacyAt: 1000
  });
  await ledger.reviewAgeVerification({ reviewerUid: 'admin_mod', targetUid: uid, decision: 'APPROVED' });
}

test('the route answers a hidden profile to a stranger and serves it to staff', async () => {
  const srv = await startServer();
  try {
    const ledger = await srv.getLedger();
    await adult(ledger, 'viewer_1');
    await adult(ledger, 'hidden_1');
    ledger.users.get('hidden_1').profileVisibility = 'PRIVATE_HIDDEN';

    const refused = await get(srv.baseUrl, '/api/users/hidden_1/public', 'viewer_tok');
    assert.equal(refused.status, 403, JSON.stringify(refused.json));
    assert.equal(refused.json.error, 'PROFILE_HIDDEN');
    assert.equal(refused.json.displayName, undefined, 'and nothing about the profile comes back with it');

    const asStaff = await get(srv.baseUrl, '/api/users/hidden_1/public', 'mod_tok');
    assert.equal(asStaff.status, 200, JSON.stringify(asStaff.json));
    assert.equal(asStaff.json.displayName, 'hidden_1', 'staff read it, as the rules let them');

    const asOwner = await get(srv.baseUrl, '/api/users/hidden_1/public', 'hidden_tok');
    assert.equal(asOwner.status, 200, 'the owner reads their own profile');
    assert.equal(asOwner.json.displayName, 'hidden_1');
  } finally {
    await srv.close();
  }
});
