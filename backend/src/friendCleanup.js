/**
 * Account deletion has to take the friend list with it.
 *
 * Every friendship is two documents: users/{uid}/friends/{other} and users/{other}/friends/{uid}.
 * The app used to sweep its own copy after calling DELETE /api/account. Since #556 the rules refuse
 * client writes to a friends document, and the sweep's failures are swallowed, so the app reports
 * the account deleted while the friend documents survive - in the user's own tree and in everyone
 * else's. This deletes both copies server-side, in the same deletion, and is safe to run twice.
 */
const FRIEND_PAGE_SIZE = 300;

export async function deleteFriendsForDeletedUser({ adminBridge, uid } = {}) {
  const result = { listed: 0, removedOwnCopies: 0, removedCounterpartCopies: 0, errors: 0 };
  const safeUid = String(uid || '').trim();
  if (!safeUid
    || typeof adminBridge?.listDocuments !== 'function'
    || typeof adminBridge?.deleteDocument !== 'function') {
    return result;
  }

  const others = [];
  let pageToken = null;
  do {
    const page = await adminBridge.listDocuments({
      collectionId: `users/${safeUid}/friends`,
      pageSize: FRIEND_PAGE_SIZE,
      pageToken
    });
    if (!page || page.configured === false) break;
    for (const doc of page.documents || []) {
      const other = String(doc?.path || '').split('/').filter(Boolean).pop();
      if (other && other !== safeUid) others.push(other);
    }
    pageToken = page.nextPageToken || null;
  } while (pageToken);
  result.listed = others.length;

  for (const other of others) {
    // The other party's copy goes first. If this run stops halfway, the deleted account's own tree
    // is the half a retry can still enumerate, so the counterpart copy is the one that must not be
    // left behind on a partial run.
    try {
      await adminBridge.deleteDocument({ path: `users/${other}/friends/${safeUid}` });
      result.removedCounterpartCopies += 1;
    } catch {
      result.errors += 1;
    }
    try {
      await adminBridge.deleteDocument({ path: `users/${safeUid}/friends/${other}` });
      result.removedOwnCopies += 1;
    } catch {
      result.errors += 1;
    }
  }
  return result;
}
