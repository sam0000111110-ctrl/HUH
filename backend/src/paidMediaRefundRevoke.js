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

const GCS_API = 'https://storage.googleapis.com/storage/v1';

/**
 * The marker a message carries while it still owes a revocation.
 *
 * A collection-group query cannot ask for "a non-empty array", so the message carries a plain string
 * state instead: PENDING while any delivered copy is still there, CLEARED once every one is gone. The
 * sweep reads only PENDING, which is how it finds the messages a refund left unfinished.
 */
export const UNLOCK_REVOKE_PENDING = 'PENDING';
/** When the sweep last attempted this message's copies. The sweep orders its queue by it. */
export const UNLOCK_REVOKE_ATTEMPT_FIELD = 'unlockRevokeLastAttemptMs';
export const UNLOCK_REVOKE_CLEARED = 'CLEARED';

/**
 * Stops a delivered copy from resolving without deleting it.
 *
 * A delivered URL carries a download token, and anyone in the chat holds that URL. Deleting the
 * object is what ends it, but a delete can fail (a transient Storage error, a missing bucket) and
 * the refund has already paid the buyer by then. Clearing the token first means the copy the buyer
 * was handed stops opening the moment the refund lands, whatever the delete then does.
 */
async function revokeObjectToken({ fetchImpl, accessToken, bucket, objectPath }) {
  try {
    const res = await fetchImpl(
      `${GCS_API}/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(objectPath)}`,
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ metadata: { firebaseStorageDownloadTokens: '' } })
      }
    );
    // 404 is the delete's business, not this call's: the object is gone, which is the goal.
    return res.ok || res.status === 404;
  } catch {
    return false;
  }
}

/** The chat id both clients derive: the two uids, sorted, joined with an underscore. */
export function privateChatIdFor(uidA, uidB) {
  const a = String(uidA || '').trim();
  const b = String(uidB || '').trim();
  if (!a || !b) return '';
  return [a, b].sort().join('_');
}

/**
 * Whether a path is one of this message's own delivered copies.
 *
 * The pending list and the legacy URL are both written by the client, and the sweep deletes what
 * they name. A chat-scoped test is not enough: naming another message in the same chat passes it and
 * deletes that message's copy. The path has to name this message, under this chat and this seller.
 */
function messageBoundPath(objectPath, { chatId, sellerUid, messageId } = {}) {
  const path = String(objectPath || '').trim();
  const chat = String(chatId || '').trim();
  const message = String(messageId || '').trim();
  if (!path || !chat || !message) return false;
  const prefixes = [`${DELIVERED_MEDIA_PREFIX}${chat}/`];
  const seller = String(sellerUid || '').trim();
  if (seller) prefixes.push(`${CHAT_MEDIA_PREFIX}${chat}/${seller}/`);
  const prefix = prefixes.find((candidate) => path.startsWith(candidate));
  if (!prefix) return false;
  const file = path.slice(prefix.length);
  if (!file || file.includes('/') || !file.startsWith(message)) return false;
  const suffix = file.slice(message.length);
  return suffix === '' || /^[._-][^/]*$/.test(suffix);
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
  sellerUid = null,
  now = () => Date.now()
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
    if (messageBoundPath(objectPath, { chatId: resolvedChatId, sellerUid: seller, messageId: message })) {
      objectPaths.add(objectPath);
    }
  }

  // Whatever an earlier call could not delete is still live and still signable: retry it here
  // rather than leaving it to whoever notices. It is client-written, so only the entries that are
  // this message's own copies are retried.
  const pending = Array.isArray(messageFields.unlockRevokePendingPaths)
    ? messageFields.unlockRevokePendingPaths.map((value) => String(value || '').trim()).filter(Boolean)
    : [];
  const derivedPaths = new Set(objectPaths);
  for (const objectPath of pending) {
    if (derivedPaths.has(objectPath) || messageBoundPath(objectPath, { chatId: resolvedChatId, sellerUid: seller, messageId: message })) {
      objectPaths.add(objectPath);
    }
  }

  const removedObjects = [];
  const failedObjects = [];
  const revokedTokens = [];
  if (objectPaths.size > 0) {
    if (!bucket) {
      const projectId = typeof adminBridge.getProjectId === 'function' ? adminBridge.getProjectId() : '';
      bucket = projectId ? `${projectId}.appspot.com` : '';
    }
    if (bucket) {
      const accessToken = await adminBridge.getAccessTokenForScope(DEVSTORAGE_SCOPE);
      // The token goes before the delete: a copy that cannot be deleted must at least stop opening.
      const tokens = await Promise.all(
        [...objectPaths].map((objectPath) =>
          revokeObjectToken({ fetchImpl, accessToken, bucket, objectPath }).then((ok) => ({ objectPath, ok }))
        )
      );
      for (const token of tokens) if (token.ok) revokedTokens.push(token.objectPath);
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
        fields: {
          unlockRevoked: true,
          unlockRevokePendingPaths: failedObjects,
          // What the sweep scans for: this message still owes a revocation until every copy is gone.
          unlockRevokePendingState: failedObjects.length > 0 ? UNLOCK_REVOKE_PENDING : UNLOCK_REVOKE_CLEARED,
          // This call was an attempt, so it takes its place at the back of the sweep's queue. The
          // field is written here rather than left to the sweep because a document without it is not
          // in an ordered query at all.
          [UNLOCK_REVOKE_ATTEMPT_FIELD]: now()
        },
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
    revokedTokens,
    flagWritten
  };
  if (flagError) result.flagError = flagError;
  if (!messageRes || !messageRes.exists) result.reason = 'MESSAGE_NOT_FOUND';
  return result;
}

