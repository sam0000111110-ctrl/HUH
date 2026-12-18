// Account-deletion cleanup for what the user wrote: chat messages, the media those messages
// point at, and the stream, call, report and unlock documents that belong to the account.
// Paid media has its own cleanup (paidMediaRetention.js), which keeps the copies a buyer
// already paid for.
//
// Nothing here may fail the deletion itself: the server calls it after the account is
// already soft-deleted, so a throw would hand the user an error while the account is gone.
// Every step is idempotent, so a retry after a partial run finishes the job.
//
// Three rules make the deletion safe rather than fast:
//
// 1. Content a report is still reviewing is kept. The report's own status is the gate, so a
//    chat cannot be deleted out from under an open review.
// 2. If the report state cannot be read, nothing that might be report-linked is deleted. An
//    unreadable report set is not an empty report set.
// 3. Whatever has to wait is written down first. A kept chat, or a media object that would not
//    delete, becomes a row in `content_purge_queue` before the message that references it is
//    touched, so a retry never has to guess what was lost. `contentPurge.js` drives the queue.
import { createHash } from 'node:crypto';
import { CHAT_MEDIA_PREFIX, parseStorageDownloadUrl } from './paidMediaDelivery.js';
import { deleteStorageObject } from './paidMediaTakedown.js';

const MESSAGE_COLLECTION = 'messages';
const REPORT_COLLECTION = 'reports';
const OPEN_REPORT_STATUS = 'PENDING_REVIEW';

/** Where work that could not finish now is written down, so a later run can finish it. */
export const PURGE_QUEUE_COLLECTION = 'content_purge_queue';
export const PURGE_KIND_OPEN_REPORT = 'OPEN_REPORT';
export const PURGE_KIND_MESSAGE_MEDIA = 'MESSAGE_MEDIA';
export const PURGE_KIND_ACCOUNT_RETRY = 'ACCOUNT_CONTENT_RETRY';

/** Collection groups and the field that ties a document to the account that owns it. */
const OWNED_COLLECTIONS = [
  { collectionId: 'streams', fieldPath: 'hostUid' },
  // The app writes call documents with `callerId` and `calleeId`
  // (`FirestoreCallSignalingService.publishCallInvitation`). `callerUid` was never written by
  // anything, so this query matched no document and a deleted account's call documents stayed in
  // Firestore with its uid and display name in them. Both sides are queried: either party's
  // deletion takes the document, because it names them both.
  { collectionId: 'calls', fieldPath: 'callerId' },
  { collectionId: 'calls', fieldPath: 'calleeId' },
  { collectionId: 'unlocks', fieldPath: 'uid' }
];

/**
 * A deterministic id keeps every enqueue idempotent: the same work never queues twice.
 *
 * sha256, not sha1: this digest is an identity, not a legacy checksum - it is the document id a
 * retry has to reproduce - and sha1's collision resistance is broken. Truncated to 24 hex digits so
 * the id stays a readable path segment, which is what `PURGE_QUEUE_ID_PATTERN` accepts below.
 *
 * Rows written before this change keep their sha1-derived id and stay readable and drainable: no
 * code recomputes an id to find a row. The purge driver queries by `status` and deletes the path it
 * read, and the admin requeue route takes the id from the URL after `isPurgeQueueId`. The one effect
 * is that a key enqueued again after this change gets a second row beside the old one instead of
 * merging into it, and every purge step is idempotent, so the duplicate finishes harmlessly.
 */
export function purgeQueueId(kind, key) {
  const digest = createHash('sha256').update(String(key)).digest('hex').slice(0, 24);
  return `${kind}_${digest}`;
}

const PURGE_QUEUE_ID_PATTERN = new RegExp(
  `^(?:${[PURGE_KIND_OPEN_REPORT, PURGE_KIND_MESSAGE_MEDIA, PURGE_KIND_ACCOUNT_RETRY].join('|')})_[0-9a-f]{24}$`
);

/**
 * True only for an id `purgeQueueId` can produce: a known kind, an underscore, 24 hex digits.
 *
 * The id comes off a URL and is placed into a Firestore document path, so anything that is not a
 * row id has to be refused before it is a path. `..`, a slash, a percent escape and a different
 * collection's document id all fail this, and none of them is rescued by the row happening not to
 * exist.
 */
export function isPurgeQueueId(value) {
  return typeof value === 'string' && PURGE_QUEUE_ID_PATTERN.test(value);
}

/**
 * Streams that still have a report waiting for review.
 *
 * @returns {{ ok: boolean, streamIds: Set<string>, reportPaths: string[] }} ok is false when the
 *   report state could not be read. Callers must not delete report-linked content when it is false.
 */
