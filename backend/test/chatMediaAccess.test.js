import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { resolveChatMediaUrl } from '../src/chatMediaAccess.js';
import { buildSignedUrlParts } from '../src/signedMediaUrl.js';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const PRIVATE_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' });
const PUBLIC_PEM = publicKey.export({ type: 'spki', format: 'pem' });

const BUCKET = 'huh-test.appspot.com';
const NOW = Date.UTC(2026, 11, 7, 10, 0, 0);
const CHAT_ID = 'uidA_uidB';

/** A bridge with the two documents this path reads, and a count of what was asked for. */
function fakeBridge({ participants = ['uidA', 'uidB'], chatExists = true, message = null, signer = true } = {}) {
  const reads = [];
  return {
    reads,
    async getDocument({ path }) {
      reads.push(path);
      if (path === `private_chats/${CHAT_ID}`) {
        if (!chatExists) return { exists: false, fields: {} };
        return { exists: true, fields: participants ? { participantIds: participants } : {} };
      }
      if (path === `private_chats/${CHAT_ID}/messages/msg1`) {
        return message ? { exists: true, fields: message } : { exists: false, fields: {} };
      }
      return { exists: false, fields: {} };
    },
    getStorageBucket: () => BUCKET,
    getStorageSigner: () => (signer ? { clientEmail: 'signer@huh-test.iam.gserviceaccount.com', privateKey: PRIVATE_PEM } : null)
  };
}

function verify(url, objectPath) {
  const parsed = new URL(url);
  const signature = parsed.searchParams.get('X-Goog-Signature');
  const parts = buildSignedUrlParts({
    bucket: BUCKET,
    objectPath,
    clientEmail: 'signer@huh-test.iam.gserviceaccount.com',
    ttlSeconds: 600,
    nowMs: NOW
  });
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(parts.stringToSign, 'utf8');
  verifier.end();
  return verifier.verify(PUBLIC_PEM, Buffer.from(signature, 'hex'));
}

test('a participant gets a signed URL for the stored object path, and it verifies', async () => {
  const bridge = fakeBridge({ message: { mediaStoragePath: 'private_chats/uidA_uidB/uidA/msg1.jpg' } });
  const res = await resolveChatMediaUrl({ adminBridge: bridge, uid: 'uidA', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.objectPath, 'private_chats/uidA_uidB/uidA/msg1.jpg');
  assert.equal(res.expiresAtMs, NOW + 600_000);
  assert.equal(verify(res.url, res.objectPath), true);
  assert.deepEqual(bridge.reads, [`private_chats/${CHAT_ID}`, `private_chats/${CHAT_ID}/messages/msg1`]);
});

test('the other participant gets the same treatment', async () => {
  const bridge = fakeBridge({ message: { mediaStoragePath: 'private_chats/uidA_uidB/uidB/msg1.jpg' } });
  const res = await resolveChatMediaUrl({ adminBridge: bridge, uid: 'uidB', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW });
  assert.equal(res.ok, true, JSON.stringify(res));
});

test('a caller who is not in the chat id is refused before any document is read', async () => {
  const bridge = fakeBridge({ message: { mediaStoragePath: 'private_chats/uidA_uidB/uidA/msg1.jpg' } });
  for (const [uid, chatId] of [['uidC', CHAT_ID], ['uid', CHAT_ID], ['uidA', 'uidA'], ['uidA', 'uidA_uidB_uidC']]) {
    const res = await resolveChatMediaUrl({ adminBridge: bridge, uid, chatId, messageId: 'msg1', nowMs: NOW });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'CHAT_MEDIA_NOT_A_PARTICIPANT');
    assert.equal(res.status, 403);
  }
  assert.deepEqual(bridge.reads, [], 'a refusal must not read the chat or the message');
});

