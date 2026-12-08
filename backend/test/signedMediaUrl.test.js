import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  buildSignedUrlParts,
  chatIdIncludesUid,
  isSignableMediaPath,
  chatScopedMediaPath,
  objectPathFromDownloadUrl,
  signStorageUrl,
  SIGNED_URL_ALGORITHM,
  SIGNED_URL_MAX_TTL_SECONDS
} from '../src/signedMediaUrl.js';

// A throwaway key generated here: the test proves the signature, not that a real service
// account works. No network, no secret in the repo.
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const PRIVATE_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' });
const PUBLIC_PEM = publicKey.export({ type: 'spki', format: 'pem' });

const BUCKET = 'huh-test.appspot.com';
const CLIENT_EMAIL = 'signer@huh-test.iam.gserviceaccount.com';
const NOW = Date.UTC(2026, 11, 7, 10, 0, 0);

function verifySignedUrl({ url, bucket, objectPath, clientEmail, ttlSeconds, nowMs }) {
  const parsed = new URL(url);
  const signature = parsed.searchParams.get('X-Goog-Signature');
  assert.ok(signature, 'the URL carries a signature');
  const parts = buildSignedUrlParts({ bucket, objectPath, clientEmail, ttlSeconds, nowMs });
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(parts.stringToSign, 'utf8');
  verifier.end();
  assert.equal(verifier.verify(PUBLIC_PEM, Buffer.from(signature, 'hex')), true);
  return { parsed, parts, signature };
}

