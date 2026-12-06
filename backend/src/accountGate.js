/**
 * The per-request account gate: may this user act right now, and what is their admin role?
 *
 * Every authenticated request used to answer that by opening a Postgres transaction and rewriting
 * the user row (`getUserGateState` -> `_ensureUserTx`: an upsert plus two `SELECT ... FOR UPDATE`).
 * At 30,000 active users that is one write transaction per request, and it was measured at ~311
 * requests/second against a local Postgres before the pool started timing out.
 *
 * The gate only needs the profile's status fields, which change on the order of seconds (a ban, a
 * role change), so it is read without a write and cached briefly. Money routes do not use this
 * cache: they keep reading the ledger directly.
 */

const DEFAULT_TTL_MS = 10_000;
const DEFAULT_MAX_ENTRIES = 50_000;

export function createAccountGate({
  ledgerProvider,
  ttlMs = DEFAULT_TTL_MS,
  maxEntries = DEFAULT_MAX_ENTRIES,
  now = () => Date.now()
} = {}) {
  if (typeof ledgerProvider !== 'function') {
    throw new TypeError('createAccountGate needs a ledgerProvider function');
  }
  const cache = new Map();
  const stats = { hits: 0, misses: 0, readOnly: 0, created: 0 };

  function store(uid, state) {
    if (cache.size >= maxEntries) {
      // Drop the oldest entries first: a Map keeps insertion order.
      const overflow = cache.size - maxEntries + 1;
      let dropped = 0;
      for (const key of cache.keys()) {
        cache.delete(key);
        if (++dropped >= overflow) break;
      }
    }
    cache.set(uid, { at: now(), state });
  }

  return {
    stats,

    /** Cached gate state. Never throws for an unknown user: a first sighting creates the row. */
    async get(uid) {
      const key = String(uid || '').trim();
      if (!key) return null;
      const ttl = Number(ttlMs) || 0;
      if (ttl > 0) {
        const hit = cache.get(key);
        if (hit && now() - hit.at < ttl) {
          stats.hits += 1;
          return hit.state;
        }
      }
      stats.misses += 1;
      const ledger = await ledgerProvider();
      if (!ledger) return null;
      let state = null;
      if (typeof ledger.getUserGateStateReadOnly === 'function') {
        state = await ledger.getUserGateStateReadOnly(key);
        if (state) stats.readOnly += 1;
      }
      if (!state) {
        // First request from this user: only the write path creates the user and wallet rows.
        state = await ledger.getUserGateState(key);
        stats.created += 1;
      }
      if (state && ttl > 0) store(key, state);
      return state;
    },

    /** Drop one user's cached state, for a ban or a role change that must apply immediately. */
    invalidate(uid) {
      cache.delete(String(uid || '').trim());
    },

    clear() {
      cache.clear();
    },

    size() {
      return cache.size;
    }
  };
}
