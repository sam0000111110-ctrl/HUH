// A takedown removes the image's derivatives too, and nothing can be signed for them afterwards.
//
// The derivatives are named by no document: they are derived from the original's folder and the
// message id, which is why removing an image used to leave a readable thumbnail behind it.
// `storage.rules` lets a participant read their own `private_chats/` folder, so a modified client
// could still fetch the thumbnail of content moderation had removed. The original's own removal is
// left exactly as it was; this file only pins what the derivatives do.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { takedownPaidMedia } from '../src/paidMediaTakedown.js';
import { derivativePathsForMessage } from '../src/mediaDerivatives.js';
import { resolveChatMediaUrl } from '../src/chatMediaAccess.js';
import { cascadeConfirmedChatMediaViolation } from '../src/chatMediaViolation.js';

const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const PRIVATE_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' });

const BUCKET = 'huh-test.appspot.com';
const SIGNER = 'signer@huh-test.iam.gserviceaccount.com';
const CHAT = 'uidBuyer1_uidSeller1';
const MSG = 'msg_img_1';
const FREE = `private_chats/${CHAT}/uidSeller1/${MSG}.jpg`;
const PAID = `paid_media/${CHAT}/uidSeller1/${MSG}.jpg`;
const THUMB = `private_chats/${CHAT}/uidSeller1/${MSG}.thumb.webp`;
const FULL = `private_chats/${CHAT}/uidSeller1/${MSG}.full.webp`;
const PAID_THUMB = `paid_thumbs/${CHAT}/${MSG}.webp`;

/**
 * A bridge over an in-memory document map, and a storage that records every DELETE. `failDelete`
 * names paths whose deletion comes back 500, which is the case a takedown must not call a success.
 */
function world({ messageFields = null, protectedFields = null, failDelete = () => false } = {}) {
  const docs = new Map([[`private_chats/${CHAT}`, { participantIds: ['uidBuyer1', 'uidSeller1'] }]]);
  if (messageFields) docs.set(`private_chats/${CHAT}/messages/${MSG}`, messageFields);
  if (protectedFields) docs.set(`private_chats/${CHAT}/protected/${MSG}`, protectedFields);
  const deleted = [];
  const bridge = {
    getDocument: async ({ path }) => (docs.has(path) ? { exists: true, fields: docs.get(path) } : { exists: false, fields: {} }),
    setDocument: async ({ path, fields }) => {
      docs.set(path, { ...(docs.get(path) || {}), ...fields });
      return { ok: true };
    },
    deleteDocument: async ({ path }) => {
      docs.delete(path);
      return { ok: true };
    },
    getProjectId: () => 'huh-test',
    getStorageBucket: () => BUCKET,
    getStorageSigner: () => ({ clientEmail: SIGNER, privateKey: PRIVATE_PEM }),
    getAccessTokenForScope: async () => 'scoped_tok'
  };
  const fetchImpl = async (url, init = {}) => {
    if (String(init.method || 'GET').toUpperCase() !== 'DELETE') {
      return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
    }
    const objectPath = decodeURIComponent(String(url).split('/o/')[1].split('?')[0]);
    if (failDelete(objectPath)) return { ok: false, status: 500, json: async () => ({}), text: async () => '' };
    deleted.push(objectPath);
    return { ok: true, status: 204, json: async () => ({}), text: async () => '' };
  };
  return { docs, deleted, bridge, fetchImpl };
}

/** A ledger that records the audit rows and the refund sweep without a database behind it. */
function fakeLedger({ refunds = [] } = {}) {
  const audits = [];
  const swept = [];
  return {
    audits,
    swept,
    recordModerationTakedownAudit: async (args) => {
      audits.push(args);
      return { ok: true };
    },
    refundTakenDownPaidMedia: async (args) => {
      swept.push(args);
      return { refunds, skipped: [], owed: [], owedCoins: 0 };
    }
  };
}

/** The existence probe the signing route asks before it signs a derivative. */
function probe(present) {
  const asked = [];
  const fn = async (path) => {
    asked.push(path);
    return present.includes(path);
  };
  fn.asked = asked;
  return fn;
}