test('a chat media URL verifies against the public half of the signing key', () => {
  const objectPath = 'private_chats/uidA_uidB/uidA/msg1.jpg';
  const signed = signStorageUrl({
    bucket: BUCKET,
    objectPath,
    clientEmail: CLIENT_EMAIL,
    privateKey: PRIVATE_PEM,
    ttlSeconds: 600,
    nowMs: NOW
  });
  const { parsed, parts } = verifySignedUrl({
    url: signed.url,
    bucket: BUCKET,
    objectPath,
    clientEmail: CLIENT_EMAIL,
    ttlSeconds: 600,
    nowMs: NOW
  });

  assert.equal(parsed.hostname, `${BUCKET}.storage.googleapis.com`);
  assert.equal(parsed.pathname, `/${objectPath}`);
  assert.equal(parsed.searchParams.get('X-Goog-Algorithm'), SIGNED_URL_ALGORITHM);
  assert.equal(parsed.searchParams.get('X-Goog-Expires'), '600');
  assert.equal(parsed.searchParams.get('X-Goog-SignedHeaders'), 'host');
  assert.equal(parsed.searchParams.get('X-Goog-Date'), '20261207T100000Z');
  assert.equal(
    parsed.searchParams.get('X-Goog-Credential'),
    `${CLIENT_EMAIL}/20261207/auto/storage/goog4_request`
  );
  assert.match(parts.canonicalRequest, /^GET\n\/huh-test\.appspot\.com\/private_chats\//);
  assert.equal(signed.expiresAtMs, NOW + 600_000);
  assert.equal(signed.objectPath, objectPath);
});

test('the signature is over this object path and this expiry, not any other', () => {
  const signed = signStorageUrl({
    bucket: BUCKET,
    objectPath: 'private_chats/uidA_uidB/uidA/msg1.jpg',
    clientEmail: CLIENT_EMAIL,
    privateKey: PRIVATE_PEM,
    ttlSeconds: 600,
    nowMs: NOW
  });
  const signature = new URL(signed.url).searchParams.get('X-Goog-Signature');

  for (const other of [
    { objectPath: 'private_chats/uidA_uidB/uidA/msg2.jpg', ttlSeconds: 600 },
    { objectPath: 'private_chats/uidA_uidB/uidA/msg1.jpg', ttlSeconds: 3600 }
  ]) {
    const parts = buildSignedUrlParts({ bucket: BUCKET, clientEmail: CLIENT_EMAIL, nowMs: NOW, ...other });
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(parts.stringToSign, 'utf8');
    verifier.end();
    assert.equal(verifier.verify(PUBLIC_PEM, Buffer.from(signature, 'hex')), false);
  }
});

test('a path segment with a space or a slash is encoded the way the canonical request expects', () => {
  const objectPath = 'private_chats/uidA_uidB/uidA/msg 1+2.jpg';
  const signed = signStorageUrl({
    bucket: BUCKET,
    objectPath,
    clientEmail: CLIENT_EMAIL,
    privateKey: PRIVATE_PEM,
    ttlSeconds: 60,
    nowMs: NOW
  });
  assert.match(signed.url, /msg%201%2B2\.jpg\?/);
  verifySignedUrl({ url: signed.url, bucket: BUCKET, objectPath, clientEmail: CLIENT_EMAIL, ttlSeconds: 60, nowMs: NOW });
});

test('a ttl outside the allowed window is refused rather than signed', () => {
  const base = {
    bucket: BUCKET,
    objectPath: 'private_chats/a_b/a/x.jpg',
    clientEmail: CLIENT_EMAIL,
    privateKey: PRIVATE_PEM,
    nowMs: NOW
  };
  for (const ttlSeconds of [0, -1, SIGNED_URL_MAX_TTL_SECONDS + 1]) {
    assert.throws(() => signStorageUrl({ ...base, ttlSeconds }), /ttlSeconds out of range/);
  }
  assert.throws(() => signStorageUrl({ ...base, ttlSeconds: 600, privateKey: '' }), /private_key/);
  assert.throws(() => signStorageUrl({ ...base, ttlSeconds: 600, objectPath: '' }), /object path/);
});

test('membership is derived from the chat id exactly as storage.rules does it', () => {
  const chatId = 'uidA_uidB';
  assert.equal(chatIdIncludesUid(chatId, 'uidA'), true);
  assert.equal(chatIdIncludesUid(chatId, 'uidB'), true);
  assert.equal(chatIdIncludesUid(chatId, 'uidC'), false);
  // Not a participant just because their uid appears inside someone else's.
  assert.equal(chatIdIncludesUid(chatId, 'uid'), false);
  assert.equal(chatIdIncludesUid('uidA', 'uidA'), false);
  assert.equal(chatIdIncludesUid('uidA_uidB_uidC', 'uidA'), false);
  assert.equal(chatIdIncludesUid('', 'uidA'), false);
  assert.equal(chatIdIncludesUid(chatId, ''), false);
});

test('paid media is never signable, and only chat media is', () => {
  assert.equal(isSignableMediaPath('private_chats/a_b/a/x.jpg'), true);
  assert.equal(isSignableMediaPath('delivered_paid/a_b/x.jpg'), true);
  assert.equal(isSignableMediaPath('paid_media/a_b/a/x.jpg'), false);
  assert.equal(isSignableMediaPath('/paid_media/a_b/a/x.jpg'), false);
  assert.equal(isSignableMediaPath('avatars/a/x.jpg'), false);
  assert.equal(isSignableMediaPath(''), false);
  assert.equal(isSignableMediaPath(null), false);
});

test('an old message keeps its object path when only a download URL is stored', () => {
  assert.equal(
    objectPathFromDownloadUrl(
      'https://firebasestorage.googleapis.com/v0/b/huh-test.appspot.com/o/private_chats%2FuidA_uidB%2FuidA%2Fmsg1.jpg?alt=media&token=abc',
      BUCKET
    ),
    'private_chats/uidA_uidB/uidA/msg1.jpg'
  );
  assert.equal(
    objectPathFromDownloadUrl(
      `https://${BUCKET}.storage.googleapis.com/private_chats/uidA_uidB/uidA/msg1.jpg`,
      BUCKET
    ),
    'private_chats/uidA_uidB/uidA/msg1.jpg'
  );
  assert.equal(objectPathFromDownloadUrl('https://example.invalid/x.jpg', BUCKET), '');
  assert.equal(objectPathFromDownloadUrl('data:image/jpeg;base64,AAAA', BUCKET), '');
  assert.equal(objectPathFromDownloadUrl(null, BUCKET), '');
});

test('a signable path is only signable for the chat and message it belongs to', () => {
  const chat = 'uidA_uidB';
  // The shapes the app and the backend actually write.
  assert.equal(chatScopedMediaPath({ chatId: chat, messageId: 'msg1', objectPath: `${'private_chats'}/${chat}/uidA/msg1.jpg` }), true);
  assert.equal(chatScopedMediaPath({ chatId: chat, messageId: 'msg1', objectPath: `delivered_paid/${chat}/msg1.jpg` }), true);
  assert.equal(chatScopedMediaPath({ chatId: chat, messageId: 'msg1', objectPath: `delivered_paid/${chat}/msg1_v2.jpg` }), true);
  // Another chat's object, with a perfectly well-formed path of its own.
  assert.equal(chatScopedMediaPath({ chatId: chat, messageId: 'msg1', objectPath: 'private_chats/uidA_uidC/uidA/msg1.jpg' }), false);
  assert.equal(chatScopedMediaPath({ chatId: chat, messageId: 'msg1', objectPath: 'delivered_paid/uidA_uidC/msg1.jpg' }), false);
  // This chat, this sender, but a different message: one message may not borrow another's bytes.
  assert.equal(chatScopedMediaPath({ chatId: chat, messageId: 'msg1', objectPath: `private_chats/${chat}/uidA/msg10.jpg` }), false);
  assert.equal(chatScopedMediaPath({ chatId: chat, messageId: 'msg1', objectPath: `delivered_paid/${chat}/msg10.jpg` }), false);
  // Prefix lookalikes that are not the same folder.
  assert.equal(chatScopedMediaPath({ chatId: chat, messageId: 'msg1', objectPath: `private_chats/${chat}x/uidA/msg1.jpg` }), false);
  // Nested folders under the chat prefix are not the shape either.
  assert.equal(chatScopedMediaPath({ chatId: chat, messageId: 'msg1', objectPath: `private_chats/${chat}/uidA/deeper/msg1.jpg` }), false);
  assert.equal(chatScopedMediaPath({ chatId: chat, messageId: 'msg1', objectPath: '' }), false);
  assert.equal(chatScopedMediaPath({}), false);
});

test('a download URL naming another bucket yields no object path', () => {
  assert.equal(
    objectPathFromDownloadUrl(
      'https://firebasestorage.googleapis.com/v0/b/someone-elses-bucket/o/private_chats%2FuidA_uidB%2FuidA%2Fmsg1.jpg?alt=media',
      BUCKET
    ),
    ''
  );
  assert.equal(
    objectPathFromDownloadUrl(
      `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/private_chats%2FuidA_uidB%2FuidA%2Fmsg1.jpg?alt=media`,
      BUCKET
    ),
    'private_chats/uidA_uidB/uidA/msg1.jpg'
  );
});
