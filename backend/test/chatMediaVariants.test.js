// The signed-URL route with a variant named: which object gets signed, and what a paid image still
// refuses to hand out before the charge.
//
// The rule this file exists for is one sentence long: a buyer may see a paid image's thumbnail
// before paying and may never see the image itself. Everything else here is the free chat image,
// where a variant is a bandwidth choice and a missing derivative falls back to the original.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { resolveChatMediaUrl } from '../src/chatMediaAccess.js';
import { buildSignedUrlParts } from '../src/signedMediaUrl.js';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const PRIVATE_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' });
const PUBLIC_PEM = publicKey.export({ type: 'spki', format: 'pem' });

const BUCKET = 'huh-test.appspot.com';
const NOW = Date.UTC(2026, 11, 20, 10, 0, 0);
const CHAT_ID = 'uidA_uidB';

function fakeBridge({ participants = ['uidA', 'uidB'], message = null } = {}) {
  const reads = [];
  return {
    reads,
    async getDocument({ path }) {
      reads.push(path);
      if (path === `private_chats/${CHAT_ID}`) return { exists: true, fields: { participantIds: participants } };
      if (path === `private_chats/${CHAT_ID}/messages/msg1`) return message ? { exists: true, fields: message } : { exists: false, fields: {} };
      return { exists: false, fields: {} };
    },
    getStorageBucket: () => BUCKET,
    getStorageSigner: () => ({ clientEmail: 'signer@huh-test.iam.gserviceaccount.com', privateKey: PRIVATE_PEM })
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

/** An existence answer that records what it was asked about. */
function existing(paths) {
  const asked = [];
  const fn = async (path) => {
    asked.push(path);
    return paths.includes(path);
  };
  fn.asked = asked;
  return fn;
}

const FREE = `private_chats/${CHAT_ID}/uidA/msg1.jpg`;
const FREE_THUMB = `private_chats/${CHAT_ID}/uidA/msg1.thumb.webp`;
const FREE_FULL = `private_chats/${CHAT_ID}/uidA/msg1.full.webp`;
const PAID = `paid_media/${CHAT_ID}/uidB/msg1.jpg`;
const PAID_THUMB = `paid_thumbs/${CHAT_ID}/msg1.webp`;

test('a free image is signed at its thumbnail when the derivative is there', async () => {
  const bridge = fakeBridge({ message: { mediaStoragePath: FREE } });
  const exists = existing([FREE_THUMB]);
  const res = await resolveChatMediaUrl({
    adminBridge: bridge, uid: 'uidB', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW, variant: 'thumb', objectExists: exists
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.objectPath, FREE_THUMB);
  assert.equal(res.variant, 'thumb');
  assert.equal(verify(res.url, FREE_THUMB), true);
  assert.deepEqual(exists.asked, [FREE_THUMB]);
});

test('a missing derivative falls back to the original rather than failing the image', async () => {
  const bridge = fakeBridge({ message: { mediaStoragePath: FREE } });
  const res = await resolveChatMediaUrl({
    adminBridge: bridge, uid: 'uidB', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW, variant: 'thumb', objectExists: existing([])
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.objectPath, FREE);
  assert.equal(res.variant, undefined);
});

test('the re-encoded full image is signed when it is asked for and stored', async () => {
  const bridge = fakeBridge({ message: { mediaStoragePath: FREE } });
  const res = await resolveChatMediaUrl({
    adminBridge: bridge, uid: 'uidA', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW, variant: 'full', objectExists: existing([FREE_FULL])
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.objectPath, FREE_FULL);
  assert.equal(res.variant, 'full');
});

test('a paid image hands the buyer its thumbnail before the charge', async () => {
  const bridge = fakeBridge({ message: { mediaStoragePath: PAID, mediaPriceCoins: 40, senderId: 'uidB' } });
  const exists = existing([PAID_THUMB]);
  const res = await resolveChatMediaUrl({
    adminBridge: bridge, uid: 'uidA', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW, variant: 'thumb', objectExists: exists
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.objectPath, PAID_THUMB);
  assert.equal(res.variant, 'thumb');
  assert.equal(verify(res.url, PAID_THUMB), true);
  assert.deepEqual(exists.asked, [PAID_THUMB]);
});

test('the paid image itself is not signed before the charge, with or without a variant', async () => {
  const bridge = fakeBridge({ message: { mediaStoragePath: PAID, mediaPriceCoins: 40, senderId: 'uidB' } });
  for (const variant of ['', 'full', 'original', 'thumb']) {
    // 'thumb' with no thumbnail stored must fall through to the same refusal, not to the original.
    const res = await resolveChatMediaUrl({
      adminBridge: bridge, uid: 'uidA', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW, variant, objectExists: existing([])
    });
    assert.equal(res.ok, false, `variant ${variant} was signed`);
    assert.equal(res.code, 'CHAT_MEDIA_NOT_SIGNABLE', `variant ${variant}`);
  }
});

test('a paid image\'s full copy is never a derivative, whatever is on disk', async () => {
  const bridge = fakeBridge({ message: { mediaStoragePath: PAID, mediaPriceCoins: 40, senderId: 'uidB' } });
  const exists = existing([`paid_thumbs/${CHAT_ID}/msg1.full.webp`]);
  const res = await resolveChatMediaUrl({
    adminBridge: bridge, uid: 'uidA', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW, variant: 'full', objectExists: exists
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'CHAT_MEDIA_NOT_SIGNABLE');
  assert.deepEqual(exists.asked, []);
});

test('a taken-down image has no thumbnail either', async () => {
  const bridge = fakeBridge({ message: { mediaStoragePath: FREE, mediaRemovedByModeration: true } });
  const exists = existing([FREE_THUMB]);
  const res = await resolveChatMediaUrl({
    adminBridge: bridge, uid: 'uidB', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW, variant: 'thumb', objectExists: exists
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'CHAT_MEDIA_REMOVED');
  assert.deepEqual(exists.asked, []);
});

test('a block reaches the thumbnail too', async () => {
  const bridge = fakeBridge({ message: { mediaStoragePath: FREE } });
  const exists = existing([FREE_THUMB]);
  const res = await resolveChatMediaUrl({
    adminBridge: bridge,
    uid: 'uidB',
    chatId: CHAT_ID,
    messageId: 'msg1',
    nowMs: NOW,
    variant: 'thumb',
    objectExists: exists,
    isBlocked: async () => true
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'CHAT_MEDIA_BLOCKED');
  assert.deepEqual(exists.asked, []);
});

test('a derivative is never signed for a chat the message does not belong to', async () => {
  const bridge = fakeBridge({ message: { mediaStoragePath: 'private_chats/uidA_uidC/uidA/msg1.jpg' } });
  const exists = existing([`private_chats/${CHAT_ID}/uidA/msg1.thumb.webp`]);
  const res = await resolveChatMediaUrl({
    adminBridge: bridge, uid: 'uidA', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW, variant: 'thumb', objectExists: exists
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'CHAT_MEDIA_PATH_NOT_IN_CHAT');
  assert.deepEqual(exists.asked, []);
});

test('with no variant named, the answer is the original object and nothing else is asked', async () => {
  const bridge = fakeBridge({ message: { mediaStoragePath: FREE } });
  const exists = existing([FREE_THUMB]);
  const res = await resolveChatMediaUrl({
    adminBridge: bridge, uid: 'uidB', chatId: CHAT_ID, messageId: 'msg1', nowMs: NOW, objectExists: exists
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.objectPath, FREE);
  assert.deepEqual(exists.asked, []);
  const parts = buildSignedUrlParts({
    bucket: BUCKET,
    objectPath: FREE,
    clientEmail: 'signer@huh-test.iam.gserviceaccount.com',
    ttlSeconds: 600,
    nowMs: NOW
  });
  const expected = `https://${parts.host}/${FREE}?${parts.canonicalQuery}&X-Goog-Signature=${new URL(res.url).searchParams.get('X-Goog-Signature')}`;
  assert.equal(res.url, expected);
});