const sign = (bridge, { variant, objectExists }) => resolveChatMediaUrl({
  adminBridge: bridge,
  uid: 'uidBuyer1',
  chatId: CHAT,
  messageId: MSG,
  variant,
  objectExists
});

test('a taken-down free image leaves nothing behind: original, thumbnail and full copy all go', async () => {
  const { bridge, fetchImpl, deleted, docs } = world({
    messageFields: { senderId: 'uidSeller1', recipientId: 'uidBuyer1', mediaStoragePath: FREE }
  });
  const ledger = fakeLedger();
  const out = await takedownPaidMedia({ adminBridge: bridge, fetchImpl, chatId: CHAT, messageId: MSG, ledger, actorUid: 'admin_a' });

  // The original is the object a participant could still open: a takedown that leaves it is not one.
  assert.deepEqual([...out.removedObjects].sort(), [FREE].sort(), JSON.stringify(out));
  assert.deepEqual([...out.removedDerivatives].sort(), [FULL, THUMB].sort(), JSON.stringify(out));
  for (const objectPath of [FREE, THUMB, FULL]) {
    assert.equal(deleted.includes(objectPath), true, `${objectPath} was deleted`);
  }
  assert.equal(ledger.audits[0].details.removedObjects.includes(FREE), true, 'the audit row records the original');
  assert.equal(docs.get(`private_chats/${CHAT}/messages/${MSG}`).mediaRemovedByModeration, true, 'tombstoned');
});

test('after the takedown the thumbnail and the full copy cannot be signed', async () => {
  const { bridge, fetchImpl } = world({
    messageFields: { senderId: 'uidSeller1', recipientId: 'uidBuyer1', mediaStoragePath: FREE }
  });
  // Before: all three sign, so the refusal below is the takedown's doing and not a fixture that was
  // never there.
  const beforeThumb = await sign(bridge, { variant: 'thumb', objectExists: probe([THUMB]) });
  assert.equal(beforeThumb.ok, true, JSON.stringify(beforeThumb));
  assert.match(beforeThumb.url, new RegExp(`${MSG}\\.thumb\\.webp`));
  const beforeFull = await sign(bridge, { variant: 'full', objectExists: probe([FULL]) });
  assert.equal(beforeFull.ok, true, JSON.stringify(beforeFull));
  const beforeOriginal = await sign(bridge, { variant: '', objectExists: probe([THUMB, FULL]) });
  assert.equal(beforeOriginal.ok, true, JSON.stringify(beforeOriginal));
  assert.match(beforeOriginal.url, new RegExp(`${MSG}\\.jpg`));

  await takedownPaidMedia({ adminBridge: bridge, fetchImpl, chatId: CHAT, messageId: MSG, ledger: fakeLedger(), actorUid: 'admin_a' });

  for (const variant of ['thumb', 'full', '']) {
    const exists = probe([THUMB, FULL]);
    const after = await sign(bridge, { variant, objectExists: exists });
    assert.equal(after.ok, false, `${variant} is refused after the takedown`);
    assert.equal(after.code, 'CHAT_MEDIA_REMOVED', JSON.stringify(after));
    assert.equal(after.status, 410);
    assert.deepEqual(exists.asked, [], `no storage probe for a removed message (${variant})`);
  }
});

test('a taken-down paid image loses its thumbnail, and the buyers are still refunded', async () => {
  const { bridge, fetchImpl, deleted } = world({
    messageFields: { senderId: 'uidSeller1', recipientId: 'uidBuyer1', hasPaidMedia: true, mediaStoragePath: PAID },
    protectedFields: {
      senderId: 'uidSeller1',
      recipientId: 'uidBuyer1',
      mediaStoragePath: PAID,
      mediaUri: `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(PAID)}?alt=media`
    }
  });
  const ledger = fakeLedger({ refunds: [{ buyerUid: 'uidBuyer1', refundedCoins: 500 }] });
  const out = await cascadeConfirmedChatMediaViolation({
    adminBridge: bridge,
    fetchImpl,
    ledger,
    chatId: CHAT,
    messageId: MSG,
    actorUid: 'admin_a'
  });

  assert.equal(out.removed, true, JSON.stringify(out));
  assert.equal(out.removedDerivatives.includes(PAID_THUMB), true, JSON.stringify(out.removedDerivatives));
  assert.equal(deleted.includes(PAID_THUMB), true, 'the paid thumbnail object was deleted');
  assert.equal(deleted.includes(PAID), true, 'the gated original was deleted');
  // The refund path is not the derivative path: one confirmation, one sweep, one buyer paid.
  assert.equal(ledger.swept.length, 1, 'the sweep still runs exactly once');
  assert.equal(out.refundedBuyers, 1);
  assert.equal(out.refundedCoins, 500);
  assert.equal(ledger.audits.length, 1, 'one removal, one audit row');
  assert.equal(ledger.audits[0].details.removedDerivatives.includes(PAID_THUMB), true, 'the row records the derivative');
});

