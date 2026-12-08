// A buyer's refund has to take the bytes away, not only the coins.
//
// The ledger refund pays the buyer back and stops there: the delivered copies stay in Storage under
// URLs that still resolve, so the bubble disappears from the chat while the image does not. This
// module does the other half - it publishes `unlockRevoked: true` on the chat message and deletes
// the copies that were delivered to the buyer.
//
// What it deliberately does not do is a takedown. A plain refund says the money was wrong, not that
// the content was: the gated original, the protected document and the seller's own copy stay, and
// the fields the seller's screen renders from (mediaUri, mediaResId, isUnlocked, hasPaidMedia) are
// left exactly as they are, because a null there would offer a fresh unlock purchase for content
// that was already refunded. Removing the content itself is paidMediaTakedown.js's job, reached
// from the moderation paths.
import {
  parseStorageDownloadUrl,
  PAID_MEDIA_PREFIX,
  CHAT_MEDIA_PREFIX,
  DELIVERED_MEDIA_PREFIX,
  DEVSTORAGE_SCOPE
} from './paidMediaDelivery.js';
import { deleteStorageObject } from './paidMediaTakedown.js';

/** The chat id both clients derive: the two uids, sorted, joined with an underscore. */
export function privateChatIdFor(uidA, uidB) {
  const a = String(uidA || '').trim();
  const b = String(uidB || '').trim();
  if (!a || !b) return '';
  return [a, b].sort().join('_');
}

/** The object's extension, from whichever path names it. */
function extensionOf(...paths) {
  for (const path of paths) {
    // A download URL carries a query string; the extension ends before it.
    const clean = String(path || '').trim().split('?')[0];
    const dot = clean.lastIndexOf('.');
    const slash = clean.lastIndexOf('/');
    if (dot > slash) return clean.slice(dot);
  }
  return '';
}

/**
 * Revokes one buyer's unlock for one paid image: flag first, then the delivered copies.
 *
 * Never throws for a Storage failure. A refund that has already paid out must not read as failed
 * because a delete did not go through, so the flag is written whatever the deletes did, the failed
 * object paths come back in the result, and a second call retries them (a 404 counts as gone).
 */
export async function revokeRefundedPaidMedia({
  adminBridge,
  fetchImpl = globalThis.fetch,
  chatId = null,
  messageId,
  buyerUid = null,
  sellerUid = null
} = {}) {
  const message = String(messageId || '').trim();
  if (!message || message.includes('/')) return { revoked: false, complete: false, reason: 'INVALID_MESSAGE_ID' };
  const resolvedChatId = String(chatId || '').trim() || privateChatIdFor(buyerUid, sellerUid);
  if (!resolvedChatId || resolvedChatId.includes('/')) return { revoked: false, complete: false, reason: 'NO_CHAT_ID' };
  if (!adminBridge || typeof adminBridge.getDocument !== 'function') {
    return { revoked: false, complete: false, reason: 'NO_BRIDGE' };
  }

  const protectedRes = await adminBridge
    .getDocument({ path: `private_chats/${resolvedChatId}/protected/${message}` })
    .catch(() => null);
  const messageRes = await adminBridge
    .getDocument({ path: `private_chats/${resolvedChatId}/messages/${message}` })
    .catch(() => null);
  const protectedFields = protectedRes && protectedRes.exists ? protectedRes.fields || {} : {};
  const messageFields = messageRes && messageRes.exists ? messageRes.fields || {} : {};
  const seller = String(sellerUid || protectedFields.senderId || messageFields.senderId || '').trim();

  const tierPaths = Array.isArray(protectedFields.mediaTierPaths) ? protectedFields.mediaTierPaths : [];
  const ext = extensionOf(
    protectedFields.mediaStoragePath,
    ...tierPaths,
    messageFields.mediaUri,
    protectedFields.mediaUri
  );

  // Everything a buyer could have been handed: the backend-owned delivered copies and their tiers,
  // and the copies that landed on the seller's chat path before delivery moved under delivered_paid.
  const objectPaths = new Set();
  if (ext) {
    objectPaths.add(`${DELIVERED_MEDIA_PREFIX}${resolvedChatId}/${message}${ext}`);
    for (let k = 1; k <= 3; k++) objectPaths.add(`${DELIVERED_MEDIA_PREFIX}${resolvedChatId}/${message}_t${k}${ext}`);
    if (seller) {
      objectPaths.add(`${CHAT_MEDIA_PREFIX}${resolvedChatId}/${seller}/${message}${ext}`);
      for (let k = 1; k <= 3; k++) {
        objectPaths.add(`${CHAT_MEDIA_PREFIX}${resolvedChatId}/${seller}/${message}_t${k}${ext}`);
      }
    }
  }

  let bucket = '';
  for (const value of [protectedFields.mediaUri, messageFields.mediaUri]) {
    const parsed = parseStorageDownloadUrl(value);
    if (!parsed) continue;
    bucket = bucket || parsed.bucket || '';
    const objectPath = String(parsed.objectPath || '');
    // The gated original stays: a refund is not a removal. Only copies that were delivered go.
    if (objectPath.startsWith(PAID_MEDIA_PREFIX)) continue;
    // A client-written URL, so it has to name a copy inside this chat: a bare prefix test let it
    // name another chat's delivered copy and have the refund's cleanup delete that instead.
    const inThisChat =
      objectPath.startsWith(`${DELIVERED_MEDIA_PREFIX}${resolvedChatId}/`) ||
      (seller && objectPath.startsWith(`${CHAT_MEDIA_PREFIX}${resolvedChatId}/${seller}/`));
    if (inThisChat) objectPaths.add(objectPath);
  }

  const removedObjects = [];
  const failedObjects = [];
  if (objectPaths.size > 0) {
    if (!bucket) {
      const projectId = typeof adminBridge.getProjectId === 'function' ? adminBridge.getProjectId() : '';
      bucket = projectId ? `${projectId}.appspot.com` : '';
    }
    if (bucket) {
      const accessToken = await adminBridge.getAccessTokenForScope(DEVSTORAGE_SCOPE);
      const results = await Promise.all(
        [...objectPaths].map((objectPath) =>
          deleteStorageObject({ fetchImpl, accessToken, bucket, objectPath }).then((ok) => ({ objectPath, ok }))
        )
      );
      for (const result of results) {
        (result.ok ? removedObjects : failedObjects).push(result.objectPath);
      }
    } else {
      // No bucket to delete from: reported rather than swallowed, so the refund response shows the
      // copies are still there.
      failedObjects.push(...objectPaths);
    }
  }

  let flagWritten = false;
  let flagError = null;
  if (messageRes && messageRes.exists && typeof adminBridge.setDocument === 'function') {
    try {
      await adminBridge.setDocument({
        path: `private_chats/${resolvedChatId}/messages/${message}`,
        fields: { unlockRevoked: true },
        merge: true
      });
      flagWritten = true;
    } catch (err) {
      flagError = String((err && err.message) || err);
    }
  }

  const result = {
    revoked: flagWritten,
    complete: flagWritten && failedObjects.length === 0,
    chatId: resolvedChatId,
    messageId: message,
    buyerUid: String(buyerUid || '').trim() || null,
    sellerUid: seller || null,
    removedObjects,
    failedObjects,
    flagWritten
  };
  if (flagError) result.flagError = flagError;
  if (!messageRes || !messageRes.exists) result.reason = 'MESSAGE_NOT_FOUND';
  return result;
}
