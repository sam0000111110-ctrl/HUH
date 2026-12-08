import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';

process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const SELLER = 'uidSeller1';
const BUCKET_URL = 'https://firebasestorage.googleapis.com/v0/b/huh-test.appspot.com/o/';

test('deleting the account removes the seller gated inventory but keeps nothing billable behind', async () => {
  const env = {
    LIVEKIT_URL: 'wss://test.livekit.local',
    LIVEKIT_API_KEY: 'lk_test_key',
    LIVEKIT_API_SECRET: 'lk-test',
    PAID_MEDIA_ENABLED: 'true'
  };
  const deletedDocs = [];
  const gcsDeletes = [];
  const docs = new Map(Object.entries({
    'private_chats/c1/protected/m1': {
      senderId: SELLER,
      mediaUri: `${BUCKET_URL}paid_media%2Fc1%2F${SELLER}%2Fm1_t4.jpg?alt=media&token=t`,
      mediaStoragePath: `paid_media/c1/${SELLER}/m1_t4.jpg`,
      mediaTierPaths: [1, 2, 3, 4].map((k) => `paid_media/c1/${SELLER}/m1_t${k}.jpg`)
    },
    'private_chats/c2/protected/m2': {
      senderId: SELLER,
      mediaUri: `${BUCKET_URL}paid_media%2Fc2%2F${SELLER}%2Fm2.jpg?alt=media&token=t`,
      mediaStoragePath: `paid_media/c2/${SELLER}/m2.jpg`
    },
    // Another seller's doc: the query would not return it, and cleanup must not touch it.
    'private_chats/c3/protected/m3': { senderId: 'uidSomeoneElse', mediaStoragePath: 'paid_media/c3/uidSomeoneElse/m3.jpg' }
  }));
  const adminBridge = {
    getProjectId: () => 'huh-test',
    getAccessTokenForScope: async () => 'scoped_tok',
    getDocument: async ({ path }) => {
      const clean = String(path).replace(/^\/+/, '');
      const doc = docs.get(clean);
      return doc ? { configured: true, exists: true, fields: doc } : { configured: true, exists: false, fields: {} };
    },
    setDocument: async () => ({ configured: true, ok: true }),
    deleteDocument: async ({ path }) => {
      const clean = String(path).replace(/^\/+/, '');
      deletedDocs.push(clean);
      docs.delete(clean);
      return { configured: true, ok: true };
    },
    queryCollectionGroupPaths: async ({ fieldPath, equalsValue }) => ({
      configured: true,
      paths: [...docs.keys()].filter((p) => docs.get(p)[fieldPath] === equalsValue)
    }),
    disableAndRevokeUser: async () => ({ ok: true }),
    deleteUser: async () => ({ configured: true, ok: true, deleted: true })
  };
  const fetchImpl = async (url, opts = {}) => {
    if (opts.method === 'DELETE' && url.includes('storage.googleapis.com')) {
      gcsDeletes.push(decodeURIComponent(url));
      return { ok: true, status: 204 };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const { server, realtimeEngine } = createCallServer({
    env,
    tokenVerifier: async (token) => (token === 'seller_tok' ? { uid: SELLER, name: 'S', email: 's@huh.app', isAdmin: false } : null),
    firebaseAdminBridge: adminBridge,
    fetchImpl
  });
  realtimeEngine.roomCloser = async () => ({ ok: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const addr = server.address();
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/account`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer seller_tok' }
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.deleted, true);
    // Every gated tier of both docs is gone from Storage...
    for (const k of [1, 2, 3, 4]) {
      assert.ok(gcsDeletes.some((u) => u.includes(`paid_media/c1/${SELLER}/m1_t${k}.jpg`)), `m1 tier ${k}`);
    }
    assert.ok(gcsDeletes.some((u) => u.includes(`paid_media/c2/${SELLER}/m2.jpg`)), 'm2');
    // ...the protected docs are deleted...
    assert.ok(deletedDocs.includes('private_chats/c1/protected/m1'));
    assert.ok(deletedDocs.includes('private_chats/c2/protected/m2'));
    // ...and the other seller's inventory was never touched.
    assert.ok(!deletedDocs.includes('private_chats/c3/protected/m3'));
    assert.ok(!gcsDeletes.some((u) => u.includes('uidSomeoneElse')));
    assert.ok(json.mediaCleanup);
    assert.equal(json.mediaCleanup.removedDocs, 2);
    assert.equal(json.mediaCleanup.errors, 0);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
