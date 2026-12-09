import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { resolveChatMediaReview } from '../src/chatMediaClearance.js';
import { cleanupContentForDeletedUser } from '../src/contentRetention.js';

const CHAT = 'attacker_chat';
const MSG = 'm1';
// The protected document's mediaStoragePath is the gated original, so both sides of the review
// test are paid_media/ paths; the retention sweep works on chat media.
const OWN_PAID = `paid_media/${CHAT}/attacker/${MSG}.jpg`;
const VICTIM_PAID = 'paid_media/other_chat/other_user/theirPhoto.jpg';
const OWN = `private_chats/${CHAT}/attacker/${MSG}.jpg`;
const VICTIM = 'private_chats/other_chat/other_user/theirPhoto.jpg';

function url(objectPath) {
  return `https://firebasestorage.googleapis.com/v0/b/proj.appspot.com/o/${encodeURIComponent(objectPath)}?alt=media`;
}

function harness({ protectedFields = null, messageFields = null } = {}) {
  const deleted = [];
  const fetchImpl = async (target, init = {}) => {
    if (String(init.method || 'GET').toUpperCase() === 'DELETE') deleted.push(decodeURIComponent(String(target)));
    return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
  };
  const adminBridge = {
    async queryCollectionGroupPaths({ collectionId } = {}) {
      if (collectionId === 'messages' && messageFields) return { paths: [`private_chats/${CHAT}/messages/${MSG}`] };
      return { paths: [] };
    },
    async getDocument({ path } = {}) {
      if (protectedFields && path === `private_chats/${CHAT}/protected/${MSG}`) return { exists: true, fields: protectedFields };
      if (messageFields && path === `private_chats/${CHAT}/messages/${MSG}`) return { exists: true, fields: messageFields };
      return { exists: false, fields: {} };
    },
    getProjectId: () => 'proj',
    async getAccessTokenForScope() { return 'token'; },
    async deleteDocument() { return true; },
    async setDocument() { return true; },
    async queryCollection() { return { paths: [] }; }
  };
  const removed = () => deleted.filter((u) => u.includes('/o/')).map((u) => decodeURIComponent(u.split('/o/')[1].split('?')[0]));
  return { adminBridge, fetchImpl, removed };
}

test('a review decision does not delete the object a client-written mediaStoragePath names', async () => {
  const h = harness({ protectedFields: { senderId: 'attacker', mediaStoragePath: VICTIM_PAID, mediaUri: url(VICTIM_PAID) } });
  await resolveChatMediaReview({
    adminBridge: h.adminBridge,
    fetchImpl: h.fetchImpl,
    bucket: 'proj.appspot.com',
    details: `chat=${CHAT};message=${MSG};stage=UPLOAD`,
    decision: 'CONFIRMED',
    sellerUid: 'attacker',
    ledger: new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: 'b'.repeat(64) } }),
    actorUid: 'admin_1'
  });
  assert.equal(h.removed().includes(VICTIM_PAID), false, `deleted ${JSON.stringify(h.removed())}`);
});

test('the review still deletes the seller\'s own object', async () => {
  const h = harness({ protectedFields: { senderId: 'attacker', mediaStoragePath: OWN_PAID, mediaUri: url(OWN_PAID) } });
  await resolveChatMediaReview({
    adminBridge: h.adminBridge,
    fetchImpl: h.fetchImpl,
    bucket: 'proj.appspot.com',
    details: `chat=${CHAT};message=${MSG};stage=UPLOAD`,
    decision: 'CONFIRMED',
    sellerUid: 'attacker',
    ledger: new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: 'b'.repeat(64) } }),
    actorUid: 'admin_1'
  });
  assert.equal(h.removed().includes(OWN_PAID), true, `deleted ${JSON.stringify(h.removed())}`);
});

test('the deletion sweep does not delete the object a client-written mediaUri names', async () => {
  const h = harness({ messageFields: { senderId: 'attacker', mediaUri: url(VICTIM), streamId: '' } });
  await cleanupContentForDeletedUser({ adminBridge: h.adminBridge, fetchImpl: h.fetchImpl, uid: 'attacker' });
  assert.equal(h.removed().includes(VICTIM), false, `deleted ${JSON.stringify(h.removed())}`);
});

test('the deletion sweep still deletes the user\'s own chat media', async () => {
  const h = harness({ messageFields: { senderId: 'attacker', mediaUri: url(OWN), streamId: '' } });
  await cleanupContentForDeletedUser({ adminBridge: h.adminBridge, fetchImpl: h.fetchImpl, uid: 'attacker' });
  assert.equal(h.removed().includes(OWN), true, `deleted ${JSON.stringify(h.removed())}`);
});