/**
 * Retries the delivered copies a refund could not delete the first time.
 *
 * `revokeRefundedPaidMedia` records what it could not remove on the message, because the refund has
 * already paid out by then and failing the whole call would not bring the bytes back. This is the
 * second attempt: it deletes those paths, and only when every one of them is gone does it clear the
 * record. A path that fails again stays recorded, so a later run picks it up instead of the copy
 * quietly staying readable forever.
 */
export async function retryPendingPaidMediaRevocations({
  adminBridge,
  fetchImpl = globalThis.fetch,
  chatId,
  messageId,
  now = () => Date.now()
} = {}) {
  const message = String(messageId || '').trim();
  const chat = String(chatId || '').trim();
  if (!message || !chat || message.includes('/') || chat.includes('/')) {
    return { retried: 0, removedObjects: [], failedObjects: [], complete: false, reason: 'INVALID_ID' };
  }
  if (!adminBridge || typeof adminBridge.getDocument !== 'function') {
    return { retried: 0, removedObjects: [], failedObjects: [], complete: false, reason: 'NO_BRIDGE' };
  }
  const messageRes = await adminBridge
    .getDocument({ path: `private_chats/${chat}/messages/${message}` })
    .catch(() => null);
  const messageFields = messageRes && messageRes.exists ? messageRes.fields || {} : {};
  const sellerOfMessage = String(messageFields.senderId || '').trim();
  const pending = Array.isArray(messageFields.unlockRevokePendingPaths)
    ? messageFields.unlockRevokePendingPaths
        .map((value) => String(value || '').trim())
        .filter((path) => messageBoundPath(path, { chatId: chat, sellerUid: sellerOfMessage, messageId: message }))
    : [];
  if (pending.length === 0) {
    // A message marked PENDING with nothing left to remove is finished, and it has to stop being
    // findable: leaving the marker on it makes the sweep read the same dead row forever.
    if (
      messageFields.unlockRevokePendingState === UNLOCK_REVOKE_PENDING &&
      messageRes && messageRes.exists && typeof adminBridge.setDocument === 'function'
    ) {
      await adminBridge
        .setDocument({
          path: `private_chats/${chat}/messages/${message}`,
          fields: { unlockRevokePendingState: UNLOCK_REVOKE_CLEARED },
          merge: true
        })
        .catch(() => {});
    }
    return { retried: 0, removedObjects: [], failedObjects: [], complete: true, reason: 'NOTHING_PENDING' };
  }
  let bucket = '';
  const protectedRes = await adminBridge
    .getDocument({ path: `private_chats/${chat}/protected/${message}` })
    .catch(() => null);
  for (const value of [protectedRes?.fields?.mediaUri, messageFields.mediaUri]) {
    const parsed = parseStorageDownloadUrl(value);
    if (parsed && parsed.bucket) { bucket = parsed.bucket; break; }
  }
  if (!bucket) {
    const projectId = typeof adminBridge.getProjectId === 'function' ? adminBridge.getProjectId() : '';
    bucket = projectId ? `${projectId}.appspot.com` : '';
  }
  if (!bucket) {
    return { retried: pending.length, removedObjects: [], failedObjects: pending, complete: false, reason: 'NO_BUCKET' };
  }
  const accessToken = await adminBridge.getAccessTokenForScope(DEVSTORAGE_SCOPE);
  const removedObjects = [];
  const failedObjects = [];
  for (const objectPath of pending) {
    const tokenOk = await revokeObjectToken({ fetchImpl, accessToken, bucket, objectPath });
    const ok = await deleteStorageObject({ fetchImpl, accessToken, bucket, objectPath });
    if (ok) removedObjects.push(objectPath);
    else failedObjects.push(objectPath);
  }
  const complete = failedObjects.length === 0;
  if (typeof adminBridge.setDocument === 'function') {
    await adminBridge
      .setDocument({
        path: `private_chats/${chat}/messages/${message}`,
        fields: {
          unlockRevokePendingPaths: complete ? [] : [...new Set(failedObjects)],
          unlockRevokePendingState: complete ? UNLOCK_REVOKE_CLEARED : UNLOCK_REVOKE_PENDING,
          [UNLOCK_REVOKE_ATTEMPT_FIELD]: now()
        },
        merge: true
      })
      .catch(() => {});
  }
  return { retried: pending.length, removedObjects, failedObjects, complete };
}

