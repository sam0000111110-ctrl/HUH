// Account-deletion cleanup for paid media: when a user deletes their account, every
// gated original they ever uploaded (and its staged tiers) leaves Storage, and the
// sender-only protected documents go with it. Copies already DELIVERED to paying buyers
// stay: those are the buyers' purchases, not the deleted user's inventory.
import { parseStorageDownloadUrl, paidTierObjectPath, PAID_MEDIA_PREFIX, DEVSTORAGE_SCOPE } from './paidMediaDelivery.js';
import { deleteStorageObject } from './paidMediaTakedown.js';

/**
 * Removes one user's paid-media inventory after account deletion.
 * Never throws: a cleanup failure must not block the deletion itself.
 *
 * @returns {{ removedObjects: number, removedDocs: number, errors: number }}
 */
export async function cleanupPaidMediaForDeletedUser({ adminBridge, fetchImpl = globalThis.fetch, uid }) {
  const result = { removedObjects: 0, removedDocs: 0, errors: 0 };
  try {
    if (typeof adminBridge.queryCollectionGroupPaths !== 'function') return result;
    const query = await adminBridge.queryCollectionGroupPaths({
      collectionId: 'protected',
      fieldPath: 'senderId',
      equalsValue: uid
    });
    const paths = query.paths || [];
    if (paths.length === 0) return result;

    let bucket = '';
    let accessToken = null;
    for (const docPath of paths) {
      try {
        const doc = await adminBridge.getDocument({ path: docPath });
        if (!doc.exists) continue;
        const objectPaths = new Set();
        // The deletion path runs with no human in the loop, so a path is only deleted when it is the
        // deleted user's own object for this very message: private_chats/{chatId}/protected/{messageId}.
        const parts = String(docPath).split('/');
        const chatOfDoc = parts[1] || '';
        const messageOfDoc = parts[3] || '';
        const senderOfDoc = String(doc.fields.senderId || uid);
        const declaredPaths = [
          ...(Array.isArray(doc.fields.mediaTierPaths) ? doc.fields.mediaTierPaths : []),
          String(doc.fields.mediaStoragePath || '')
        ];
        for (const p of declaredPaths) {
          const clean = String(p || '').trim();
          if (paidTierObjectPath({ chatId: chatOfDoc, senderUid: senderOfDoc, messageId: messageOfDoc, objectPath: clean })) {
            objectPaths.add(clean);
          }
        }
        // The same shape check as the declared paths: a prefix test alone let a client-written
        // mediaUri name another chat's paid object and have the deletion sweep remove it.
        const legacy = parseStorageDownloadUrl(doc.fields.mediaUri);
        if (legacy && paidTierObjectPath({ chatId: chatOfDoc, senderUid: senderOfDoc, messageId: messageOfDoc, objectPath: legacy.objectPath })) {
          objectPaths.add(legacy.objectPath);
        }
        if (objectPaths.size > 0) {
          if (!bucket) {
            const parsed = parseStorageDownloadUrl(doc.fields.mediaUri);
            const projectId = typeof adminBridge.getProjectId === 'function' ? adminBridge.getProjectId() : '';
            bucket = parsed?.bucket || (projectId ? `${projectId}.appspot.com` : '');
          }
          if (bucket) {
            if (!accessToken) accessToken = await adminBridge.getAccessTokenForScope(DEVSTORAGE_SCOPE);
            for (const objectPath of objectPaths) {
              const ok = await deleteStorageObject({ fetchImpl, accessToken, bucket, objectPath }).catch(() => false);
              if (ok) result.removedObjects += 1;
              else result.errors += 1;
            }
          }
        }
        if (typeof adminBridge.deleteDocument === 'function') {
          await adminBridge.deleteDocument({ path: docPath });
          result.removedDocs += 1;
        }
      } catch {
        result.errors += 1;
      }
    }
  } catch {
    result.errors += 1;
  }
  return result;
}