export async function readOpenReportedStreams({ adminBridge }) {
  const result = { ok: false, streamIds: new Set(), reportPaths: [] };
  if (typeof adminBridge?.queryCollectionGroupPaths !== 'function') return result;
  try {
    const query = await adminBridge.queryCollectionGroupPaths({
      collectionId: REPORT_COLLECTION,
      fieldPath: 'status',
      equalsValue: OPEN_REPORT_STATUS
    });
    const paths = Array.isArray(query?.paths) ? query.paths : [];
    result.reportPaths = paths;
    let readable = true;
    for (const path of paths) {
      let doc = null;
      try {
        doc = await adminBridge.getDocument({ path });
      } catch {
        // One unreadable report is enough to make the whole set unknown.
        readable = false;
        break;
      }
      if (!doc || doc.exists === false) continue;
      const streamId = String(doc.fields?.streamId || '');
      if (streamId) result.streamIds.add(streamId);
    }
    result.ok = readable;
  } catch {
    result.ok = false;
  }
  return result;
}

/**
 * Removes one user's own content. Never throws.
 *
 * @returns {{ removedMessages: number, removedObjects: number, removedDocuments: number,
 *             keptForOpenReport: number, queuedForRetry: number, deferredForUnknownReports: number,
 *             anonymizedReports: number, errors: number, queryFailed: boolean,
 *             queryFailures: Array<{ collectionId: string, fieldPath: string, reason: string, error: string }> }}
 */
export async function cleanupContentForDeletedUser({ adminBridge, fetchImpl = globalThis.fetch, uid }) {
  const result = {
    removedMessages: 0,
    removedObjects: 0,
    removedDocuments: 0,
    keptForOpenReport: 0,
    queuedForRetry: 0,
    deferredForUnknownReports: 0,
    anonymizedReports: 0,
    errors: 0,
    // A query that fails is not an empty result: the documents it would have found are still
    // there, and the account cleanup has not finished. `queryFailures` carries the reason for each
    // collection so the audit row says what did not run instead of reading as "nothing to do".
    queryFailed: false,
    queryFailures: []
  };
  if (!uid || typeof adminBridge?.queryCollectionGroupPaths !== 'function') return result;

  const reports = await readOpenReportedStreams({ adminBridge });
  if (!reports.ok) {
    // Fail safe: a report set we cannot read might be protecting any of this user's chats, and
    // deleting a chat a moderator is reviewing cannot be undone. Stop, write down that the
    // account still needs its content cleanup, and let the purge queue retry it.
    result.deferredForUnknownReports = 1;
    const queued = await enqueue({
      adminBridge,
      kind: PURGE_KIND_ACCOUNT_RETRY,
      key: uid,
      fields: { uid, reason: 'REPORTS_UNREADABLE' }
    });
    if (queued) result.queuedForRetry += 1;
    else result.errors += 1;
    return result;
  }

  const storage = { bucket: '', accessToken: null };

  const messagePaths = await pathsFor({ adminBridge, collectionId: MESSAGE_COLLECTION, fieldPath: 'senderId', uid, result });
  for (const path of messagePaths) {
    try {
      const doc = await adminBridge.getDocument({ path });
      if (!doc || doc.exists === false) continue;
      const fields = doc.fields || {};
      const streamId = String(fields.streamId || '');
      const docParts = String(path).split('/');
      const objectPaths = chatMediaPaths(fields, {
        chatId: docParts[1] || '',
        senderUid: String(fields.senderId || uid),
        messageId: docParts[3] || ''
      });

      if (streamId && reports.streamIds.has(streamId)) {
        // The only exception in the policy: a stream chat under review is the evidence that
        // review needs. Nothing in the data model points at a single message, so the whole
        // chat of that stream stays until the report is closed. The queue row is what makes
        // sure it is deleted once that happens.
        result.keptForOpenReport += 1;
        const queued = await enqueue({
          adminBridge,
          kind: PURGE_KIND_OPEN_REPORT,
          key: path,
          fields: { uid, messagePath: path, streamId, objectPaths: [...objectPaths] }
        });
        if (queued) result.queuedForRetry += 1;
        else result.errors += 1;
        continue;
      }

      let mediaFailed = false;
      for (const objectPath of objectPaths) {
        if (await removeObject({ adminBridge, fetchImpl, storage, objectPath })) {
          result.removedObjects += 1;
        } else {
          mediaFailed = true;
        }
      }
      if (mediaFailed) {
        // Keep the message: it is the only durable reference to the object that would not go.
        // Queue the paths so the retry does not have to recover them from anywhere.
        const queued = await enqueue({
          adminBridge,
          kind: PURGE_KIND_MESSAGE_MEDIA,
          key: path,
          fields: { uid, messagePath: path, streamId, objectPaths: [...objectPaths] }
        });
        if (queued) result.queuedForRetry += 1;
        else result.errors += 1;
        continue;
      }

      await adminBridge.deleteDocument({ path });
      result.removedMessages += 1;
    } catch {
      result.errors += 1;
    }
  }

  // Collected first, because two of these queries can name the same document.
  const ownedPaths = new Set();
  for (const { collectionId, fieldPath } of OWNED_COLLECTIONS) {
    const paths = await pathsFor({ adminBridge, collectionId, fieldPath, uid, result });
    for (const path of paths) ownedPaths.add(path);
  }
  for (const path of ownedPaths) {
    try {
      await adminBridge.deleteDocument({ path });
      result.removedDocuments += 1;
    } catch {
      result.errors += 1;
    }
  }

  // The user's own reports are different from their other documents: one that is still open is
  // the evidence behind a review, and deleting it would silently cancel that review and release
  // the chat it protects. Those stay, with the reporter detached from them.
  const reportPaths = await pathsFor({ adminBridge, collectionId: REPORT_COLLECTION, fieldPath: 'reporterId', uid, result });
  for (const path of reportPaths) {
    try {
      const doc = await adminBridge.getDocument({ path });
      const status = String(doc?.fields?.status || '');
      if (doc && doc.exists !== false && status === OPEN_REPORT_STATUS) {
        await adminBridge.setDocument({
          path,
          merge: true,
          fields: {
            reporterId: 'deleted_account',
            reporterName: '',
            reporterDeletedAt: new Date().toISOString()
          }
        });
        result.anonymizedReports += 1;
        continue;
      }
      await adminBridge.deleteDocument({ path });
      result.removedDocuments += 1;
    } catch {
      result.errors += 1;
    }
  }

  // A failed query leaves documents in Firestore that this pass never saw, so the scrub is not
  // finished. Queue the account for another pass, one row per collection, so the failure is
  // finishable instead of merely visible: the account row is already deleted and anonymised, and
  // nothing else would ever look at those documents again.
  for (const failure of result.queryFailures) {
    const queued = await enqueue({
      adminBridge,
      kind: PURGE_KIND_ACCOUNT_RETRY,
      key: `${uid}:${failure.collectionId}:${failure.fieldPath}`,
      fields: {
        uid,
        reason: 'QUERY_FAILED',
        collectionId: failure.collectionId,
        fieldPath: failure.fieldPath
      }
    });
    if (queued) result.queuedForRetry += 1;
    else result.errors += 1;
  }
  result.queryFailed = result.queryFailures.length > 0;
  return result;
}

