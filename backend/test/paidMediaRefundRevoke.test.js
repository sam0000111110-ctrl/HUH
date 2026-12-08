// Does a refund delete only this message's own copies, or whatever the message document names?
import test from 'node:test';
import assert from 'node:assert/strict';
import { revokeRefundedPaidMedia, retryPendingPaidMediaRevocations } from '../src/paidMediaRefundRevoke.js';

const CHAT = 'buyer_1_seller_1';
const MSG = 'm1';
const OTHER_CHAT = 'buyer_9_seller_9';
const OTHER_MSG_SAME_CHAT = 'm7';
const url = (p) => `https://firebasestorage.googleapis.com/v0/b/bucket-1/o/${encodeURIComponent(p)}?alt=media&token=t1`;

function harness(messageFields) {
  const docs = new Map([
    [`private_chats/${CHAT}/protected/${MSG}`, { senderId: 'seller_1', mediaStoragePath: `paid_media/${CHAT}/seller_1/${MSG}.jpg` }],
    [`private_chats/${CHAT}/messages/${MSG}`, { senderId: 'seller_1', ...messageFields }]
  ]);
  const deletes = [];
  const adminBridge = {
    getProjectId: () => 'bucket-1',
    async getAccessTokenForScope() { return 'token'; },
    async getDocument({ path } = {}) { const f = docs.get(path); return f ? { exists: true, fields: f } : { exists: false, fields: {} }; },
    async setDocument({ path, fields = {} } = {}) { docs.set(path, { ...(docs.get(path) || {}), ...fields }); return { ok: true }; }
  };
  const fetchImpl = async (u, o = {}) => {
    const m = String(o.method || 'GET').toUpperCase();
    const p = decodeURIComponent(String(u).split('/o/')[1] || '');
    if (m === 'DELETE') { deletes.push(p); return { ok: true, status: 204 }; }
    if (m === 'PATCH') return { ok: true, status: 200 };
    return { ok: false, status: 404 };
  };
  return { adminBridge, fetchImpl, deletes };
}

async function revoke(messageFields) {
  const h = harness(messageFields);
  const result = await revokeRefundedPaidMedia({
    adminBridge: h.adminBridge, fetchImpl: h.fetchImpl, chatId: CHAT, messageId: MSG, buyerUid: 'buyer_1', sellerUid: 'seller_1'
  });
  const foreign = h.deletes.filter((p) => p.includes(OTHER_CHAT) || p.includes(OTHER_MSG_SAME_CHAT));
  return { deletes: h.deletes, foreign, result };
}

// The pending list and the legacy URL are client-written, and the sweep deletes what they name. A
// seller who plants another message's path there has that copy deleted by somebody else's refund.
test('a clean message deletes only its own copies', async () => {
  const { deletes, foreign } = await revoke({ mediaUri: url(`delivered_paid/${CHAT}/${MSG}.jpg`) });
  assert.deepEqual(foreign, [], `deleted ${JSON.stringify(deletes)}`);
  assert.ok(deletes.some((p) => p === `delivered_paid/${CHAT}/${MSG}.jpg`), 'its own copy still goes');
});

test('a mediaUri naming another message in the same chat deletes nothing of that message', async () => {
  const { deletes, foreign } = await revoke({ mediaUri: url(`delivered_paid/${CHAT}/${OTHER_MSG_SAME_CHAT}.jpg`) });
  assert.deepEqual(foreign, [], `deleted ${JSON.stringify(deletes)}`);
});

async function retry(messageFields) {
  const h = harness(messageFields);
  const result = await retryPendingPaidMediaRevocations({ adminBridge: h.adminBridge, fetchImpl: h.fetchImpl, chatId: CHAT, messageId: MSG });
  const foreign = h.deletes.filter((p) => p.includes(OTHER_CHAT) || p.includes(OTHER_MSG_SAME_CHAT));
  return { deletes: h.deletes, foreign, result };
}

test('a pre-seeded pending list naming another chat deletes nothing of that chat', async () => {
  const { deletes, foreign } = await retry({ unlockRevokePendingPaths: [`delivered_paid/${OTHER_CHAT}/m9.jpg`] });
  assert.deepEqual(foreign, [], `deleted ${JSON.stringify(deletes)}`);
});

test('a pending entry that is this message\'s own copy is still retried', async () => {
  const own = `delivered_paid/${CHAT}/${MSG}_t2.jpg`;
  const { deletes } = await retry({ unlockRevokePendingPaths: [own] });
  assert.ok(deletes.includes(own), `deleted ${JSON.stringify(deletes)}`);
});
