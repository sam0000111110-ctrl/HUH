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

/** What Firestore does with a collection-group query: equality, then the orderBy field, and a
 *  document that does not carry the orderBy field is not in the result at all. */
function orderedPendingPaths(docs, args = {}) {
  const orderField = args.orderByFieldPath;
  const rows = [];
  for (const [path, fields] of docs) {
    if (fields.unlockRevokePendingState !== args.equalsValue) continue;
    if (orderField && fields[orderField] === undefined) continue;
    rows.push({ path, key: orderField ? fields[orderField] : path });
  }
  rows.sort((a, b) => (a.key === b.key ? String(a.path).localeCompare(String(b.path)) : a.key < b.key ? -1 : 1));
  return rows.map((row) => row.path);
}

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

test('a message whose copy will not delete goes to the back of the queue instead of holding the front', async () => {
  // A failed message stays PENDING, so with the query unordered it is also the first message every
  // pass: the batch retries the same broken copy forever and the tail is never attempted. That is
  // what a mass refund after an object-permission change looks like. Each attempt stamps the
  // message, the query orders by that stamp, so a failure moves to the back and everything gets its
  // turn.
  const chat = 'buyer_9_seller_1';
  const msgs = ['m1', 'm2', 'm3'];
  const docs = {};
  for (const m of msgs) {
    const delivered = `delivered_paid/${chat}/${m}.jpg`;
    docs[`private_chats/${chat}/messages/${m}`] = {
      senderId: 'seller_1',
      mediaUri: `https://firebasestorage.googleapis.com/v0/b/bucket-1/o/${encodeURIComponent(delivered)}?alt=media&token=${m}`,
      unlockRevokePendingPaths: [delivered],
      unlockRevokePendingState: UNLOCK_REVOKE_PENDING,
      unlockRevokeLastAttemptMs: 0
    };
  }
  let h;
  h = harness({
    // m1's copy can never be deleted; the other two can.
    deleteOk: (objectPath) => objectPath !== `delivered_paid/${chat}/m1.jpg`,
    extraDocs: docs,
    pendingQuery: (args) => orderedPendingPaths(h.docs, args)
  });
  // One clock value per pass, so every stamp a pass writes is the same number: the sweep's and the
  // retry's alike.
  let clock = 2_000;
  const attempted = [];
  const stamps = [];
  const summaries = [];
  for (let pass = 0; pass < 3; pass++) {
    const beforeDeletes = h.deletes.length;
    const beforeWrites = h.writes.length;
    const summary = await sweepPendingPaidMediaRevocations({
      adminBridge: h.adminBridge, fetchImpl: h.fetchImpl, batchSize: 1, now: () => clock
    });
    summaries.push(summary);
    attempted.push(...h.deletes.slice(beforeDeletes).map((objectPath) => objectPath.split('/').pop().replace(/\.jpg$/, '')));
    clock += 1_000;
    stamps.push([...new Set(h.writes.slice(beforeWrites)
      .filter((w) => w.fields && w.fields.unlockRevokeLastAttemptMs !== undefined)
      .map((w) => w.path.split('/').pop()))]);
  }
  assert.deepEqual(attempted, ['m1', 'm2', 'm3'], 'three passes, three different messages: the failure goes to the back');
  assert.deepEqual([...new Set(attempted)].sort(), ['m1', 'm2', 'm3'], 'all three are attempted within three passes');
  assert.deepEqual(stamps, [['m1'], ['m2'], ['m3']], 'every attempt stamps the message it attempted');
  assert.equal(h.docs.get(`private_chats/${chat}/messages/m1`).unlockRevokeLastAttemptMs, 2_000, 'the failed message carries the time of its attempt, so it sorts behind the rest');
  assert.equal(h.queries[0].orderByFieldPath, 'unlockRevokeLastAttemptMs', 'the query asks for the queue order');
  // One clock for the pass: the sweep's stamp and the retry's own stamp are the same value. A real
  // clock in the retry would order the queue by a number the test did not choose.
  const stampValues = h.writes
    .filter((w) => w.fields && w.fields.unlockRevokeLastAttemptMs !== undefined)
    .map((w) => w.fields.unlockRevokeLastAttemptMs);
  assert.deepEqual([...new Set(stampValues)].sort(), [2_000, 3_000, 4_000], 'every stamp comes from the injected clock');
  assert.equal(summaries[0].failed, 1, 'the failing copy is counted on the pass that fails');
  assert.equal(summaries[0].stillPending, 1, 'and its message stays on the list');
  assert.equal(h.docs.get(`private_chats/${chat}/messages/m1`).unlockRevokePendingState, UNLOCK_REVOKE_PENDING, 'the failure stays pending, never dropped');
  assert.equal(h.docs.get(`private_chats/${chat}/messages/m2`).unlockRevokePendingState, UNLOCK_REVOKE_CLEARED);
  assert.equal(h.docs.get(`private_chats/${chat}/messages/m3`).unlockRevokePendingState, UNLOCK_REVOKE_CLEARED);
});

test('the sweep bounds how much it retries in one pass', async () => {
  const h = harness({ pendingQuery: () => [MESSAGE_PATH] });
  const summary = await sweepPendingPaidMediaRevocations({
    adminBridge: h.adminBridge, fetchImpl: h.fetchImpl, batchSize: 1
  });
  assert.equal(summary.scanned, 1);
  assert.equal(summary.queued, 1);
});
