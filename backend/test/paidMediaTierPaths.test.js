import { MemoryLedgerStore } from '../src/ledgerStore.js';
// mediaTierPaths is client-written, so nothing may act on a path until its shape says it is the
// seller's own object for this message.
//
// The account-deletion sweep runs with no human in the loop. A new account could write a protected
// document naming someone else's paid object, delete its account, and the sweep deleted that object.
// The same list feeds the takedown sweep, the unlock route's existence check (charge first, fail
// after) and the upload clearance gate, which signs and deletes what it is given.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanupPaidMediaForDeletedUser } from '../src/paidMediaRetention.js';
import { takedownPaidMedia } from '../src/paidMediaTakedown.js';
import { deliverPaidMediaToChat, paidTierObjectPath } from '../src/paidMediaDelivery.js';
import { verifyChatMediaUpload } from '../src/chatMediaClearance.js';

const VICTIM_OBJECT = 'paid_media/otherChat_otherUser/otherUser/theirPaidImage.jpg';

function bridgeFor({ docPath = 'private_chats/attacker_victim/protected/m1', fields = {} } = {}) {
  return {
    queryCollectionGroupPaths: async () => ({ paths: [docPath] }),
    getDocument: async ({ path }) => {
      if (path === docPath) {
        return {
          exists: true,
          fields: {
            senderId: 'attacker',
            recipientId: 'victim',
            mediaTierPaths: [VICTIM_OBJECT],
            mediaStoragePath: 'paid_media/attacker_victim/attacker/m1.jpg',
            mediaUri: 'https://firebasestorage.googleapis.com/v0/b/proj.appspot.com/o/paid_media%2Fattacker_victim%2Fattacker%2Fm1.jpg?alt=media',
            ...fields
          }
        };
      }
      return { exists: false, fields: {} };
    },
    getProjectId: () => 'proj',
    getAccessTokenForScope: async () => 'token',
    deleteDocument: async () => true
  };
}

function fetchRecorder() {
  const deleted = [];
  const fetchImpl = async (url, init = {}) => {
    if (String(init.method || 'GET').toUpperCase() === 'DELETE') deleted.push(decodeURIComponent(String(url)));
    return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
  };
  return { deleted, fetchImpl };
}

test('the deletion sweep never deletes an object the deleted user did not own', async () => {
  const { deleted, fetchImpl } = fetchRecorder();
  const out = await cleanupPaidMediaForDeletedUser({ adminBridge: bridgeFor(), fetchImpl, uid: 'attacker' });
  const asked = deleted.map((u) => u.split('/o/').pop());
  assert.equal(asked.some((p) => p.includes('theirPaidImage.jpg')), false, JSON.stringify(asked));
  assert.equal(asked.includes('paid_media/attacker_victim/attacker/m1.jpg'), true, 'the attacker still loses their own object');
  assert.equal(out.removedDocs, 1);
});

test('the takedown sweep deletes only paths shaped as this seller\'s object for this message', async () => {
  const { deleted, fetchImpl } = fetchRecorder();
  await takedownPaidMedia({ adminBridge: bridgeFor(), fetchImpl, chatId: 'attacker_victim', messageId: 'm1', ledger: new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: 'b'.repeat(64) } }), actorUid: 'admin_1' });
  const asked = deleted.map((u) => u.split('/o/').pop());
  assert.equal(asked.some((p) => p.includes('theirPaidImage.jpg')), false, JSON.stringify(asked));
  assert.equal(asked.some((p) => p.startsWith('paid_media/attacker_victim/attacker/m1')), true);
});

test('the upload clearance refuses a paid path that is not this seller\'s object', async () => {
  const modService = { evaluateAndRecordSample: async () => ({ status: 'CLEARED' }) };
  const verdict = await verifyChatMediaUpload({
    modService,
    ledger: {},
    adminBridge: bridgeFor(),
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    chatId: 'attacker_victim',
    messageId: 'm1',
    fields: { mediaStoragePath: VICTIM_OBJECT, senderId: 'attacker' },
    sellerUid: 'attacker',
    bucket: 'proj.appspot.com',
    signer: { clientEmail: 'a@b', privateKey: 'k' }
  });
  assert.equal(verdict.cleared, false);
  assert.equal(verdict.code, 'CHAT_MEDIA_INVALID_PATH');
});

test('delivery fails closed when the chat or the seller is unknown', async () => {
  await assert.rejects(
    () => deliverPaidMediaToChat({
      adminBridge: bridgeFor(),
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }),
      mediaUri: '',
      mediaStoragePath: 'paid_media/attacker_victim/attacker/m1.jpg',
      chatId: 'attacker_victim',
      sellerUid: '',
      messageId: 'm1'
    }),
    (err) => err.code === 'MEDIA_PATH_NOT_IN_CHAT'
  );
});

test('the path shape admits this message and nothing that escapes the folder', () => {
  const base = { chatId: 'c1', senderUid: 's1', messageId: 'm1' };
  assert.equal(paidTierObjectPath({ ...base, objectPath: 'paid_media/c1/s1/m1.jpg' }), true);
  assert.equal(paidTierObjectPath({ ...base, objectPath: 'paid_media/c1/s1/m1_v3.mp4' }), true);
  assert.equal(paidTierObjectPath({ ...base, objectPath: 'paid_media/c1/s1/m1_t2.jpg' }), true);
  assert.equal(paidTierObjectPath({ ...base, objectPath: 'paid_media/c2/s1/m1.jpg' }), false);
  assert.equal(paidTierObjectPath({ ...base, objectPath: 'paid_media/c1/s2/m1.jpg' }), false);
  assert.equal(paidTierObjectPath({ ...base, objectPath: 'paid_media/c1/s1/m2.jpg' }), false);
  assert.equal(paidTierObjectPath({ ...base, objectPath: 'paid_media/c1/s1/m1/../../s2/x.jpg' }), false);
  assert.equal(paidTierObjectPath({ ...base, objectPath: 'private_chats/c1/s1/m1.jpg' }), false);
});
