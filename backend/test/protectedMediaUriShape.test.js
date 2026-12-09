import { MemoryLedgerStore } from '../src/ledgerStore.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { takedownPaidMedia } from '../src/paidMediaTakedown.js';
import { cleanupPaidMediaForDeletedUser } from '../src/paidMediaRetention.js';
import { revokeRefundedPaidMedia } from '../src/paidMediaRefundRevoke.js';

const CHAT = 'attacker_victim';
const MSG = 'm1';
const OWN = `paid_media/${CHAT}/attacker/${MSG}.jpg`;
const VICTIM = 'paid_media/otherChat_otherUser/otherUser/theirPaidImage.jpg';

function url(objectPath) {
  return `https://firebasestorage.googleapis.com/v0/b/proj.appspot.com/o/${encodeURIComponent(objectPath)}?alt=media`;
}

/** A bridge over one protected document, recording every object the code tries to delete. */
function harness({ fields, message = null } = {}) {
  const deleted = [];
  const fetchImpl = async (target, init = {}) => {
    if (String(init.method || 'GET').toUpperCase() === 'DELETE') deleted.push(decodeURIComponent(String(target)));
    return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
  };
  const adminBridge = {
    queryCollectionGroupPaths: async () => ({ paths: [`private_chats/${CHAT}/protected/${MSG}`] }),
    async getDocument({ path } = {}) {
      if (path === `private_chats/${CHAT}/protected/${MSG}`) return { exists: true, fields };
      if (message && path === `private_chats/${CHAT}/messages/${MSG}`) return { exists: true, fields: message };
      return { exists: false, fields: {} };
    },
    getProjectId: () => 'proj',
    async getAccessTokenForScope() { return 'token'; },
    async deleteDocument() { return true; },
    async setDocument() { return true; }
  };
  return { adminBridge, fetchImpl, deleted, removed: () => deleted.filter((u) => u.includes('/o/')).map((u) => decodeURIComponent(u.split('/o/')[1].split('?')[0])) };
}

const baseFields = {
  senderId: 'attacker',
  recipientId: 'victim',
  mediaTierPaths: [OWN],
  mediaStoragePath: OWN
};

test('an admin takedown does not delete the object a client-written mediaUri names', async () => {
  const h = harness({ fields: { ...baseFields, mediaUri: url(VICTIM) } });
  await takedownPaidMedia({ adminBridge: h.adminBridge, fetchImpl: h.fetchImpl, chatId: CHAT, messageId: MSG, ledger: new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: 'b'.repeat(64) } }), actorUid: 'admin_1' });
  assert.equal(h.removed().includes(VICTIM), false, `deleted ${JSON.stringify(h.removed())}`);
  assert.equal(h.removed().includes(OWN), true, 'the seller\'s own object still goes');
});

test('an account-deletion sweep does not delete the object a client-written mediaUri names', async () => {
  const h = harness({ fields: { ...baseFields, mediaUri: url(VICTIM) } });
  await cleanupPaidMediaForDeletedUser({ adminBridge: h.adminBridge, fetchImpl: h.fetchImpl, uid: 'attacker' });
  assert.equal(h.removed().includes(VICTIM), false, `deleted ${JSON.stringify(h.removed())}`);
});

test('a refund cleanup does not delete a delivered copy another chat owns', async () => {
  const otherChatCopy = `delivered_paid/other_chat/${MSG}.jpg`;
  const h = harness({
    fields: { ...baseFields },
    message: { senderId: 'attacker', mediaUri: url(otherChatCopy) }
  });
  await revokeRefundedPaidMedia({
    adminBridge: h.adminBridge, fetchImpl: h.fetchImpl, chatId: CHAT, messageId: MSG, buyerUid: 'victim', sellerUid: 'attacker'
  });
  assert.equal(h.removed().includes(otherChatCopy), false, `deleted ${JSON.stringify(h.removed())}`);
});
