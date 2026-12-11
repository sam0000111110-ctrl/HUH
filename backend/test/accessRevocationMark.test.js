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
  // target_1 is a real account here: a role edit names an account that exists and no longer mints one.
  ledger._ensureUserSync({ uid: 'target_1', displayName: 'Target', email: 't@huh.app' });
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

// The deletion path, which nothing exercised: a deleted account keeps its profile document as the
// referent reports and payout rows point at, so the mark has to be written there or a token the
// person still holds keeps reading until it expires.
test('a deletion writes the mark too, so a token it still holds is refused on its next snapshot', async () => {
  const srv = await startServer();
  try {
    const res = await fetch(`${srv.baseUrl}/api/account`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer target_tok' }
    });
    assert.equal(res.status, 200, JSON.stringify(await res.clone().json().catch(() => ({}))));

    const mark = srv.writes.find((w) => w.path === 'users/target_1' && w.fields?.accessRevokedReason === 'DELETED');
    assert.ok(mark, 'the surviving profile document carries the DELETED mark');
    assert.equal(typeof mark.fields.accessRevokedAtMs, 'number');
    assert.equal(mark.merge, true, 'a merge, so the status and role the record keeps survive');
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

// The mark is written a minute ahead of this server's clock. The rules compare it with Google's
// auth_time, and a server running behind Google would otherwise leave a token minted just before the
// ban readable - the failure in the security direction. This asserts the arithmetic that makes the
// tolerance real: a token minted 30 seconds before the ban is older than the mark, so it is refused.
test('the mark is written ahead of this clock, so a token minted just before the ban is refused', async () => {
  const srv = await startServer();
  try {
    const before = Date.now();
    const res = await post(srv.baseUrl, '/api/admin/users/target_1/status', { status: 'BANNED', reason: 'abuse' });
    assert.equal(res.status, 200);
    const mark = srv.writes.find((w) => w.path === 'users/target_1');
    assert.ok(mark, 'the ban wrote the mark');
    const mintedJustBefore = before - 30_000;
    assert.ok(
      mark.fields.accessRevokedAtMs > mintedJustBefore,
      `a token minted 30s before the ban (auth_time ${mintedJustBefore}) is older than the mark (${mark.fields.accessRevokedAtMs}), so the rules refuse it`
    );
    assert.ok(
      mark.fields.accessRevokedAtMs >= before + 60_000,
      `the tolerance is at least the minute the deploy note promises (mark ${mark.fields.accessRevokedAtMs}, now ${before})`
    );
  } finally {
    await srv.close();
  }
});
