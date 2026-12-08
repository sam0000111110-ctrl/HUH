// The rest of the app's account-deletion sweep, server-side.
//
// private_settings (identity: email and date of birth), blocks, badges, activity and the
// age_verifications/{uid} document used to be deleted by the app after it called
// DELETE /api/account. The server disables the account and revokes its tokens before returning, so
// that sweep runs from a disabled account, every write in it is refused, and the refusals are
// swallowed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import {
  deleteAccountScopedDocuments,
  ACCOUNT_SCOPED_SUBCOLLECTIONS
} from '../src/accountDocuments.js';

function fakeFirestore({ docs = [], failDeletes = new Set() } = {}) {
  const store = new Map(docs.map((path) => [path, {}]));
  const deleted = [];
  return {
    store,
    deleted,
    async listDocuments({ collectionId, pageToken = null } = {}) {
      const prefix = `${collectionId}/`;
      const children = [...store.keys()]
        .filter((path) => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'))
        .sort();
      // Two per page, so paging is exercised even by small fixtures, and the token is a cursor on
      // the last document name the way Firestore's is - deleting documents already read must not
      // skip the ones after it.
      const from = pageToken ? children.findIndex((path) => path > pageToken) : 0;
      const start = from === -1 ? children.length : from;
      const page = children.slice(start, start + 2);
      const nextPageToken = start + 2 < children.length ? page[page.length - 1] : null;
      return { configured: true, documents: page.map((path) => ({ path, fields: {} })), nextPageToken };
    },
    async deleteDocument({ path } = {}) {
      if (failDeletes.has(path)) throw new Error('firestore delete failed (500)');
      // Firestore answers 404 for a document that is already gone, and the bridge reports that as
      // existed:false rather than an error. A retried deletion has to look like that.
      if (!store.has(path)) return { configured: true, ok: true, existed: false };
      deleted.push(path);
      store.delete(path);
      return { configured: true, ok: true, existed: true };
    },
    async disableAndRevokeUser() {
      return { configured: true, ok: true };
    },
    async deleteUser() {
      return { configured: true, ok: true, deleted: true };
    }
  };
}

test('every account-scoped document goes, including past the first page', async () => {
  const bridge = fakeFirestore({
    docs: [
      'users/me/private_settings/identity',
      'users/me/private_settings/notifications',
      'users/me/private_settings/preferences',
      'users/me/blocks/a',
      'users/me/blocks/b',
      'users/me/badges/first_broadcast',
      'users/me/activity/2026-12-01',
      'age_verifications/me',
      // Somebody else's, in every one of those places.
      'users/them/private_settings/identity',
      'users/them/blocks/me',
      'users/them/badges/first_broadcast',
      'users/them/activity/2026-12-01',
      'age_verifications/them'
    ]
  });

  const result = await deleteAccountScopedDocuments({ adminBridge: bridge, uid: 'me' });

  assert.equal(result.removedDocuments, 7);
  assert.equal(result.removedTopLevelDocuments, 1);
  assert.equal(result.errors, 0);
  assert.equal(result.subcollections.private_settings.removed, 3);
  assert.equal(result.subcollections.blocks.removed, 2);
  assert.equal(result.subcollections.badges.removed, 1);
  assert.equal(result.subcollections.activity.removed, 1);

  for (const path of [
    'users/me/private_settings/identity',
    'users/me/private_settings/notifications',
    'users/me/private_settings/preferences',
    'users/me/blocks/a',
    'users/me/blocks/b',
    'users/me/badges/first_broadcast',
    'users/me/activity/2026-12-01',
    'age_verifications/me'
  ]) {
    assert.equal(bridge.store.has(path), false, `${path} survived`);
  }
  for (const path of [
    'users/them/private_settings/identity',
    'users/them/blocks/me',
    'users/them/badges/first_broadcast',
    'users/them/activity/2026-12-01',
    'age_verifications/them'
  ]) {
    assert.equal(bridge.store.has(path), true, `${path} was removed`);
  }
});

test('a second run removes nothing, so a retried deletion is safe', async () => {
  const bridge = fakeFirestore({
    docs: ['users/me/private_settings/identity', 'users/me/blocks/a', 'age_verifications/me']
  });

  const first = await deleteAccountScopedDocuments({ adminBridge: bridge, uid: 'me' });
  assert.equal(first.removedDocuments, 2);
  assert.equal(first.removedTopLevelDocuments, 1);

  const second = await deleteAccountScopedDocuments({ adminBridge: bridge, uid: 'me' });
  assert.equal(second.removedDocuments, 0);
  assert.equal(second.removedTopLevelDocuments, 0);
  assert.equal(second.errors, 0);
  assert.equal(bridge.deleted.length, 3);
});

test('one failed delete is counted and the rest still go', async () => {
  const bridge = fakeFirestore({
    docs: ['users/me/private_settings/identity', 'users/me/blocks/a', 'users/me/blocks/b'],
    failDeletes: new Set(['users/me/blocks/a'])
  });

  const result = await deleteAccountScopedDocuments({ adminBridge: bridge, uid: 'me' });

  assert.equal(result.errors, 1);
  assert.equal(result.removedDocuments, 2);
  assert.equal(bridge.store.has('users/me/blocks/b'), false);
  assert.equal(bridge.store.has('users/me/private_settings/identity'), false);
});

test('no bridge is zero counts, not a throw', async () => {
  const zero = {
    subcollections: {},
    removedDocuments: 0,
    removedTopLevelDocuments: 0,
    errors: 0
  };
  assert.deepEqual(await deleteAccountScopedDocuments({ adminBridge: null, uid: 'me' }), zero);
  assert.deepEqual(
    await deleteAccountScopedDocuments({ adminBridge: { listDocuments: async () => ({ configured: false, documents: [] }) }, uid: 'me' }),
    zero
  );
});

test('the sweep covers the four subcollections the app used to delete', async () => {
  assert.deepEqual([...ACCOUNT_SCOPED_SUBCOLLECTIONS], ['private_settings', 'blocks', 'badges', 'activity']);
});

test('DELETE /api/account removes them and reports what it removed', async () => {
  const bridge = fakeFirestore({
    docs: [
      'users/reporter_1/private_settings/identity',
      'users/reporter_1/blocks/troll',
      'users/reporter_1/badges/first_broadcast',
      'users/reporter_1/activity/2026-12-01',
      'age_verifications/reporter_1',
      'users/troll/private_settings/identity'
    ]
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
    assert.equal(body.accountDocuments.removedDocuments, 4);
    assert.equal(body.accountDocuments.removedTopLevelDocuments, 1);
    assert.equal(bridge.store.has('users/reporter_1/private_settings/identity'), false);
    assert.equal(bridge.store.has('users/reporter_1/blocks/troll'), false);
    assert.equal(bridge.store.has('users/reporter_1/badges/first_broadcast'), false);
    assert.equal(bridge.store.has('users/reporter_1/activity/2026-12-01'), false);
    assert.equal(bridge.store.has('age_verifications/reporter_1'), false);
    assert.equal(bridge.store.has('users/troll/private_settings/identity'), true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
