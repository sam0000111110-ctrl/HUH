// Deleting an account has to delete its Auth record, not just disable it.
//
// A disabled record keeps the address and the phone number, so the person cannot sign up again with
// the identifiers they had, and a token minted before the disable keeps working until it expires.
// The delete is also the one step that can fail on someone else's side, so it is not allowed to
// fail the request: the account is already wiped by then, and the disable-and-revoke stays as the
// fallback so a half finished deletion leaves a locked account rather than an open one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { FirebaseAdminBridge } from '../src/firebaseAdminBridge.js';
import { deleteAuthUserForDeletedAccount } from '../src/accountAuthDeletion.js';

function bridgeReturning(result) {
  const calls = { deleteUser: [], disableAndRevokeUser: [] };
  return {
    calls,
    async deleteUser(args) {
      calls.deleteUser.push(args);
      if (result instanceof Error) throw result;
      return result;
    },
    async disableAndRevokeUser(args) {
      calls.disableAndRevokeUser.push(args);
      return { configured: true, ok: true };
    }
  };
}

test('the Auth record is deleted and no fallback runs', async () => {
  const bridge = bridgeReturning({ configured: true, ok: true, deleted: true });

  const result = await deleteAuthUserForDeletedAccount({ adminBridge: bridge, uid: 'me' });

  assert.equal(result.authRecordGone, true);
  assert.deepEqual(bridge.calls.deleteUser, [{ uid: 'me' }]);
  assert.deepEqual(bridge.calls.disableAndRevokeUser, []);
});

test('a record that is already gone counts as gone, so a retry reads as done', async () => {
  const bridge = bridgeReturning({ configured: true, ok: true, deleted: false, alreadyDeleted: true });

  const result = await deleteAuthUserForDeletedAccount({ adminBridge: bridge, uid: 'me' });

  assert.equal(result.authRecordGone, true);
  assert.equal(result.alreadyDeleted, true);
  assert.deepEqual(bridge.calls.disableAndRevokeUser, []);
});

test('a failed delete does not throw, and the account is disabled and revoked instead', async () => {
  const bridge = bridgeReturning(new Error('Firebase Identity Toolkit delete failed (500): boom'));

  const result = await deleteAuthUserForDeletedAccount({ adminBridge: bridge, uid: 'me' });

  assert.equal(result.authRecordGone, false);
  assert.equal(result.deleted, false);
  assert.match(result.error, /delete failed \(500\)/);
  assert.deepEqual(bridge.calls.disableAndRevokeUser, [{ uid: 'me', disabled: true, revokeTokens: true }]);
  assert.equal(result.fallback.ok, true);
});

test('an unconfigured bridge still asks for the disable, and says the record is not gone', async () => {
  const bridge = bridgeReturning({ configured: false, skipped: true, deleted: false });

  const result = await deleteAuthUserForDeletedAccount({ adminBridge: bridge, uid: 'me' });

  assert.equal(result.authRecordGone, false);
  assert.equal(result.configured, false);
  assert.deepEqual(bridge.calls.disableAndRevokeUser, [{ uid: 'me', disabled: true, revokeTokens: true }]);
});

test('a bridge without the delete falls back instead of failing the route', async () => {
  const calls = [];
  const bridge = {
    async disableAndRevokeUser(args) {
      calls.push(args);
      return { ok: true };
    }
  };

  const result = await deleteAuthUserForDeletedAccount({ adminBridge: bridge, uid: 'me' });

  assert.equal(result.authRecordGone, false);
  assert.equal(result.reason, 'NO_DELETE_SUPPORT');
  assert.deepEqual(calls, [{ uid: 'me', disabled: true, revokeTokens: true }]);
});

test('no uid is refused without touching the bridge', async () => {
  const bridge = bridgeReturning({ configured: true, ok: true, deleted: true });

  assert.deepEqual(await deleteAuthUserForDeletedAccount({ adminBridge: bridge, uid: '' }), {
    authRecordGone: false,
    reason: 'NO_UID'
  });
  assert.deepEqual(bridge.calls.deleteUser, []);
});

// The endpoint itself: identitytoolkit accounts:delete with the uid as localId. The token mint is
// stubbed, everything below it is the code the server runs.
function bridgeWithFetch(fetchImpl) {
  const bridge = new FirebaseAdminBridge({ env: {}, fetchImpl });
  bridge._resolveServiceAccount = () => ({ client_email: 'sa@example.test', private_key: 'k' });
  bridge._resolveProjectId = () => 'demo-proj';
  bridge._getAccessToken = async () => 'token-123';
  return bridge;
}

test('deleteUser posts the uid to accounts:delete', async () => {
  const seen = [];
  const bridge = bridgeWithFetch(async (url, init) => {
    seen.push({ url, method: init.method, body: JSON.parse(init.body), auth: init.headers.Authorization });
    return new Response('{}', { status: 200 });
  });

  const result = await bridge.deleteUser({ uid: 'abc123' });

  assert.deepEqual(result, { configured: true, ok: true, deleted: true });
  assert.equal(seen.length, 1);
  assert.equal(
    seen[0].url,
    'https://identitytoolkit.googleapis.com/v1/projects/demo-proj/accounts:delete'
  );
  assert.equal(seen[0].method, 'POST');
  assert.deepEqual(seen[0].body, { localId: 'abc123' });
  assert.equal(seen[0].auth, 'Bearer token-123');
});

