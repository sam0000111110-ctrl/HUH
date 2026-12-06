import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';

process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const USER = 'uidWriter1';
const OTHER = 'uidOther1';
const BUCKET_URL = 'https://firebasestorage.googleapis.com/v0/b/huh-test.appspot.com/o/';

test('deleting the account removes the messages and media the user wrote, and keeps a stream chat under review', async () => {
  const env = { LIVEKIT_URL: 'wss://test.livekit.local', LIVEKIT_API_KEY: 'lk_test_key', LIVEKIT_API_SECRET: 'lk-test' };
  const deletedDocs = [];
  const gcsDeletes = [];
  const docs = new Map(Object.entries({
    'private_chats/c1/messages/m1': {
      senderId: USER,
      mediaUri: `${BUCKET_URL}private_chats%2Fc1%2F${USER}%2Fm1.jpg?alt=media&token=t`
    },
    'private_chats/c1/messages/m2': {
      senderId: USER,
      voiceFilePath: `private_chats/c1/${USER}/m2.m4a`
    },
    'messages/m3': { senderId: USER, text: 'hello' },
    // A stream chat with an open report: the only thing that survives.
    'private_chats/c9/messages/m4': { senderId: USER, streamId: 'stream_open' },
    'reports/r1': { status: 'PENDING_REVIEW', streamId: 'stream_open', reporterId: OTHER },
    'reports/r2': { status: 'RESOLVED', streamId: 'stream_closed', reporterId: USER },
    'streams/s1': { hostUid: USER },
    'calls/call1': { callerUid: USER },
    [`unlocks/m1_${USER}`]: { uid: USER },
    // Someone else's documents: the queries do not return them and nothing may touch them.
    'private_chats/c2/messages/m9': { senderId: OTHER },
    'streams/s2': { hostUid: OTHER }
  }));
  const adminBridge = {
    getProjectId: () => 'huh-test',
    getAccessTokenForScope: async () => 'scoped_tok',
    getDocument: async ({ path }) => {
      const clean = String(path).replace(/^\/+/, '');
      const doc = docs.get(clean);
      return doc ? { configured: true, exists: true, fields: doc } : { configured: true, exists: false, fields: {} };
    },
    deleteDocument: async ({ path }) => {
      const clean = String(path).replace(/^\/+/, '');
      deletedDocs.push(clean);
      docs.delete(clean);
      return { configured: true, ok: true };
    },
    // Firestore scopes a collection-group query to one collection name, so the fake does too:
    // a path matches when one of its segments is that collection.
    queryCollectionGroupPaths: async ({ collectionId, fieldPath, equalsValue }) => ({
      configured: true,
      paths: [...docs.keys()].filter(
        (p) => p.split('/').includes(collectionId) && docs.get(p)[fieldPath] === equalsValue
      )
    }),
    disableAndRevokeUser: async () => ({ ok: true })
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
    tokenVerifier: async (token) => (token === 'writer_tok' ? { uid: USER, name: 'W', email: 'w@huh.app', isAdmin: false } : null),
    firebaseAdminBridge: adminBridge,
    fetchImpl
  });
  realtimeEngine.roomCloser = async () => ({ ok: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const addr = server.address();
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/account`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer writer_tok' }
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.deleted, true);

    // The user's own messages are gone, in both chat shapes.
    assert.ok(deletedDocs.includes('private_chats/c1/messages/m1'));
    assert.ok(deletedDocs.includes('private_chats/c1/messages/m2'));
    assert.ok(deletedDocs.includes('messages/m3'));
    // Their chat media left Storage.
    assert.ok(gcsDeletes.some((u) => u.includes(`private_chats/c1/${USER}/m1.jpg`)), 'image object');
    assert.ok(gcsDeletes.some((u) => u.includes(`private_chats/c1/${USER}/m2.m4a`)), 'voice object');
    // The stream chat under review stays, and the resolved report and the owned records go.
    assert.ok(!deletedDocs.includes('private_chats/c9/messages/m4'));
    assert.ok(deletedDocs.includes('reports/r2'));
    assert.ok(deletedDocs.includes('streams/s1'));
    assert.ok(deletedDocs.includes('calls/call1'));
    assert.ok(deletedDocs.includes(`unlocks/m1_${USER}`));
    // Nothing of the other user's was touched.
    assert.ok(!deletedDocs.includes('private_chats/c2/messages/m9'));
    assert.ok(!deletedDocs.includes('streams/s2'));
    assert.ok(!gcsDeletes.some((u) => u.includes(OTHER)));

    assert.ok(json.contentCleanup);
    assert.equal(json.contentCleanup.keptForOpenReport, 1);
    assert.equal(json.contentCleanup.removedMessages, 3);
    assert.equal(json.contentCleanup.errors, 0);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('a cleanup that throws never fails the account deletion', async () => {
  const env = { LIVEKIT_URL: 'wss://test.livekit.local', LIVEKIT_API_KEY: 'lk_test_key', LIVEKIT_API_SECRET: 'lk-test' };
  const adminBridge = {
    getProjectId: () => 'huh-test',
    getAccessTokenForScope: async () => 'scoped_tok',
    getDocument: async () => ({ configured: true, exists: false, fields: {} }),
    deleteDocument: async () => ({ configured: true, ok: true }),
    queryCollectionGroupPaths: async () => {
      throw new Error('firestore unavailable');
    },
    disableAndRevokeUser: async () => ({ ok: true })
  };
  const { server, realtimeEngine } = createCallServer({
    env,
    tokenVerifier: async (token) => (token === 'writer_tok' ? { uid: USER, name: 'W', email: 'w@huh.app', isAdmin: false } : null),
    firebaseAdminBridge: adminBridge,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) })
  });
  realtimeEngine.roomCloser = async () => ({ ok: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const addr = server.address();
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/account`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer writer_tok' }
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.deleted, true);
    assert.ok(json.contentCleanup);
    assert.ok(json.contentCleanup.errors > 0);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
