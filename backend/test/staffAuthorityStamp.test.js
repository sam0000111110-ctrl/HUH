// A role change has to reach the token already in the caller's pocket.
//
// The backend already rewrites the role claim and revokes the account's refresh tokens when a role
// changes, but an ID token lives an hour and keeps the role it was minted with - so a demoted
// moderator stayed staff in firestore.rules for up to an hour, with the update on any user document
// among the call sites. firestore.rules now refuses a token minted before the change, and this is the
// half that records when the change happened: staff_authority/{uid}, written with the Admin service
// account, so the account it applies to cannot write it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

function startServer({ failStamp = false } = {}) {
  const writes = [];
  const claims = [];
  const adminBridge = {
    setDocument: async (args) => {
      writes.push(args);
      if (failStamp && String(args.path || '').startsWith('staff_authority/')) {
        throw new Error('firestore unavailable');
      }
      return { configured: true, ok: true };
    },
    deleteDocumentFields: async () => ({ configured: true, ok: true }),
    syncUserClaims: async (args) => {
      claims.push(args);
      return { configured: true, ok: true };
    },
    disableAndRevokeUser: async () => ({ configured: true, ok: true })
  };
  const tokens = {
    admin_tok: { uid: 'admin_1', name: 'Admin', email: 'a@huh.app' },
    target_tok: { uid: 'target_1', name: 'Target', email: 't@huh.app' }
  };
  const ledger = new MemoryLedgerStore({});
  seedLedgerAdminRolesSync(ledger, { admin_1: 'SUPER_ADMIN' });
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
      claims,
      close: () => new Promise((r) => server.close(r))
    }));
  });
}

const post = async (baseUrl, path, body) => {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer admin_tok' },
    body: JSON.stringify(body)
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
};

test('granting a role stamps the moment of the change where the rules read it', async () => {
  const srv = await startServer();
  try {
    const res = await post(srv.baseUrl, '/api/admin/users/target_1/roles', { adminRole: 'MODERATION_ADMIN' });
    assert.equal(res.status, 200, JSON.stringify(res.json));

    const stamp = srv.writes.find((w) => w.path === 'staff_authority/target_1');
    assert.ok(stamp, 'the role change is stamped in staff_authority/target_1');
    assert.equal(typeof stamp.fields.changedAtMs, 'number');
    assert.ok(stamp.fields.changedAtMs > 0, 'the stamp is a real instant, not a placeholder');
    assert.equal(stamp.fields.adminRole, 'MODERATION_ADMIN', 'and says what the role became');
    assert.equal(stamp.merge, true, 'a merge, so a second change updates the one field');
    assert.deepEqual(res.json.staffAuthorityStamp, { ok: true }, 'and the admin response carries the outcome');
    // The claim write is the other half, and it carries the same instant: the next token says what the
    // role is and when it became that, and the rules compare that copy with the stamp.
    assert.deepEqual(
      srv.claims.map((c) => ({ uid: c.uid, adminRole: c.adminRole, adminRoleChangedAtMs: c.adminRoleChangedAtMs })),
      [{ uid: 'target_1', adminRole: 'MODERATION_ADMIN', adminRoleChangedAtMs: stamp.fields.changedAtMs }],
      'one instant, written to the claim and to the stamp'
    );
  } finally {
    await srv.close();
  }
});

test('a demotion stamps it too, with the role it became', async () => {
  const srv = await startServer();
  try {
    const res = await post(srv.baseUrl, '/api/admin/users/target_1/roles', { adminRole: 'NONE' });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const stamp = srv.writes.find((w) => w.path === 'staff_authority/target_1');
    assert.ok(stamp, 'the demotion is stamped');
    assert.equal(stamp.fields.adminRole, 'NONE');
    assert.equal(typeof stamp.fields.changedAtMs, 'number');
    assert.equal(
      srv.claims[0]?.adminRoleChangedAtMs,
      stamp.fields.changedAtMs,
      'and the claim it writes carries the same instant, so the next token is not refused'
    );
  } finally {
    await srv.close();
  }
});

test('an edit that does not touch the role does not stamp', async () => {
  const srv = await startServer();
  try {
    const res = await post(srv.baseUrl, '/api/admin/users/target_1/roles', { hostCommissionPercent: 40 });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(
      srv.writes.filter((w) => String(w.path || '').startsWith('staff_authority/')),
      [],
      'a commission edit is not a role change, and must not cost the target their current token'
    );
    assert.deepEqual(res.json.staffAuthorityStamp, null);
  } finally {
    await srv.close();
  }
});

test('a stamp that cannot be written does not fail the role change, and the response says so', async () => {
  const srv = await startServer({ failStamp: true });
  try {
    const res = await post(srv.baseUrl, '/api/admin/users/target_1/roles', { adminRole: 'FINANCE_ADMIN' });
    assert.equal(res.status, 200, 'the role change itself stands');
    assert.equal(res.json.user.adminRole, 'FINANCE_ADMIN');
    assert.equal(res.json.staffAuthorityStamp.ok, false, 'the failure is reported, not swallowed');
    assert.match(String(res.json.staffAuthorityStamp.reason), /firestore unavailable/);
  } finally {
    await srv.close();
  }
});