test('a user the endpoint does not know is already deleted, not a failure', async () => {
  const bridge = bridgeWithFetch(
    async () => new Response('{"error":{"message":"USER_NOT_FOUND"}}', { status: 400 })
  );

  const result = await bridge.deleteUser({ uid: 'gone' });

  assert.equal(result.alreadyDeleted, true);
  assert.equal(result.deleted, false);
});

test('any other refusal from the endpoint throws, so the caller can fall back', async () => {
  const bridge = bridgeWithFetch(async () => new Response('{"error":{"message":"INTERNAL"}}', { status: 500 }));

  await assert.rejects(() => bridge.deleteUser({ uid: 'me' }), /accounts:delete|delete failed \(500\)/);
});

test('the custom transport sees accounts:delete with the same payload', async () => {
  const seen = [];
  const bridge = new FirebaseAdminBridge({
    env: {},
    fetchImpl: async () => new Response('{}', { status: 200 }),
    customTransport: async (action, payload) => {
      seen.push({ action, payload });
      return { configured: true, ok: true, deleted: true };
    }
  });

  const result = await bridge.deleteUser({ uid: 'me' });

  assert.equal(result.deleted, true);
  assert.deepEqual(seen, [{ action: 'accounts:delete', payload: { localId: 'me' } }]);
});

// The route: a failed Auth delete must not stop the local data and the Firestore cleanup, and the
// response has to say which of the two happened.
function fakeFirestore({ docs = [], deleteUserThrows = false } = {}) {
  const store = new Map(docs.map((path) => [path, {}]));
  const calls = { deleteUser: [], disableAndRevokeUser: [] };
  return {
    store,
    calls,
    async listDocuments({ collectionId, pageToken = null } = {}) {
      const prefix = `${collectionId}/`;
      const children = [...store.keys()]
        .filter((path) => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'))
        .sort();
      const start = pageToken ? Number(pageToken) : 0;
      const page = children.slice(start, start + 50);
      const next = start + 50 < children.length ? String(start + 50) : null;
      return { configured: true, documents: page.map((path) => ({ path, fields: {} })), nextPageToken: next };
    },
    async deleteDocument({ path } = {}) {
      store.delete(path);
      return { configured: true, ok: true };
    },
    async deleteDocumentFields({ path, fieldPaths = [] } = {}) {
      const existing = { ...(store.get(path) || {}) };
      const cleared = [];
      for (const field of fieldPaths) {
        if (field in existing) {
          delete existing[field];
          cleared.push(field);
        }
      }
      store.set(path, existing);
      return { configured: true, ok: true, existed: true, cleared };
    },
    async setDocument({ path, fields = {}, merge = true } = {}) {
      const existing = merge ? { ...(store.get(path) || {}) } : {};
      store.set(path, { ...existing, ...fields });
      return { configured: true, ok: true };
    },
    async deleteUser({ uid } = {}) {
      calls.deleteUser.push(uid);
      if (deleteUserThrows) throw new Error('Firebase Identity Toolkit delete failed (500): boom');
      return { configured: true, ok: true, deleted: true };
    },
    async disableAndRevokeUser(args) {
      calls.disableAndRevokeUser.push(args);
      return { configured: true, ok: true };
    }
  };
}

async function withServer(bridge, run) {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  const env = {
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    ANDROID_PACKAGE_NAME: 'com.aistudio.ayer.live'
  };
  const tokenVerifier = async (token) => {
    if (!token.startsWith('u:')) return null;
    const uid = token.slice(2);
    return { uid, name: uid, email: `${uid}@example.com`, isAdmin: false };
  };
  const { server } = createCallServer({
    env,
    ledger,
    tokenVerifier,
    firebaseAdminBridge: bridge,
    fetchImpl: async () => new Response('{}', { status: 200 })
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    return await run(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('DELETE /api/account deletes the Auth record and reports it', async () => {
  const bridge = fakeFirestore({ docs: ['users/reporter_1/private_settings/identity'] });

  await withServer(bridge, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/account`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer u:reporter_1' }
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.deleted, true);
    assert.equal(body.authDeletion.authRecordGone, true);
    assert.deepEqual(bridge.calls.deleteUser, ['reporter_1']);
    assert.deepEqual(bridge.calls.disableAndRevokeUser, []);
  });
});

test('a failed Auth delete still runs the cleanup and the route still answers 200', async () => {
  const bridge = fakeFirestore({
    docs: ['users/reporter_1/private_settings/identity', 'age_verifications/reporter_1'],
    deleteUserThrows: true
  });

  await withServer(bridge, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/account`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer u:reporter_1' }
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.deleted, true);
    assert.equal(body.authDeletion.authRecordGone, false);
    assert.match(body.authDeletion.error, /delete failed \(500\)/);
    // The account is left locked, never open.
    assert.deepEqual(bridge.calls.disableAndRevokeUser, [
      { uid: 'reporter_1', disabled: true, revokeTokens: true }
    ]);
    // And the rest of the deletion happened anyway.
    assert.equal(body.accountDocuments.removedDocuments, 1);
    assert.equal(body.accountDocuments.removedTopLevelDocuments, 1);
    assert.equal(bridge.store.has('users/reporter_1/private_settings/identity'), false);
    assert.equal(bridge.store.has('age_verifications/reporter_1'), false);
  });
});
