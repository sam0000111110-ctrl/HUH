// A phone number or an email on an account is worth exactly what the proof behind it is worth. The
// client posts both, so neither is proof of anything: only the token's verified `phone_number` claim
// (and, for email, `email_verified`) says the person controls it. The flag travels with the value so
// a screen can show "unverified" instead of presenting a typed number as confirmed.
//
// One rule, used by both stores, so the memory twin and Postgres cannot disagree:
// - a different value replaces the stored one and carries the incoming flag, never the stored one,
//   because a verified account must not keep its verified flag while carrying a different number;
// - the same value keeps a verified flag it already had, and a verified claim can only raise it;
// - an empty incoming value changes nothing.
export function resolveVerifiedContact({ storedValue = '', storedVerified = false, incomingValue = '', incomingVerified = false } = {}) {
  const stored = String(storedValue || '');
  const incoming = String(incomingValue || '').trim();
  if (!incoming) return { value: stored, verified: Boolean(storedVerified) };
  if (incoming !== stored) return { value: incoming, verified: Boolean(incomingVerified) };
  return { value: incoming, verified: Boolean(storedVerified || incomingVerified) };
}
