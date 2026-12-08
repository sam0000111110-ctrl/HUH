// Deleting an account has to delete its friend documents, in both accounts.
//
// The app used to sweep users/{uid}/friends itself. Since the rules stopped accepting client
// writes to a friends document, those deletes are refused and the failure is swallowed, so the
// account is reported deleted while the friend documents stay.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { deleteFriendsForDeletedUser } from '../src/friendCleanup.js';

function fakeFirestore({ docs = [], failDeletes = new Set() } = {}) {
  const store = new Map(Object.entries(docs));
  const deleted = [];
  return {
    store,
    deleted,
    async listDocuments({ collectionId, pageToken = null } = {}) {
      const prefix = `${collectionId}/`;
      const children = [...store.keys()]
        .filter((path) => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'))
        .sort();
      // Two documents per page, so paging is exercised by the fixtures.
      const start = pageToken ? Number(pageToken) : 0;
      const page = children.slice(start, start + 2);
      const next = start + 2 < children.length ? String(start + 2) : null;
      return { configured: true, documents: page.map((path) => ({ path, fields: {} })), nextPageToken: next };
    },
    async deleteDocument({ path } = {}) {
      if (failDeletes.has(path)) throw new Error('firestore delete failed (500)');
      deleted.push(path);
      store.delete(path);
      return { configured: true, ok: true };
    },
    async disableAndRevokeUser() {
      return { configured: true, ok: true };
    },
    async deleteUser() {
      return { configured: true, ok: true, deleted: true };
    }
  };
}

test('deletes both copies of every friendship, including past the first page', async () => {
  const bridge = fakeFirestore({
    docs: {
      'users/me/friends/a': {},
      'users/a/friends/me': {},
      'users/me/friends/b': {},
      'users/b/friends/me': {},
      'users/me/friends/c': {},
      'users/c/friends/me': {},
      'users/a/friends/someone_else': {}
    }
  });

  const result = await deleteFriendsForDeletedUser({ adminBridge: bridge, uid: 'me' });

  assert.equal(result.listed, 3);
  assert.equal(result.removedOwnCopies, 3);
  assert.equal(result.removedCounterpartCopies, 3);
  assert.equal(result.errors, 0);
  assert.equal(bridge.store.has('users/me/friends/a'), false);
  assert.equal(bridge.store.has('users/a/friends/me'), false);
  assert.equal(bridge.store.has('users/me/friends/b'), false);
  assert.equal(bridge.store.has('users/b/friends/me'), false);
  assert.equal(bridge.store.has('users/me/friends/c'), false);
  assert.equal(bridge.store.has('users/c/friends/me'), false);
  // Somebody else's friendship is not this deletion's business.
  assert.equal(bridge.store.has('users/a/friends/someone_else'), true);
});

test('a second run is a no-op, so a retried deletion is safe', async () => {
  const bridge = fakeFirestore({
    docs: { 'users/me/friends/a': {}, 'users/a/friends/me': {} }
  });

  const first = await deleteFriendsForDeletedUser({ adminBridge: bridge, uid: 'me' });
  assert.equal(first.removedOwnCopies, 1);
  assert.equal(first.removedCounterpartCopies, 1);

  const second = await deleteFriendsForDeletedUser({ adminBridge: bridge, uid: 'me' });
  assert.deepEqual(second, { listed: 0, removedOwnCopies: 0, removedCounterpartCopies: 0, errors: 0 });
  assert.equal(bridge.deleted.length, 2);
});

test('one failed delete does not stop the rest, and the counterpart copy goes first', async () => {
  const bridge = fakeFirestore({
    docs: {
      'users/me/friends/a': {},
      'users/a/friends/me': {},
      'users/me/friends/b': {},
      'users/b/friends/me': {}
    },
    failDeletes: new Set(['users/a/friends/me'])
  });

  const result = await deleteFriendsForDeletedUser({ adminBridge: bridge, uid: 'me' });

  assert.equal(result.errors, 1);
  assert.equal(result.removedCounterpartCopies, 1);
  assert.equal(result.removedOwnCopies, 2);
  assert.equal(bridge.store.has('users/b/friends/me'), false);
  assert.equal(bridge.store.has('users/me/friends/b'), false);
});

test('an unconfigured bridge is not an error', async () => {
  const result = await deleteFriendsForDeletedUser({ adminBridge: { listDocuments: async () => ({ configured: false, documents: [] }) }, uid: 'me' });
  assert.deepEqual(result, { listed: 0, removedOwnCopies: 0, removedCounterpartCopies: 0, errors: 0 });
  assert.deepEqual(await deleteFriendsForDeletedUser({ adminBridge: null, uid: 'me' }), result);
});

test('DELETE /api/account removes both copies and reports what it removed', async () => {
  const bridge = fakeFirestore({
    docs: {
      'users/reporter_1/friends/friend_x': {},
      'users/friend_x/friends/reporter_1': {},
      'users/friend_x/friends/other_user': {}
    }
  });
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
    const res = await fetch(`${baseUrl}/api/account`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer u:reporter_1' }
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.deleted, true);
    assert.equal(body.friendCleanup.listed, 1);
    assert.equal(body.friendCleanup.removedOwnCopies, 1);
    assert.equal(body.friendCleanup.removedCounterpartCopies, 1);
    assert.equal(bridge.store.has('users/reporter_1/friends/friend_x'), false);
    assert.equal(bridge.store.has('users/friend_x/friends/reporter_1'), false);
    assert.equal(bridge.store.has('users/friend_x/friends/other_user'), true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