/**
 * Finishes the revocations that refunds could not.
 *
 * `revokeRefundedPaidMedia` records what it could not delete and retries it on the next refund call
 * for that message, which may never come: the buyer has been paid, the bubble is gone, and the copy
 * they were handed stays readable. This pass finds those messages on its own schedule, retries their
 * copies, and leaves a message on the list until every copy is gone. It moves no money and refunds
 * nothing; it finishes an obligation the refund already created.
 *
 * The batch bounds the work in one pass, not the query: the query returns every message marked
 * PENDING, which is the set that should be small, and the batch is what keeps a bad day from turning
 * into an unbounded loop of Storage calls.
 */
export async function sweepPendingPaidMediaRevocations({
  adminBridge,
  fetchImpl = globalThis.fetch,
  batchSize = 50,
  now = () => Date.now()
} = {}) {
  const empty = { ok: false, queued: 0, scanned: 0, retried: 0, removed: 0, failed: 0, stillPending: 0, errors: [] };
  if (!adminBridge || typeof adminBridge.queryCollectionGroupPaths !== 'function') {
    return { ...empty, reason: 'NO_BRIDGE' };
  }
  let paths = [];
  try {
    // Ordered by the last attempt, so the batch walks the queue instead of retrying the same stuck
    // message: a copy that will not delete stays PENDING, and an unordered query returns it first
    // every pass, which starves everything behind it. The index in firestore.indexes.json covers
    // this shape (equality on the state, ascending on the attempt time).
    const found = await adminBridge.queryCollectionGroupPaths({
      collectionId: 'messages',
      fieldPath: 'unlockRevokePendingState',
      equalsValue: UNLOCK_REVOKE_PENDING,
      orderByFieldPath: UNLOCK_REVOKE_ATTEMPT_FIELD,
      orderDirection: 'ASCENDING'
    });
    paths = Array.isArray(found?.paths) ? found.paths.filter((path) => typeof path === 'string' && path) : [];
  } catch (err) {
    return { ...empty, reason: 'QUERY_FAILED', error: String((err && err.message) || err) };
  }

  const batch = paths.slice(0, Math.max(1, Number(batchSize) || 50));
  let retried = 0;
  let removed = 0;
  let failed = 0;
  let stillPending = 0;
  const errors = [];
  for (const path of batch) {
    const parts = String(path).split('/');
    if (parts.length !== 4 || parts[0] !== 'private_chats' || parts[2] !== 'messages') {
      // Reported rather than skipped: a path the sweep cannot read is a copy nobody is chasing.
      errors.push({ path, error: 'NOT_A_CHAT_MESSAGE' });
      continue;
    }
    const result = await retryPendingPaidMediaRevocations({
      adminBridge,
      fetchImpl,
      chatId: parts[1],
      messageId: parts[3],
      // One clock for the whole pass: the retry's own stamp and the sweep's must not disagree, or a
      // test that pins the clock orders by a value it did not choose.
      now
    }).catch((err) => ({ retried: 0, removedObjects: [], failedObjects: [], complete: false, error: String((err && err.message) || err) }));
    // Stamped after the retry, success or failure: this is what moves a failed message to the back
    // of the queue instead of letting it hold the front. The stamp is fairness, not the obligation,
    // so a stamp that cannot be written is reported and the pass carries on.
    if (typeof adminBridge.setDocument === 'function') {
      try {
        await adminBridge.setDocument({
          path,
          fields: { [UNLOCK_REVOKE_ATTEMPT_FIELD]: now() },
          merge: true
        });
      } catch (err) {
        errors.push({ path, error: 'STAMP_FAILED', detail: String((err && err.message) || err) });
      }
    }
    retried += Number(result.retried || 0);
    const removedHere = Array.isArray(result.removedObjects) ? result.removedObjects : [];
    const failedHere = Array.isArray(result.failedObjects) ? result.failedObjects : [];
    removed += removedHere.length;
    failed += failedHere.length;
    if (result.complete) continue;
    stillPending += 1;
    // Per object, so a log line names what is still readable rather than a count that hides it.
    for (const objectPath of failedHere) {
      errors.push({ path: `${parts[1]}/${parts[3]}`, objectPath, error: 'DELETE_FAILED' });
    }
    if (result.error) errors.push({ path: `${parts[1]}/${parts[3]}`, error: result.error });
  }

  return {
    ok: true,
    queued: paths.length,
    scanned: batch.length,
    retried,
    removed,
    failed,
    stillPending,
    errors: errors.slice(0, 10),
    atMs: now()
  };
}