test('after a paid takedown the paid thumbnail cannot be signed before a charge, and neither can the original', async () => {
  const { bridge, fetchImpl } = world({
    messageFields: { senderId: 'uidSeller1', recipientId: 'uidBuyer1', hasPaidMedia: true, mediaStoragePath: PAID },
    protectedFields: {
      senderId: 'uidSeller1',
      recipientId: 'uidBuyer1',
      mediaStoragePath: PAID,
      mediaUri: `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(PAID)}?alt=media`
    }
  });
  // Before the takedown the buyer sees the thumbnail and never the image: that is the paid rule.
  const before = await sign(bridge, { variant: 'thumb', objectExists: probe([PAID_THUMB]) });
  assert.equal(before.ok, true, JSON.stringify(before));
  assert.match(before.url, new RegExp(`paid_thumbs/${CHAT}/${MSG}\\.webp`));
  const beforeFull = await sign(bridge, { variant: 'full', objectExists: probe([PAID_THUMB]) });
  assert.equal(beforeFull.ok, false, 'a paid image has no full derivative to sign');

  await cascadeConfirmedChatMediaViolation({
    adminBridge: bridge, fetchImpl, ledger: fakeLedger(), chatId: CHAT, messageId: MSG, actorUid: 'admin_a'
  });

  for (const variant of ['thumb', 'full', '']) {
    const exists = probe([PAID_THUMB, PAID]);
    const after = await sign(bridge, { variant, objectExists: exists });
    assert.equal(after.ok, false, `variant "${variant}" is refused after the takedown`);
    assert.equal(after.code, 'CHAT_MEDIA_REMOVED', JSON.stringify(after));
    assert.deepEqual(exists.asked, [], 'nothing is probed for a removed message');
  }
});

test('a derivative that cannot be deleted fails the takedown instead of leaving it readable', async () => {
  const { bridge, fetchImpl } = world({
    messageFields: { senderId: 'uidSeller1', recipientId: 'uidBuyer1', mediaStoragePath: FREE },
    failDelete: (objectPath) => objectPath === THUMB
  });
  const ledger = fakeLedger();
  await assert.rejects(
    () => takedownPaidMedia({ adminBridge: bridge, fetchImpl, chatId: CHAT, messageId: MSG, ledger, actorUid: 'admin_a' }),
    (err) => err.code === 'MEDIA_TAKEDOWN_FAILED'
  );
  assert.equal(ledger.audits.length, 0, 'a removal that did not finish writes no row');
});

test('the derivative list a takedown works from is the pipeline paths and nothing else', () => {
  assert.deepEqual(derivativePathsForMessage({ chatId: CHAT, messageId: MSG, objectPath: FREE, senderUid: 'uidSeller1' }).sort(), [FULL, THUMB].sort());
  assert.deepEqual(derivativePathsForMessage({ chatId: CHAT, messageId: MSG, objectPath: PAID, senderUid: 'uidSeller1' }).sort(), [FULL, PAID_THUMB, THUMB].sort());
  assert.deepEqual(derivativePathsForMessage({ chatId: CHAT, messageId: MSG, objectPath: PAID }), [PAID_THUMB]);
  // A message id or chat id that is not one names no path: the takedown deletes from this list.
  assert.deepEqual(derivativePathsForMessage({ chatId: CHAT, messageId: '../messages/other' }), []);
  assert.deepEqual(derivativePathsForMessage({ chatId: 'a/b', messageId: MSG }), []);
  assert.deepEqual(derivativePathsForMessage({ chatId: '', messageId: MSG }), []);
});
