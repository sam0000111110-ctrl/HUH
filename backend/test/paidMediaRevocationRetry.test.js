import test from 'node:test';
import assert from 'node:assert/strict';
import { revokeRefundedPaidMedia, retryPendingPaidMediaRevocations } from '../src/paidMediaRefundRevoke.js';

const CHAT = 'buyer_1_seller_1';
const MSG = 'm1';
const DELIVERED = `delivered_paid/${CHAT}/${MSG}.jpg`;

function harness({ deleteOk = () => true } = {}) {
  const docs = new Map([
    [`private_chats/${CHAT}/protected/${MSG}`, { senderId: 'seller_1', mediaStoragePath: `paid_media/${CHAT}/seller_1/${MSG}.jpg` }],
    [`private_chats/${CHAT}/messages/${MSG}`, { senderId: 'seller_1', mediaUri: `https://firebasestorage.googleapis.com/v0/b/bucket-1/o/${encodeURIComponent(DELIVERED)}?alt=media&token=t1` }]
  ]);
  const deletes = [];
  const patches = [];
  const writes = [];
  const adminBridge = {
    getProjectId: () => 'bucket-1',
    async getAccessTokenForScope() { return 'token'; },
    async getDocument({ path } = {}) {
      const fields = docs.get(path);
      return fields ? { exists: true, fields } : { exists: false, fields: {} };
    },
    async setDocument({ path, fields = {} } = {}) {
      writes.push({ path, fields });
      docs.set(path, { ...(docs.get(path) || {}), ...fields });
      return { ok: true };
    }
  };
  const fetchImpl = async (url, options = {}) => {
    const method = String(options.method || 'GET').toUpperCase();
    const objectPath = decodeURIComponent(String(url).split('/o/')[1] || '');
    if (method === 'DELETE') {
      deletes.push(objectPath);
      const ok = deleteOk(objectPath, deletes.length);
      return { ok, status: ok ? 204 : 503 };
    }
    if (method === 'PATCH') {
      patches.push({ objectPath, body: options.body });
      return { ok: true, status: 200 };
    }
    return { ok: false, status: 404 };
  };
  return { adminBridge, fetchImpl, docs, deletes, patches, writes };
}

test('a delivered copy that could not be deleted is recorded and retried, not forgotten', async () => {
  const h = harness({ deleteOk: (_p, n) => n > 1 });
  const first = await revokeRefundedPaidMedia({
    adminBridge: h.adminBridge, fetchImpl: h.fetchImpl, chatId: CHAT, messageId: MSG, buyerUid: 'buyer_1', sellerUid: 'seller_1'
  });
  assert.equal(first.complete, false, 'the delete failed, so the revocation is not complete');
  assert.deepEqual(first.failedObjects, [DELIVERED]);
  const recorded = h.docs.get(`private_chats/${CHAT}/messages/${MSG}`).unlockRevokePendingPaths;
  assert.deepEqual(recorded, [DELIVERED], 'what could not be deleted is recorded on the message');

  const second = await revokeRefundedPaidMedia({
    adminBridge: h.adminBridge, fetchImpl: h.fetchImpl, chatId: CHAT, messageId: MSG, buyerUid: 'buyer_1', sellerUid: 'seller_1'
  });
  assert.equal(second.complete, true, JSON.stringify(second));
  assert.equal(second.removedObjects.includes(DELIVERED), true, 'the second call retried the recorded path');
  assert.deepEqual(h.docs.get(`private_chats/${CHAT}/messages/${MSG}`).unlockRevokePendingPaths, []);
});

test('the delivered URL stops opening even when the delete fails', async () => {
  const h = harness({ deleteOk: () => false });
  await revokeRefundedPaidMedia({
    adminBridge: h.adminBridge, fetchImpl: h.fetchImpl, chatId: CHAT, messageId: MSG, buyerUid: 'buyer_1', sellerUid: 'seller_1'
  });
  const tokenCleared = h.patches.filter(
    (call) => call.objectPath === DELIVERED && String(call.body || '').includes('firebaseStorageDownloadTokens')
  );
  assert.equal(tokenCleared.length, 1, 'the download token is cleared before the delete is attempted');
});

test('the retry pass clears the record only when every copy is gone', async () => {
  const h = harness({ deleteOk: (_p, n) => n > 1 });
  await revokeRefundedPaidMedia({
    adminBridge: h.adminBridge, fetchImpl: h.fetchImpl, chatId: CHAT, messageId: MSG, buyerUid: 'buyer_1', sellerUid: 'seller_1'
  });
  const stillThere = await retryPendingPaidMediaRevocations({
    adminBridge: h.adminBridge, fetchImpl: h.fetchImpl, chatId: CHAT, messageId: MSG
  });
  assert.equal(stillThere.complete, true, JSON.stringify(stillThere));
  assert.deepEqual(stillThere.removedObjects, [DELIVERED]);
  assert.deepEqual(h.docs.get(`private_chats/${CHAT}/messages/${MSG}`).unlockRevokePendingPaths, []);
  const nothingLeft = await retryPendingPaidMediaRevocations({
    adminBridge: h.adminBridge, fetchImpl: h.fetchImpl, chatId: CHAT, messageId: MSG
  });
  assert.equal(nothingLeft.reason, 'NOTHING_PENDING');
});
