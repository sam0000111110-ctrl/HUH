import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

// DELETE /api/account when the content sweep fails: is the can-still-sign-in audit row still written?
//
// A regression test, not a discriminating one: the cleanup is written not to throw, so the failure
// path had to be forced through the bridge. It pins that the durable record of the account's Auth
// state does not depend on the sweep that runs beside it.

const UID = 'u_reporter_1';

function bridge({ failContentSweep }) {
  const store = new Map();
  return {
    async listDocuments({ collectionId } = {}) {
      if (failContentSweep) throw new Error(`firestore list failed (503): content sweep down (${collectionId})`);
      return { configured: true, documents: [], nextPageToken: null };
    },
    async deleteDocument() {
      if (failContentSweep) throw new Error('firestore delete failed (503): content sweep down');
      return { configured: true, ok: true };
    },
    async deleteDocumentFields() { return { configured: true, ok: true, existed: true, cleared: [] }; },
    async queryCollectionGroupPaths() {
      if (failContentSweep) throw new Error('collection group query failed (503)');
      return { configured: true, paths: [] };
    },
    async setDocument({ path, fields = {} } = {}) {
      if (failContentSweep && String(path).includes('purge')) throw new Error('purge queue write failed (503)');
      store.set(path, { ...(store.get(path) || {}), ...fields });
      return { configured: true, ok: true };
    },
    async getDocument() { return { exists: false, fields: {} }; },
    async deleteUser() { return { configured: true, ok: true, deleted: true }; },
    async disableAndRevokeUser() { return { configured: true, ok: true }; }
  };
}

async function deleteAccount(failContentSweep) {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  const env = {
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    ANDROID_PACKAGE_NAME: 'com.aistudio.ayer.live'
  };
  const tokenVerifier = async (token) => (token.startsWith('u:') ? { uid: token.slice(2), name: 'x', email: 'x@e.com', isAdmin: false } : null);
  const { server } = createCallServer({
    env, ledger, tokenVerifier,
    firebaseAdminBridge: bridge({ failContentSweep }),
    fetchImpl: async () => new Response('{}', { status: 200 })
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const res = await fetch(`${base}/api/account`, { method: 'DELETE', headers: { Authorization: `Bearer u:${UID}` } });
    const body = await res.json();
    const logs = await ledger.getAuditLogs({ action: 'ACCOUNT_CONTENT_CLEANUP', targetId: UID });
    return { status: res.status, body, logs };
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('the deletion writes its audit row, with the auth state, when the content sweep works', async () => {
  const { status, body, logs } = await deleteAccount(false);
  assert.equal(status, 200);
  assert.ok(body.contentCleanup, 'the sweep returned a result');
  assert.equal(logs.length, 1);
  assert.equal(logs[0].details.auth.signInStillPossible, false, 'the stub bridge deleted the record');
  assert.equal(logs[0].details.auth.authRecordGone, true);
});

test('the audit row carries the auth state even with every bridge call failing', async () => {
  // The cleanup swallows its own failures and returns a result rather than throwing, so
  // body.contentCleanup is not null even here - that is why this is a regression test and not a
  // discriminating one. What it pins is that the auth state is written whatever the sweep returns.
  const { status, body, logs } = await deleteAccount(true);
  assert.equal(status, 200, 'a failing sweep does not fail the deletion');
  assert.ok(body.authDeletion, 'the Auth result is still reported');
  assert.equal(logs.length, 1, 'the one durable record is still written');
  assert.equal(logs[0].details.auth.signInStillPossible, false);
  assert.equal(logs[0].details.auth.authRecordGone, true);
});
