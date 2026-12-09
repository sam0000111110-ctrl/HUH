// Moderation takedown for a paid image: the content disappears from Storage (gated
// originals, staged tiers and any delivered copies), the sender-only protected document
// is removed, and the chat message is tombstoned so buyers and the seller see that
// moderation removed it instead of a dead image.
import { CallEngineError } from './callEngine.js';
import { parseStorageDownloadUrl, paidTierObjectPath, PAID_MEDIA_PREFIX, DELIVERED_MEDIA_PREFIX, DEVSTORAGE_SCOPE } from './paidMediaDelivery.js';

const GCS_API = 'https://storage.googleapis.com/storage/v1';

export async function deleteStorageObject({ fetchImpl, accessToken, bucket, objectPath }) {
  const res = await fetchImpl(
    `${GCS_API}/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(objectPath)}`,
    { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } }
  );
  // 404 means the object is already gone (seller deleted it, or never delivered): fine.
  return res.ok || res.status === 404;
}

/**
 * Removes one paid image everywhere a client could reach it.
 *
 * @returns {{ removedObjects: string[], tombstoned: boolean }} what actually happened.
 */
export async function takedownPaidMedia({ adminBridge, fetchImpl = globalThis.fetch, chatId, messageId, audit = null }) {
  const protectedRes = await adminBridge.getDocument({ path: `private_chats/${chatId}/protected/${messageId}` });
  const messageRes = await adminBridge.getDocument({ path: `private_chats/${chatId}/messages/${messageId}` });
  if (!protectedRes.exists && !messageRes.exists) {
    throw new CallEngineError('MEDIA_NOT_FOUND', 'المحتوى المدفوع غير موجود', 404);
  }
  const protectedFields = protectedRes.exists ? protectedRes.fields : {};
  const sellerUid = String(protectedFields.senderId || messageRes.fields?.senderId || '');

  // Every object this image could live as: the gated original/tiers, and the copies
  // delivered to buyers on the chat path.
  const objectPaths = new Set();
  // The list is client-written, so only a path that names an object this seller owns for this
  // message is deleted; anything else would let one account remove another person's paid object.
  const declaredPaths = [
    ...(Array.isArray(protectedFields.mediaTierPaths) ? protectedFields.mediaTierPaths : []),
    String(protectedFields.mediaStoragePath || '')
  ];
  for (const p of declaredPaths) {
    const clean = String(p || '').trim();
    if (paidTierObjectPath({ chatId, senderUid: sellerUid, messageId, objectPath: clean })) objectPaths.add(clean);
  }
  let bucket = parseStorageDownloadUrl(protectedFields.mediaUri)?.bucket || '';
  const ext = (() => {
    const gated = String(protectedFields.mediaStoragePath || '');
    return gated.includes('.') ? gated.slice(gated.lastIndexOf('.')) : '';
  })();
  if (ext) {
    objectPaths.add(`${DELIVERED_MEDIA_PREFIX}${chatId}/${messageId}${ext}`);
    for (let k = 1; k <= 3; k++) {
      objectPaths.add(`${DELIVERED_MEDIA_PREFIX}${chatId}/${messageId}_t${k}${ext}`);
    }
  }
  // Pre-ownership deliveries copied onto the seller-writable chat path.
  if (sellerUid && ext) {
    objectPaths.add(`private_chats/${chatId}/${sellerUid}/${messageId}${ext}`);
    for (let k = 1; k <= 3; k++) {
      objectPaths.add(`private_chats/${chatId}/${sellerUid}/${messageId}_t${k}${ext}`);
    }
  }
  // Legacy uploads: the URL itself names the object. It is a client-written field, so it is held to
  // the same shape as the declared paths: this seller's own object for this very message. Without
  // that, a seller could point mediaUri at another chat's object and have the takedown delete it.
  const legacy = parseStorageDownloadUrl(protectedFields.mediaUri);
  if (legacy) {
    bucket = legacy.bucket;
    if (paidTierObjectPath({ chatId, senderUid: sellerUid, messageId, objectPath: legacy.objectPath })) {
      objectPaths.add(legacy.objectPath);
    }
  }

  let removedObjects = [];
  if (objectPaths.size > 0) {
    if (!bucket) {
      const projectId = typeof adminBridge.getProjectId === 'function' ? adminBridge.getProjectId() : '';
      bucket = projectId ? `${projectId}.appspot.com` : '';
    }
    if (bucket) {
      const accessToken = await adminBridge.getAccessTokenForScope(DEVSTORAGE_SCOPE);
      const results = await Promise.all(
        [...objectPaths].map((objectPath) => deleteStorageObject({ fetchImpl, accessToken, bucket, objectPath }).then((ok) => ({ objectPath, ok })))
      );
      removedObjects = results.filter((r) => r.ok).map((r) => r.objectPath);
      const failed = results.filter((r) => !r.ok);
      if (failed.length > 0) {
        throw new CallEngineError('MEDIA_TAKEDOWN_FAILED', 'تعذر حذف بعض نسخ المحتوى. أعد المحاولة.', 502);
      }
    }
  }

  if (protectedRes.exists && typeof adminBridge.deleteDocument === 'function') {
    await adminBridge.deleteDocument({ path: `private_chats/${chatId}/protected/${messageId}` });
  }
  let tombstoned = false;
  if (messageRes.exists) {
    await adminBridge.setDocument({
      path: `private_chats/${chatId}/messages/${messageId}`,
      fields: {
        mediaUri: null,
        mediaResId: null,
        isUnlocked: false,
        hasPaidMedia: false,
        mediaRemovedByModeration: true
      }
    });
    tombstoned = true;
  }
  const facts = { removedObjects, tombstoned, sellerUid, chatId, messageId };
  // The removal is the event the audit log was missing. Awaited, so a caller that reports success
  // has the row; a failed write throws rather than leaving a silent takedown behind.
  if (typeof audit === 'function') await audit(facts);
  return { removedObjects, tombstoned, sellerUid };
}