async function pathsFor({ adminBridge, collectionId, fieldPath, uid, result }) {
  try {
    const query = await adminBridge.queryCollectionGroupPaths({ collectionId, fieldPath, equalsValue: uid });
    return query?.paths || [];
  } catch (err) {
    // The sweep carries on with the collections that did answer, but the summary says which one
    // did not and why. Reporting a bare error count made a failed query indistinguishable from a
    // delete that failed, and from an account that owned nothing in that collection.
    result.errors += 1;
    result.queryFailures.push({
      collectionId,
      fieldPath,
      reason: 'QUERY_FAILED',
      error: String((err && err.message) || err).slice(0, 300)
    });
    return [];
  }
}

/** Writes one row to the purge queue. Returns true when the row is durably written. */
export async function enqueue({ adminBridge, kind, key, fields = {} }) {
  if (typeof adminBridge?.setDocument !== 'function') return false;
  try {
    await adminBridge.setDocument({
      path: `${PURGE_QUEUE_COLLECTION}/${purgeQueueId(kind, key)}`,
      merge: true,
      fields: {
        ...fields,
        kind,
        status: 'PENDING',
        updatedAt: new Date().toISOString()
      }
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a path is this message's own object: `private_chats/{chatId}/{sender}/{messageId}` plus
 * an optional bounded suffix. The chat prefix alone is not enough - both fields are written by the
 * client, and a sweep that deletes by a prefix deletes whatever the field names.
 */
function chatMediaPathIsOwn(objectPath, { chatId, senderUid, messageId } = {}) {
  if (!chatId || !senderUid || !messageId) return false;
  const prefix = `${CHAT_MEDIA_PREFIX}${chatId}/${senderUid}/`;
  const path = String(objectPath || '');
  if (!path.startsWith(prefix)) return false;
  const file = path.slice(prefix.length);
  if (!file || file.includes('/') || !file.startsWith(messageId)) return false;
  const suffix = file.slice(messageId.length);
  return suffix === '' || /^[._-][^/]*$/.test(suffix);
}

/** Object paths under private_chats/ that belong to this message. */
function chatMediaPaths(fields, context = {}) {
  const paths = new Set();
  for (const value of [fields.mediaUri, fields.voiceFilePath]) {
    const raw = String(value || '').trim();
    if (!raw) continue;
    const parsed = parseStorageDownloadUrl(raw);
    const objectPath = parsed ? parsed.objectPath : raw;
    if (chatMediaPathIsOwn(objectPath, context)) paths.add(objectPath);
  }
  return paths;
}

export async function removeObject({ adminBridge, fetchImpl, storage, objectPath }) {
  try {
    if (!storage.bucket) {
      const projectId = typeof adminBridge.getProjectId === 'function' ? adminBridge.getProjectId() : '';
      storage.bucket = projectId ? `${projectId}.appspot.com` : '';
      if (!storage.bucket) return false;
    }
    if (!storage.accessToken) {
      storage.accessToken = await adminBridge.getAccessTokenForScope('https://www.googleapis.com/auth/devstorage.read_write');
    }
    return await deleteStorageObject({
      fetchImpl,
      accessToken: storage.accessToken,
      bucket: storage.bucket,
      objectPath
    });
  } catch {
    return false;
  }
}
