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