test('a chat document that names someone else is a refusal, not a second opinion', async () => {
  const bridge = fakeBridge({ participants: ['uidA', 'uidC'], message: { mediaStoragePath: 'private_chats/uidA_uidB/uidA/msg1.jpg' } });
  const res = await resolveChatMediaUrl({ adminBridge: bridge, uid: 'uidA', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'CHAT_MEDIA_MEMBERSHIP_MISMATCH');
  assert.equal(res.detail.derived, 'uidA_uidB');
  assert.equal(res.detail.document, 'uidA_uidC');
  assert.equal(bridge.reads.length, 1, 'the message is not read once membership disagrees');
});

test('a chat with no participantIds cannot be verified and is refused', async () => {
  const bridge = fakeBridge({ participants: null, message: { mediaStoragePath: 'private_chats/uidA_uidB/uidA/msg1.jpg' } });
  const res = await resolveChatMediaUrl({ adminBridge: bridge, uid: 'uidA', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'CHAT_MEDIA_MEMBERSHIP_UNKNOWN');
  assert.equal(res.status, 403);
});

test('paid media is never signed', async () => {
  const bridge = fakeBridge({ message: { mediaStoragePath: 'paid_media/uidA_uidB/uidA/msg1.jpg' } });
  const res = await resolveChatMediaUrl({ adminBridge: bridge, uid: 'uidA', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'CHAT_MEDIA_NOT_SIGNABLE');
  assert.equal(res.status, 404);
});

test('a message with nothing to deliver is refused the same way', async () => {
  const bridge = fakeBridge({ message: { text: 'hello' } });
  const res = await resolveChatMediaUrl({ adminBridge: bridge, uid: 'uidA', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'CHAT_MEDIA_NOT_SIGNABLE');
});

test('an old message that only has a download URL signs its object path, not its token', async () => {
  const bridge = fakeBridge({
    message: {
      mediaUri: `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/private_chats%2FuidA_uidB%2FuidA%2Fmsg1.jpg?alt=media&token=old`
    }
  });
  const res = await resolveChatMediaUrl({ adminBridge: bridge, uid: 'uidA', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.objectPath, 'private_chats/uidA_uidB/uidA/msg1.jpg');
  assert.equal(res.url.includes('token=old'), false);
  assert.equal(verify(res.url, res.objectPath), true);
});

test('a missing message is a 404, and a malformed message id never reaches a document path', async () => {
  const bridge = fakeBridge({ message: null });
  const missing = await resolveChatMediaUrl({ adminBridge: bridge, uid: 'uidA', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW });
  assert.equal(missing.code, 'CHAT_MEDIA_MESSAGE_NOT_FOUND');
  assert.equal(missing.status, 404);

  for (const bad of ['../users/uidA', 'msg 1', '', 'msg/1']) {
    const res = await resolveChatMediaUrl({ adminBridge: bridge, uid: 'uidA', chatId: CHAT_ID, messageId: bad, nowMs: NOW });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'CHAT_MEDIA_BAD_MESSAGE_ID', bad);
  }
  assert.equal(bridge.reads.filter((p) => p.includes('messages')).length, 1, 'only the well-formed id was read');
});

test('an unconfigured signer refuses instead of answering without a URL', async () => {
  const bridge = fakeBridge({ message: { mediaStoragePath: 'private_chats/uidA_uidB/uidA/msg1.jpg' }, signer: false });
  const res = await resolveChatMediaUrl({ adminBridge: bridge, uid: 'uidA', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'CHAT_MEDIA_SIGNER_UNAVAILABLE');
  assert.equal(res.status, 503);
});

test('a Firestore failure is a 503, not a signed URL', async () => {
  const bridge = {
    async getDocument() {
      throw new Error('firestore down');
    },
    getStorageBucket: () => BUCKET,
    getStorageSigner: () => ({ clientEmail: 'signer@huh-test.iam.gserviceaccount.com', privateKey: PRIVATE_PEM })
  };
  const res = await resolveChatMediaUrl({ adminBridge: bridge, uid: 'uidA', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'CHAT_MEDIA_CHAT_LOOKUP_FAILED');
  assert.equal(res.status, 503);
});

test('a message that names another chat\'s object is refused, not signed', async () => {
  const bridge = fakeBridge({ message: { mediaStoragePath: 'private_chats/uidA_uidC/uidA/msg1.jpg' } });
  const res = await resolveChatMediaUrl({ adminBridge: bridge, uid: 'uidA', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'CHAT_MEDIA_PATH_NOT_IN_CHAT');
  assert.equal(res.status, 403);
  assert.equal(res.url, undefined);
});

test('a message that names another message\'s object in the same chat is refused', async () => {
  const bridge = fakeBridge({ message: { mediaStoragePath: `private_chats/${CHAT_ID}/uidA/msg2.jpg` } });
  const res = await resolveChatMediaUrl({ adminBridge: bridge, uid: 'uidA', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'CHAT_MEDIA_PATH_NOT_IN_CHAT');
});

test('a legacy download URL for another chat is refused after its path is read', async () => {
  const bridge = fakeBridge({
    message: { mediaUri: `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/private_chats%2FuidA_uidC%2FuidA%2Fmsg1.jpg?alt=media` }
  });
  const res = await resolveChatMediaUrl({ adminBridge: bridge, uid: 'uidA', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'CHAT_MEDIA_PATH_NOT_IN_CHAT');
});

test('the delivered copy of this chat and message is signable', async () => {
  const bridge = fakeBridge({ message: { mediaStoragePath: `delivered_paid/${CHAT_ID}/msg1.jpg` } });
  const res = await resolveChatMediaUrl({ adminBridge: bridge, uid: 'uidB', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.objectPath, `delivered_paid/${CHAT_ID}/msg1.jpg`);
  assert.equal(verify(res.url, res.objectPath), true);
});

test('a block between the two participants stops the media opening', async () => {
  const bridge = fakeBridge({ message: { mediaStoragePath: 'private_chats/uidA_uidB/uidA/msg1.jpg' } });

  const blocked = await resolveChatMediaUrl({
    adminBridge: bridge, uid: 'uidB', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW,
    isBlocked: async () => true
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'CHAT_MEDIA_BLOCKED');
  assert.equal(blocked.status, 403);
  assert.equal(blocked.url, undefined, 'nothing is signed for a blocked pair');

  // The same request with no block still signs, so the refusal is the block and not the fixture.
  const open = await resolveChatMediaUrl({
    adminBridge: bridge, uid: 'uidB', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW,
    isBlocked: async () => false
  });
  assert.equal(open.ok, true, JSON.stringify(open));

  // A failed block lookup refuses rather than guessing that nobody is blocked.
  const failed = await resolveChatMediaUrl({
    adminBridge: bridge, uid: 'uidB', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW,
    isBlocked: async () => { throw new Error('ledger down'); }
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'CHAT_MEDIA_BLOCK_LOOKUP_FAILED');
});

test('an image an admin took down is not signed any more', async () => {
  for (const fields of [
    { mediaStoragePath: 'private_chats/uidA_uidB/uidA/msg1.jpg', mediaRemovedByModeration: true },
    { mediaStoragePath: 'private_chats/uidA_uidB/uidA/msg1.jpg', deleted: true }
  ]) {
    const bridge = fakeBridge({ message: fields });
    const res = await resolveChatMediaUrl({ adminBridge: bridge, uid: 'uidB', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW });
    assert.equal(res.ok, false, JSON.stringify(res));
    assert.equal(res.code, 'CHAT_MEDIA_REMOVED');
    assert.equal(res.status, 410);
  }
});

test('a legacy mediaUri naming another bucket is never signed against ours', async () => {
  const foreign = 'https://firebasestorage.googleapis.com/v0/b/other-project.appspot.com/o/'
    + encodeURIComponent('private_chats/uidA_uidB/uidA/msg1.jpg') + '?alt=media&token=abc';
  const bridge = fakeBridge({ message: { mediaUri: foreign } });
  const res = await resolveChatMediaUrl({ adminBridge: bridge, uid: 'uidB', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'CHAT_MEDIA_NOT_SIGNABLE');
  assert.equal(res.url, undefined);

  // The same URL against our own bucket does resolve, so the bucket is what refused it.
  const ours = 'https://firebasestorage.googleapis.com/v0/b/' + BUCKET + '/o/'
    + encodeURIComponent('private_chats/uidA_uidB/uidA/msg1.jpg') + '?alt=media&token=abc';
  const okBridge = fakeBridge({ message: { mediaUri: ours } });
  const ok = await resolveChatMediaUrl({ adminBridge: okBridge, uid: 'uidB', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW });
  assert.equal(ok.ok, true, JSON.stringify(ok));
});
