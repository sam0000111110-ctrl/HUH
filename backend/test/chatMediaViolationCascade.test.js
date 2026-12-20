// Confirming a moderation violation on a paid chat image has to be the same event as an admin
// removal: the delivered copies go, the message is tombstoned, and every buyer is refunded. The
// review path used to delete the gated object and stop, so buyers kept paying for a removed image.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cascadeConfirmedChatMediaViolation } from '../src/chatMediaViolation.js';
import { resolveChatMediaReview } from '../src/chatMediaClearance.js';

const CHAT = 'buyerA_seller';
const OBJECT = `paid_media/${CHAT}/seller/m1.jpg`;

function bridgeFor({ throwOnGet = false } = {}) {
  return {
    getDocument: async ({ path }) => {
      if (throwOnGet) throw new Error('storage down');
      if (path === `private_chats/${CHAT}/protected/m1`) {
        return {
          exists: true,
          fields: {
            senderId: 'seller',
            recipientId: 'buyerA',
            mediaStoragePath: OBJECT,
            mediaUri: `https://firebasestorage.googleapis.com/v0/b/bucket-1/o/${encodeURIComponent(OBJECT)}?alt=media`
          }
        };
      }
      if (path === `private_chats/${CHAT}/messages/m1`) {
        return { exists: true, fields: { senderId: 'seller', recipientId: 'buyerA', participantIds: ['buyerA', 'seller'] } };
      }
      return { exists: false, fields: {} };
    },
    setDocument: async () => ({}),
    deleteDocument: async () => ({}),
    getProjectId: () => 'proj',
    getStorageBucket: () => 'bucket-1',
    getAccessTokenForScope: async () => 'token'
  };
}

function recorder() {
  // `order` is what proves the refund does not wait on the object: a delete is recorded as it
  // happens, the sweep when it runs, and the buyer is paid after the bytes are gone.
  const calls = { deleted: [], swept: [], audits: [], order: [] };
  const fetchImpl = async (url, init = {}) => {
    if (String(init.method || 'GET').toUpperCase() === 'DELETE') {
      const objectPath = decodeURIComponent(String(url).split('/o/')[1].split('?')[0]);
      calls.deleted.push(objectPath);
      calls.order.push(`delete:${objectPath}`);
    }
    return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
  };
  const ledger = {
    recordModerationTakedownAudit: async (args) => {
      calls.audits.push(args);
      return { ok: true };
    },
    refundTakenDownPaidMedia: async (args) => {
      calls.swept.push(args);
      calls.order.push('sweep');
      return { refunds: [{ refundedCoins: 500 }], skipped: [], owed: [], owedCoins: 0 };
    }
  };
  return { calls, fetchImpl, ledger };
}

test('a confirmed violation removes the delivered copies and refunds every buyer', async () => {
  const { calls, fetchImpl, ledger } = recorder();
  const out = await cascadeConfirmedChatMediaViolation({
    adminBridge: bridgeFor(), fetchImpl, ledger, chatId: CHAT, messageId: 'm1', actorUid: 'admin_a'
  });
  assert.equal(out.removed, true, JSON.stringify(out));
  assert.equal(out.refundedBuyers, 1);
  assert.equal(out.refundedCoins, 500);
  assert.equal(calls.swept.length, 1, 'the sweep runs exactly once');
  assert.equal(calls.swept[0].messageId, 'm1');
  assert.equal(calls.swept[0].sellerUid, 'seller');
  assert.equal(calls.swept[0].actorUid, 'admin_a');
  assert.equal(calls.deleted.some((p) => p.startsWith(`delivered_paid/${CHAT}/`)), true, JSON.stringify(calls.deleted));
  // The image itself goes too, and the buyer is still paid: the refund reads the purchase rows, not
  // the object, so it is paid after the bytes are gone and does not depend on them existing.
  assert.equal(calls.deleted.includes(OBJECT), true, JSON.stringify(calls.deleted));
  assert.equal(out.removedObjects.includes(OBJECT), true, JSON.stringify(out.removedObjects));
  assert.equal(calls.order.indexOf(`delete:${OBJECT}`) < calls.order.indexOf('sweep'), true, JSON.stringify(calls.order));
});

test('a takedown that fails leaves the money alone', async () => {
  const { calls, fetchImpl, ledger } = recorder();
  const out = await cascadeConfirmedChatMediaViolation({
    adminBridge: bridgeFor({ throwOnGet: true }), fetchImpl, ledger, chatId: CHAT, messageId: 'm1', actorUid: 'admin_a'
  });
  assert.equal(out.removed, false);
  assert.equal(calls.swept.length, 0, 'no refund while the content may still be live');
});

test('confirming a violation through the review path removes the delivered copy and refunds the buyers', async () => {
  const { calls, fetchImpl, ledger } = recorder();
  const reviewed = await resolveChatMediaReview({
    adminBridge: bridgeFor(),
    fetchImpl,
    bucket: 'bucket-1',
    details: `flagged;chat=${CHAT};message=m1;stage=UPLOAD`,
    decision: 'CONFIRMED',
    sellerUid: 'seller',
    ledger,
    actorUid: 'admin_a'
  });
  assert.equal(reviewed.applied, true, JSON.stringify(reviewed));
  assert.equal(reviewed.cascade?.refundedBuyers, 1, JSON.stringify(reviewed.cascade));
  assert.equal(calls.swept.length, 1, 'the buyers are refunded by the confirmation itself');
  assert.equal(calls.deleted.some((p) => p.startsWith(`delivered_paid/${CHAT}/`)), true, JSON.stringify(calls.deleted));
});
