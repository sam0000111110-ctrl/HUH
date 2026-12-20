// Moderation takedown for a chat image: the content disappears from Storage (the image
// itself, staged tiers, any delivered copies and the derivatives the image pipeline wrote),
// the sender-only protected document is removed, and the chat message is tombstoned so
// buyers and the seller see that moderation removed it instead of a dead image.
import { CallEngineError } from './callEngine.js';
import { derivativePathsForMessage } from './mediaDerivatives.js';
import { parseStorageDownloadUrl, paidTierObjectPath, PAID_MEDIA_PREFIX, DELIVERED_MEDIA_PREFIX, DEVSTORAGE_SCOPE } from './paidMediaDelivery.js';
import { chatScopedMediaPath } from './signedMediaUrl.js';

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
 * @returns {{ removedObjects: string[], removedDerivatives: string[], tombstoned: boolean }} what actually happened.
 */
export async function takedownPaidMedia({
  adminBridge,
  fetchImpl = globalThis.fetch,
  chatId,
  messageId,
  // Required, not optional. A hook each caller has to remember is a hook a caller forgets: this
  // route removed content with no record for exactly that reason. A caller that cannot name the
  // ledger and the actor cannot take content down here at all.
  ledger = null,
  actorUid = '',
  source = 'ADMIN_TAKEDOWN',
  extraDetails = {}
}) {
  if (!ledger || typeof ledger.recordModerationTakedownAudit !== 'function') {
    throw new CallEngineError('TAKEDOWN_AUDIT_CONTEXT_REQUIRED', 'إزالة المحتوى تحتاج سجل تدقيق', 500);
  }
  const actor = String(actorUid || '').trim();
  if (!actor) {
    throw new CallEngineError('TAKEDOWN_ACTOR_REQUIRED', 'إزالة المحتوى تحتاج فاعلاً معروفاً', 500);
  }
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
  // The message's own image, as its documents record it: a free chat object in the sender's folder,
  // a paid object under `paid_media/`, or a legacy upload named only by its download URL. Every
  // field here is client-written, so it is held to the shape of this chat and this message below.
  const legacy = parseStorageDownloadUrl(protectedFields.mediaUri);
  const recordedPath = String(
    protectedFields.mediaStoragePath || messageRes.fields?.mediaStoragePath || legacy?.objectPath || ''
  ).trim();
  let bucket = legacy?.bucket || '';

  // The original itself goes too. A takedown that leaves the bytes readable by a participant is not
  // a takedown: `storage.rules` lets a participant read their own `private_chats/` folder, so a free
  // object in the sender's folder is exactly what an admin means to remove. It is deleted in this
  // call, reported in `removedObjects` beside the rest, and a delete that fails fails the takedown
  // like any other.
  if (recordedPath && (
    paidTierObjectPath({ chatId, senderUid: sellerUid, messageId, objectPath: recordedPath }) ||
    chatScopedMediaPath({ chatId, messageId, objectPath: recordedPath })
  )) {
    objectPaths.add(recordedPath);
  }

  // The delivered copies and the staged tiers are made from the paid object, so their extension comes
  // from that path and not from a free image's: a free chat image has no delivered copies to remove.
  const paidPath = String(
    protectedFields.mediaStoragePath || (recordedPath.startsWith(PAID_MEDIA_PREFIX) ? recordedPath : '')
  ).trim();
  const ext = paidPath.includes('.') ? paidPath.slice(paidPath.lastIndexOf('.')) : '';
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
  // The derivatives of this image: the thumbnail a list shows and the re-encoded full copy. No
  // document names them - they are derived from the original's folder and the message id - so
  // without this a taken-down image kept a readable thumbnail behind it. The chat-folder pair is
  // named from the sender's uid, so it is deleted even when no document declared an original; the
  // paid thumbnail follows the recorded path, because that is what says the image is a paid one.
  const derivativePaths = new Set(derivativePathsForMessage({
    chatId,
    messageId,
    objectPath: recordedPath,
    senderUid: sellerUid
  }));
  // Kept apart from the originals rather than folded into them: the audit row and the return value
  // say which of the two kinds went, and a retry - which finds the documents gone and the originals
  // already deleted - still has a derivative list to clean up.
  const allPaths = [...new Set([...objectPaths, ...derivativePaths])];

  let removedObjects = [];
  let removedDerivatives = [];
  if (allPaths.length > 0) {
    if (!bucket) {
      const projectId = typeof adminBridge.getProjectId === 'function' ? adminBridge.getProjectId() : '';
      bucket = projectId ? `${projectId}.appspot.com` : '';
    }
    if (bucket) {
      const accessToken = await adminBridge.getAccessTokenForScope(DEVSTORAGE_SCOPE);
      const results = await Promise.all(
        allPaths.map((objectPath) => deleteStorageObject({ fetchImpl, accessToken, bucket, objectPath }).then((ok) => ({ objectPath, ok })))
      );
      removedObjects = results.filter((r) => r.ok && !derivativePaths.has(r.objectPath)).map((r) => r.objectPath);
      removedDerivatives = results.filter((r) => r.ok && derivativePaths.has(r.objectPath)).map((r) => r.objectPath);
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
  // The removal is the event the audit log was missing. Awaited before the caller is told the
  // takedown succeeded, so a failure surfaces as a failed takedown rather than a silent one. The
  // dedupe key makes a retry - which re-tombstones a message that still exists - write nothing new:
  // one removal, one row.
  await ledger.recordModerationTakedownAudit({
    actorUid: actor,
    targetId: String(messageId || ''),
    dedupeKey: `takedown:${chatId}:${messageId}`,
    details: { removedObjects, removedDerivatives, tombstoned, sellerUid, chatId, messageId, source, ...extraDetails }
  });
  return { removedObjects, removedDerivatives, tombstoned, sellerUid };
}
