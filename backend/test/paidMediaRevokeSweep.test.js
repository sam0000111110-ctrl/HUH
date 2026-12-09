// A refund that could not delete a buyer's delivered copies records them on the message and retries
// them on the next refund call for that message, which may never come. The copies stay readable in
// the meantime. This is the sweep that finishes the obligation on its own schedule: it scans the
// messages marked PENDING, retries their copies, and leaves a message on the list until every copy
// is gone, because dropping one is how a buyer keeps a copy they were refunded for.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  revokeRefundedPaidMedia,
  retryPendingPaidMediaRevocations,
  sweepPendingPaidMediaRevocations,
  UNLOCK_REVOKE_PENDING,
  UNLOCK_REVOKE_CLEARED
} from '../src/paidMediaRefundRevoke.js';

const CHAT = 'buyer_1_seller_1';
const MSG = 'm1';
const DELIVERED = `delivered_paid/${CHAT}/${MSG}.jpg`;
const MESSAGE_PATH = `private_chats/${CHAT}/messages/${MSG}`;

function harness({ deleteOk = () => true, extraDocs = {}, pendingQuery = null } = {}) {
  const docs = new Map([
    [`private_chats/${CHAT}/protected/${MSG}`, { senderId: 'seller_1', mediaStoragePath: `paid_media/${CHAT}/seller_1/${MSG}.jpg` }],
    [MESSAGE_PATH, { senderId: 'seller_1', mediaUri: `https://firebasestorage.googleapis.com/v0/b/bucket-1/o/${encodeURIComponent(DELIVERED)}?alt=media&token=t1` }],
    ...Object.entries(extraDocs)
  ]);
  const deletes = [];
  const writes = [];
  const queries = [];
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
    },
    async queryCollectionGroupPaths(args = {}) {
      queries.push(args);
      return { configured: true, paths: pendingQuery ? pendingQuery(args) : [] };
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
    if (method === 'PATCH') return { ok: true, status: 200 };
    return { ok: false, status: 404 };
  };
  return { adminBridge, fetchImpl, docs, deletes, writes, queries };
}

test('a message with copies still to remove is marked PENDING, and CLEARED once they are gone', async () => {
  // The marker is what the sweep can find. Without it nothing can ask the database "which messages
  // still owe a revocation", because Firestore cannot query for a non-empty array.
  const h = harness({ deleteOk: (_p, n) => n > 1 });
  await revokeRefundedPaidMedia({
    adminBridge: h.adminBridge, fetchImpl: h.fetchImpl, chatId: CHAT, messageId: MSG, buyerUid: 'buyer_1', sellerUid: 'seller_1'
  });
  assert.equal(h.docs.get(MESSAGE_PATH).unlockRevokePendingState, UNLOCK_REVOKE_PENDING, 'the message is findable while a copy is still there');
  const retried = await retryPendingPaidMediaRevocations({
    adminBridge: h.adminBridge, fetchImpl: h.fetchImpl, chatId: CHAT, messageId: MSG
  });
  assert.equal(retried.complete, true);
  assert.equal(h.docs.get(MESSAGE_PATH).unlockRevokePendingState, UNLOCK_REVOKE_CLEARED, 'and it stops being findable once the copy is gone');
});

test('the sweep retries what is pending, clears what it removed, and keeps what failed on the list', async () => {
  const otherChat = 'buyer_2_seller_1';
  const otherMsg = 'm2';
  const otherDelivered = `delivered_paid/${otherChat}/${otherMsg}.jpg`;
  const otherMessagePath = `private_chats/${otherChat}/messages/${otherMsg}`;
  const h = harness({
    // The first message's copy deletes; the second message's copy keeps failing.
    deleteOk: (objectPath) => objectPath !== otherDelivered,
    extraDocs: {
      [`private_chats/${otherChat}/protected/${otherMsg}`]: { senderId: 'seller_1', mediaStoragePath: `paid_media/${otherChat}/seller_1/${otherMsg}.jpg` },
      [otherMessagePath]: {
        senderId: 'seller_1',
        mediaUri: `https://firebasestorage.googleapis.com/v0/b/bucket-1/o/${encodeURIComponent(otherDelivered)}?alt=media&token=t2`,
        unlockRevokePendingPaths: [otherDelivered],
        unlockRevokePendingState: UNLOCK_REVOKE_PENDING
      },
      [MESSAGE_PATH]: {
        senderId: 'seller_1',
        mediaUri: `https://firebasestorage.googleapis.com/v0/b/bucket-1/o/${encodeURIComponent(DELIVERED)}?alt=media&token=t1`,
        unlockRevokePendingPaths: [DELIVERED],
        unlockRevokePendingState: UNLOCK_REVOKE_PENDING
      }
    },
    pendingQuery: () => [MESSAGE_PATH, otherMessagePath, 'private_chats/odd/path']
  });

  const summary = await sweepPendingPaidMediaRevocations({
    adminBridge: h.adminBridge, fetchImpl: h.fetchImpl, batchSize: 10
  });
  assert.equal(summary.ok, true);
  assert.equal(summary.queued, 3, 'everything the query returned is reported');
  assert.equal(summary.scanned, 3);
  assert.equal(summary.removed, 1, 'the copy that deleted is counted as removed');
  assert.equal(summary.failed, 1, 'the copy that failed is counted as failed');
  assert.equal(summary.stillPending, 1, 'one message still owes a revocation');
  assert.equal(h.docs.get(MESSAGE_PATH).unlockRevokePendingState, UNLOCK_REVOKE_CLEARED, 'the cleared message is off the list');
  assert.deepEqual(h.docs.get(otherMessagePath).unlockRevokePendingPaths, [otherDelivered], 'the failed copy stays listed');
  assert.equal(h.docs.get(otherMessagePath).unlockRevokePendingState, UNLOCK_REVOKE_PENDING, 'and its message stays on the sweep list');
  assert.equal(h.queries[0].collectionId, 'messages');
  assert.equal(h.queries[0].equalsValue, UNLOCK_REVOKE_PENDING);
  assert.ok(summary.errors.some((e) => e.error === 'NOT_A_CHAT_MESSAGE'), 'a path that is not a chat message is reported, not silently skipped');
});

test('the sweep bounds how much it retries in one pass', async () => {
  const h = harness({ pendingQuery: () => [MESSAGE_PATH] });
  const summary = await sweepPendingPaidMediaRevocations({
    adminBridge: h.adminBridge, fetchImpl: h.fetchImpl, batchSize: 1
  });
  assert.equal(summary.scanned, 1);
  assert.equal(summary.queued, 1);
});
