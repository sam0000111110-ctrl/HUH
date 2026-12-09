/**
 * A friend target is used as a Firestore path segment, and the Admin SDK does not escape one. A
 * value carrying a slash decides where the second write lands, so it is refused before any path is
 * built rather than trusted because it came from an authenticated caller.
 */
const PLAIN_UID = /^[A-Za-z0-9_-]{1,128}$/;

export function isPlainUid(value) {
  const raw = String(value ?? '');
  if (!raw || raw !== raw.trim()) return false;
  if (raw.includes('/') || raw.includes('\\') || raw.includes('..')) return false;
  return PLAIN_UID.test(raw);
}

/**
 * How many friend requests one account may have waiting at once.
 *
 * Modest on purpose: this is spam control, not a growth gate. A person with twenty unanswered
 * requests is either very sociable or filling other people's notification lists, and the twenty-first
 * request can wait until one is answered.
 */
export const PENDING_FRIEND_REQUEST_LIMIT = 20;

/**
 * Pending outgoing requests this account already has, counted from the friends rows the server
 * writes. Null when the bridge cannot answer, which the caller treats as "no count available"
 * rather than as zero: the cap is spam control, and a counting failure should not stop a real
 * request.
 */
export async function countPendingOutgoing({ adminBridge, uid } = {}) {
  const ownerUid = String(uid || '').trim();
  if (!ownerUid || typeof adminBridge?.queryCollectionGroupPaths !== 'function') return null;
  const res = await adminBridge.queryCollectionGroupPaths({
    collectionId: 'friends',
    fieldPath: 'status',
    equalsValue: 'PENDING_OUTGOING'
  });
  const paths = Array.isArray(res?.paths) ? res.paths : [];
  const prefix = `users/${ownerUid}/friends/`;
  return paths.filter((path) => String(path).startsWith(prefix)).length;
}
