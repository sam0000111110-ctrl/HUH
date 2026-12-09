// What does the pending-revoke retry write for an account that has been deleted?
//
// The retry at server.js runs before assertAccountActive. It used to pass the ledger's status,
// which is ACTIVE, SUSPENDED or BANNED - the ledger's column cannot hold DELETED - so a deletion
// whose Firestore write failed was repaired on the account's next request with the ledger's word,
// not the deletion's, and the document stopped saying the account was deleted.
//
// The second reader wrote this probe against ed60b422, where it asserted that repair. It is kept
// here with the same fixtures and case name, asserting the repair now carries DELETED.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

function startServer() {
  const writes = [];
  const adminBridge = {
    setDocument: async (args) => { writes.push(args); return { configured: true, ok: true }; },
    deleteDocumentFields: async () => ({ configured: true, ok: true, cleared: [] }),
    getDocument: async () => ({ configured: true, exists: true, fields: {} }),
    syncUserClaims: async () => ({ configured: true, ok: true }),
    disableAndRevokeUser: async () => ({ configured: true, ok: true }),
    deleteUser: async () => ({ configured: true, ok: true })
  };
  const tokens = {
    admin_tok: { uid: 'admin_1', name: 'Admin', email: 'a@huh.app', adminRole: 'SUPER_ADMIN' },
    target_tok: { uid: 'target_1', name: 'Target', email: 't@huh.app' }
  };
  const ledger = new MemoryLedgerStore({});
  seedLedgerAdminRolesSync(ledger, { admin_1: 'SUPER_ADMIN' });
  const created = createCallServer({
    env: { LIVEKIT_URL: 'wss://test.livekit.local', LIVEKIT_API_KEY: 'lk', LIVEKIT_API_SECRET: 'lk-test' },
    ledger,
    tokenVerifier: async (token) => tokens[token] || null,
    firebaseAdminBridge: adminBridge
  });
  return new Promise((resolve) => {
    created.server.listen(0, '127.0.0.1', () => resolve({
      baseUrl: `http://127.0.0.1:${created.server.address().port}`,
      writes,
      getLedger: created.getLedger,
      close: () => new Promise((r) => created.server.close(r))
    }));
  });
}

const statusWrites = (writes) => writes.filter((w) => w.path === 'users/target_1' && w.fields && 'status' in w.fields);

test('deletion writes DELETED, and the pending retry repairs it to DELETED rather than the ledger status', async () => {
  const srv = await startServer();
  try {
    await fetch(`${srv.baseUrl}/api/auth/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer target_tok' },
      body: JSON.stringify({ displayName: 'Target' })
    });

    const deleted = await fetch(`${srv.baseUrl}/api/account`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer target_tok' }
    });
    assert.ok([200, 202].includes(deleted.status), `deletion answered ${deleted.status}`);
    assert.deepEqual(statusWrites(srv.writes).map((w) => w.fields.status), ['DELETED'], 'deletion states DELETED');

    // The shape of a deletion whose Firestore write failed: the row owes a retry.
    const ledger = await srv.getLedger();
    await ledger.markAccessRevokePending({ uid: 'target_1', atMs: Date.now() });
    srv.writes.length = 0;

    // The account's own next request. The gate refuses it, but the retry runs first.
    const next = await fetch(`${srv.baseUrl}/api/auth/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer target_tok' },
      body: JSON.stringify({ displayName: 'Target' })
    });
    assert.equal(next.status, 403, 'the deleted account is refused');

    const written = statusWrites(srv.writes).map((w) => w.fields.status);
    assert.deepEqual(written, ['DELETED'], 'and the repair states DELETED on the deleted account, not ACTIVE');
  } finally {
    await srv.close();
  }
});
