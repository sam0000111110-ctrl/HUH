// Removing the Auth record itself when an account is deleted.
//
// The account route used to disable the record and revoke its tokens, which left the address and
// the phone number owned by an account nobody can use: signing up again with the same number hits
// the old record, and nothing about the deletion is final. Deleting the record does the revoke as
// well and frees the identifiers, so it replaces the disable on that route.
//
// It is never allowed to fail the request. By the time this runs the caller has already wiped the
// account, so a real failure falls back to the disable-and-revoke that was there before: a half
// finished deletion leaves a locked account, never an open one. A record that is already gone is
// the outcome this wants, so a retried deletion reads as done instead of as an error.

function errorMessage(err) {
  return String((err && err.message) || err || 'unknown error');
}

async function disableAndRevoke(adminBridge, uid) {
  if (!adminBridge || typeof adminBridge.disableAndRevokeUser !== 'function') return null;
  try {
    return await adminBridge.disableAndRevokeUser({ uid, disabled: true, revokeTokens: true });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

/**
 * Deletes the Auth user for an account that has just been deleted, and reports what happened.
 *
 * `authRecordGone` is the only field a caller should read for the outcome: true means the Auth
 * record is gone (deleted now, or already gone on a retry), false means it is still there and the
 * fallback disabled it.
 */
export async function deleteAuthUserForDeletedAccount({ adminBridge, uid } = {}) {
  const id = String(uid || '').trim();
  if (!id) return { authRecordGone: false, reason: 'NO_UID' };
  if (!adminBridge || typeof adminBridge.deleteUser !== 'function') {
    const fallback = await disableAndRevoke(adminBridge, id);
    return { authRecordGone: false, reason: 'NO_DELETE_SUPPORT', fallback };
  }

  let result;
  try {
    result = await adminBridge.deleteUser({ uid: id });
  } catch (err) {
    const fallback = await disableAndRevoke(adminBridge, id);
    return { authRecordGone: false, deleted: false, error: errorMessage(err), fallback };
  }

  if (!result || result.configured === false) {
    // No service account in this deployment, so the delete could not run. The disable could not
    // run either, but it is still asked for: it is the only thing that locks the account, and it
    // is the behaviour the route had before the delete existed.
    const fallback = await disableAndRevoke(adminBridge, id);
    return { ...(result || {}), authRecordGone: false, configured: false, skipped: true, fallback };
  }

  return { ...result, authRecordGone: Boolean(result.deleted || result.alreadyDeleted) };
}
