/**
 * The user-scoped documents an account deletion has to take with it.
 *
 * The app swept these itself, after calling DELETE /api/account. The server disables the account
 * and revokes its tokens before it returns, so the sweep runs from an account that has just been
 * disabled: its writes are refused, every refusal is swallowed by `runCatching`, and the deletion
 * reports success while the documents stay. Friends is handled next to this module, because one of
 * the two copies of a friendship lives in someone else's account; this covers the rest of the
 * sweep.
 *
 * `users/{uid}/private_settings/identity` is where the readable profile's email and date of birth
 * were moved, so this is also the only thing that removes them.
 */

/** Subcollections under `users/{uid}` that belong to the account and nothing else. */
export const ACCOUNT_SCOPED_SUBCOLLECTIONS = Object.freeze([
  'private_settings',
  'blocks',
  'badges',
  'activity'
]);

/** Top-level documents keyed by uid that belong to the account. */
export const ACCOUNT_SCOPED_DOCUMENT_PATHS = Object.freeze([
  (uid) => `age_verifications/${uid}`
]);

const PAGE_SIZE = 300;

/**
 * Deletes every document listed above for `uid`. Idempotent: a second run finds nothing left and
 * removes nothing. A delete that fails is counted and does not stop the rest, so one bad document
 * cannot leave the other three collections behind or fail the deletion itself.
 */
export async function deleteAccountScopedDocuments({ adminBridge, uid } = {}) {
  const result = {
    subcollections: {},
    removedDocuments: 0,
    removedTopLevelDocuments: 0,
    errors: 0
  };
  const safeUid = String(uid || '').trim();
  if (!safeUid
    || typeof adminBridge?.listDocuments !== 'function'
    || typeof adminBridge?.deleteDocument !== 'function') {
    return result;
  }

  for (const sub of ACCOUNT_SCOPED_SUBCOLLECTIONS) {
    const counts = { listed: 0, removed: 0, errors: 0 };
    result.subcollections[sub] = counts;
    let pageToken = null;
    do {
      const page = await adminBridge.listDocuments({
        collectionId: `users/${safeUid}/${sub}`,
        pageSize: PAGE_SIZE,
        pageToken
      }).catch(() => null);
      if (!page || page.configured === false) break;
      for (const doc of page.documents || []) {
        const path = String(doc?.path || '');
        if (!path) continue;
        counts.listed += 1;
        try {
          await adminBridge.deleteDocument({ path });
          counts.removed += 1;
          result.removedDocuments += 1;
        } catch {
          counts.errors += 1;
          result.errors += 1;
        }
      }
      // Firestore's page token is a cursor on the last document name, so deleting the documents
      // already read does not move it forward past documents this loop has not seen yet.
      pageToken = page.nextPageToken || null;
    } while (pageToken);
  }

  for (const pathFor of ACCOUNT_SCOPED_DOCUMENT_PATHS) {
    try {
      const out = await adminBridge.deleteDocument({ path: pathFor(safeUid) });
      // A document that was not there is a successful delete, not a removed one: a retried
      // deletion must not report work it did not do.
      if (!out || out.existed !== false) result.removedTopLevelDocuments += 1;
    } catch {
      result.errors += 1;
    }
  }

  return result;
}
