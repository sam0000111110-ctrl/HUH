/**
 * What happens to the profile document itself when an account is deleted.
 *
 * Deleting `users/{uid}` would leave every report, moderation record and payout row pointing at a
 * document that no longer exists. So the document stays and the person leaves it: the fields that
 * name or show a human are removed, and the ones that record what the account did or what was
 * decided about it stay, with the uid as the referent they all point at.
 *
 * The profile photo needs nothing from Storage. The app stores the picked image as a device-local
 * `content://` URI in `photoUrl` (UserProfileScreen.kt:482) or the Firebase Auth account's photo
 * URL (AyerRepository.kt:550), and it never uploads a profile image: storage.rules has no profile
 * prefix, StorageMediaHelper only uploads chat media, and the backend has no photo endpoint. So
 * removing the field is the whole deletion for it.
 */

/** The name every anonymised account carries. A sentinel, not words: the client renders a
 * localised "حساب محذوف" for it, and a stored English string could not be translated later. */
export const ANONYMIZED_DISPLAY_NAME = '__deleted__';

/**
 * Fields removed outright. `email` and `dob` are only present on documents old enough to predate
 * private_settings/identity; removing a field that is not there is a no-op.
 */
export const PROFILE_FIELDS_TO_REMOVE = Object.freeze([
  'photoUrl',
  'bio',
  'country',
  'phoneNumber',
  'email',
  'dob'
]);

/**
 * Anonymises `users/{uid}` in place. Idempotent: a second run writes the same values and removes
 * fields that are already gone, so a retried deletion reports the same result and changes nothing.
 */
export async function anonymizeProfileForDeletedUser({ adminBridge, uid } = {}) {
  const result = { anonymized: false, removedFields: 0, errors: 0, reason: '' };
  const safeUid = String(uid || '').trim();
  if (!safeUid
    || typeof adminBridge?.setDocument !== 'function'
    || typeof adminBridge?.deleteDocumentFields !== 'function') {
    result.reason = 'NO_BRIDGE';
    return result;
  }

  try {
    // A merge write, so nothing this function does not name is touched: the status, moderation,
    // role and money fields the rules keep on the document survive untouched.
    await adminBridge.setDocument({
      path: `users/${safeUid}`,
      merge: true,
      fields: {
        displayName: ANONYMIZED_DISPLAY_NAME,
        profileVisibility: 'PRIVATE_HIDDEN',

      }
    });
    result.anonymized = true;
  } catch {
    result.errors += 1;
    result.reason = 'PROFILE_WRITE_FAILED';
    return result;
  }

  try {
    const cleared = await adminBridge.deleteDocumentFields({
      path: `users/${safeUid}`,
      fieldPaths: [...PROFILE_FIELDS_TO_REMOVE]
    });
    result.removedFields = Array.isArray(cleared?.cleared) ? cleared.cleared.length : PROFILE_FIELDS_TO_REMOVE.length;
  } catch {
    // The name and the visibility are already off the document; the field removal is retried by
    // the same call on a later run, so this is counted rather than thrown.
    result.errors += 1;
    result.reason = 'PROFILE_FIELDS_NOT_REMOVED';
  }

  return result;
}
