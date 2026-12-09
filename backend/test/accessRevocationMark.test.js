// A ban has to reach a chat listener that is already open. The token claim cannot do it: rules are
// evaluated when a listener opens, so the banned user keeps receiving until the client reconnects.
// The rules compare `accessRevokedAtMs` on the user document with the token's own auth_time, and this
// is the half that writes that field - with the Admin service account, so the account it applies to
// cannot clear it, and through the same function both status paths already call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';

import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';
function startServer() {
  const writes = [];
  const clears = [];
  const adminBridge = {
    setDocument: async (args) => {
      writes.push(args);
      return { configured: true, ok: true };
    },
    deleteDocumentFields: async (args) => {
      clears.push(args);
      return { configured: true, ok: true };
    },
    syncUserClaims: async () => ({ configured: true, ok: true }),
    disableAndRevokeUser: async () => ({ configured: true, ok: true })
  };
  const tokens = {
    admin_tok: { uid: 'admin_1', name: 'Admin', email: 'a@huh.app', adminRole: 'SUPER_ADMIN' },
    target_tok: { uid: 'target_1', name: 'Target', email: 't@huh.app' }
  };
  const ledger = new MemoryLedgerStore({});
  // Authority lives in the ledger, so the fixture puts the admin role there rather than on the token.
  seedLedgerAdminRolesSync(ledger, { admin_1: 'SUPER_ADMIN' });
  const created = createCallServer({
    env: { LIVEKIT_URL: 'wss://test.livekit.local', LIVEKIT_API_KEY: 'lk', LIVEKIT_API_SECRET: 'lk-test' },
    ledger,
    tokenVerifier: async (token) => tokens[token] || null,
    firebaseAdminBridge: adminBridge
  });
  const { server } = created;
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      baseUrl: `http://127.0.0.1:${server.address().port}`,
      writes,
      clears,
      getLedger: created.getLedger,
      close: () => new Promise((r) => server.close(r))
    }));
  });
}

const post = (baseUrl, path, body) => fetch(`${baseUrl}${path}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer admin_tok' },
  body: JSON.stringify(body)
});

test('a ban writes the revocation mark the Firestore rules read', async () => {
  const srv = await startServer();
  try {
    const res = await post(srv.baseUrl, '/api/admin/users/target_1/status', { status: 'BANNED', reason: 'abuse' });
    assert.equal(res.status, 200, JSON.stringify(await res.clone().json().catch(() => ({}))));

    const mark = srv.writes.find((w) => w.path === 'users/target_1');
    assert.ok(mark, 'the user document is written with the revocation mark');
    assert.equal(typeof mark.fields.accessRevokedAtMs, 'number');
    assert.equal(mark.fields.accessRevokedReason, 'BANNED');
    assert.equal(mark.merge, true, 'a merge, so the rest of the profile survives');
  } finally {
    await srv.close();
  }
});

test('a suspension writes it too, and re-activation clears it', async () => {
  const srv = await startServer();
  try {
    await post(srv.baseUrl, '/api/admin/users/target_1/status', { status: 'SUSPENDED', reason: 'review' });
    const suspended = srv.writes.find((w) => w.path === 'users/target_1');
    assert.equal(suspended.fields.accessRevokedReason, 'SUSPENDED');

    const res = await post(srv.baseUrl, '/api/admin/users/target_1/status', { status: 'ACTIVE' });
    assert.equal(res.status, 200);
    const cleared = srv.clears.find((c) => c.path === 'users/target_1');
    assert.ok(cleared, 're-activation removes the mark so a stale ban cannot linger');
    assert.deepEqual(cleared.fieldPaths, ['accessRevokedAtMs', 'accessRevokedReason']);
  } finally {
    await srv.close();
  }
});

// The two claims writes that carry no status. Both used to reach markAccessRevoked with an empty
// status, which deleted the mark: an admin approving a verification or editing a role for a banned
// account erased the one field that stops a pre-ban token reading on.
test('an admin role edit does not clear the revocation mark', async () => {
  const srv = await startServer();
  try {
    const res = await post(srv.baseUrl, '/api/admin/users/target_1/roles', { isAdmin: true, adminRole: 'MODERATION_ADMIN' });
    assert.equal(res.status, 200, JSON.stringify(await res.clone().json().catch(() => ({}))));
    const cleared = srv.clears.filter((c) => c.path === 'users/target_1');
    assert.deepEqual(cleared, [], 'a claims write with no status must leave the mark alone');
  } finally {
    await srv.close();
  }
});

test('approving an age verification does not clear the revocation mark', async () => {
  const srv = await startServer();
  try {
    const ledger = await srv.getLedger();
    await ledger.submitAgeVerification({
      uid: 'target_1',
      displayName: 'Target',
      email: 't@huh.app',
      dob: '1995-05-12',
      acceptedTermsAt: 1,
      acceptedPrivacyAt: 1
    });
    const res = await post(srv.baseUrl, '/api/admin/age-verifications/target_1/review', { decision: 'APPROVED' });
    assert.equal(res.status, 200, JSON.stringify(await res.clone().json().catch(() => ({}))));
    const cleared = srv.clears.filter((c) => c.path === 'users/target_1');
    assert.deepEqual(cleared, [], 'the review writes a claim, not a reactivation');
  } finally {
    await srv.close();
  }
});

// The deletion path is the third caller of the same helper and had no test of its own. The profile
// document survives a deletion (every report and payout row points at it), so the mark is what stops
// a token the account still holds from reading its private chats until that token expires.
test('a deletion writes the mark, so a token the account still holds is refused', async () => {
  const srv = await startServer();
  try {
    const res = await fetch(`${srv.baseUrl}/api/account`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer target_tok' }
    });
    assert.equal(res.status, 200, JSON.stringify(await res.clone().json().catch(() => ({}))));
    const mark = srv.writes.find((w) => w.path === 'users/target_1' && w.fields?.accessRevokedReason === 'DELETED');
    assert.ok(mark, 'the deletion writes accessRevokedAtMs and accessRevokedReason on the surviving profile');
    assert.equal(typeof mark.fields.accessRevokedAtMs, 'number', 'the rules compare this number with the token auth_time');
    assert.equal(mark.merge, true, 'a merge, so the profile the reports point at survives');
  } finally {
    await srv.close();
  }
});
