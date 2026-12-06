// Account-deletion cleanup for what the user wrote: chat messages, the media those messages
// point at, and the stream, call, report and unlock documents that belong to the account.
// Paid media has its own cleanup (paidMediaRetention.js), which keeps the copies a buyer
// already paid for.
//
// Nothing here may fail the deletion itself: the server calls it after the account is
// already soft-deleted, so a throw would hand the user an error while the account is gone.
// Every step is idempotent, so a retry after a partial run finishes the job.
import { CHAT_MEDIA_PREFIX, parseStorageDownloadUrl } from './paidMediaDelivery.js';
import { deleteStorageObject } from './paidMediaTakedown.js';

const MESSAGE_COLLECTION = 'messages';
const REPORT_COLLECTION = 'reports';
const OPEN_REPORT_STATUS = 'PENDING_REVIEW';

/** Collection groups and the field that ties a document to the account that owns it. */
const OWNED_COLLECTIONS = [
  { collectionId: 'streams', fieldPath: 'hostUid' },
  { collectionId: 'calls', fieldPath: 'callerUid' },
  { collectionId: 'reports', fieldPath: 'reporterId' },
  { collectionId: 'unlocks', fieldPath: 'uid' }
];

/**
 * Removes one user's own content. Never throws.
 *
 * @returns {{ removedMessages: number, removedObjects: number, removedDocuments: number,
 *             keptForOpenReport: number, errors: number }}
 */
export async function cleanupContentForDeletedUser({ adminBridge, fetchImpl = globalThis.fetch, uid }) {
  const result = {
    removedMessages: 0,
    removedObjects: 0,
    removedDocuments: 0,
    keptForOpenReport: 0,
    errors: 0
  };
  if (!uid || typeof adminBridge?.queryCollectionGroupPaths !== 'function') return result;

  const openStreamIds = await loadOpenReportedStreamIds({ adminBridge }).catch(() => new Set());
  const storage = { bucket: '', accessToken: null };

  const messagePaths = await pathsFor({ adminBridge, collectionId: MESSAGE_COLLECTION, fieldPath: 'senderId', uid, result });
  for (const path of messagePaths) {
    try {
      const doc = await adminBridge.getDocument({ path });
      if (!doc || doc.exists === false) continue;
      const fields = doc.fields || {};
      const streamId = String(fields.streamId || '');
      if (streamId && openStreamIds.has(streamId)) {
        // The only exception in the policy: a stream chat under review is the evidence that
        // review needs. Nothing in the data model points at a single message, so the whole
        // chat of that stream stays until the report is closed.
        result.keptForOpenReport += 1;
        continue;
      }
      const objectPaths = chatMediaPaths(fields);
      for (const objectPath of objectPaths) {
        if (await removeObject({ adminBridge, fetchImpl, storage, objectPath })) result.removedObjects += 1;
        else result.errors += 1;
      }
      await adminBridge.deleteDocument({ path });
      result.removedMessages += 1;
    } catch {
      result.errors += 1;
    }
  }

  for (const { collectionId, fieldPath } of OWNED_COLLECTIONS) {
    const paths = await pathsFor({ adminBridge, collectionId, fieldPath, uid, result });
    for (const path of paths) {
      try {
        await adminBridge.deleteDocument({ path });
        result.removedDocuments += 1;
      } catch {
        result.errors += 1;
      }
    }
  }

  return result;
}

async function pathsFor({ adminBridge, collectionId, fieldPath, uid, result }) {
  try {
    const query = await adminBridge.queryCollectionGroupPaths({ collectionId, fieldPath, equalsValue: uid });
    return query?.paths || [];
  } catch {
    result.errors += 1;
    return [];
  }
}

/** Stream ids that still have a report waiting for review. */
async function loadOpenReportedStreamIds({ adminBridge }) {
  const ids = new Set();
  if (typeof adminBridge.queryCollectionGroupPaths !== 'function') return ids;
  const query = await adminBridge.queryCollectionGroupPaths({
    collectionId: REPORT_COLLECTION,
    fieldPath: 'status',
    equalsValue: OPEN_REPORT_STATUS
  });
  for (const path of query?.paths || []) {
    const doc = await adminBridge.getDocument({ path }).catch(() => null);
    const streamId = String(doc?.fields?.streamId || '');
    if (streamId) ids.add(streamId);
  }
  return ids;
}

/** Object paths under private_chats/ that belong to this message. */
function chatMediaPaths(fields) {
  const paths = new Set();
  for (const value of [fields.mediaUri, fields.voiceFilePath]) {
    const raw = String(value || '').trim();
    if (!raw) continue;
    const parsed = parseStorageDownloadUrl(raw);
    const objectPath = parsed ? parsed.objectPath : raw;
    if (objectPath.startsWith(CHAT_MEDIA_PREFIX)) paths.add(objectPath);
  }
  return paths;
}

async function removeObject({ adminBridge, fetchImpl, storage, objectPath }) {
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
