/**
 * A map that cannot grow without bound.
 *
 * Every long-lived process accumulates small pieces of state keyed by a user or a device: when a
 * device was last written, when an account last asked for an access revocation, the last few
 * timestamps an account pressed emergency stop. All of it is a cache - losing an entry costs one
 * extra write or one extra retry - but a plain `Map` never gives any of it back, so the process's
 * memory grows with the number of distinct users and devices it has ever seen and never falls
 * again. Measured: one million entries of this shape is about 97 MB of heap, roughly 101 bytes an
 * entry, held for the life of the process.
 *
 * Two limits, and both are needed:
 *
 *   - `ttlMs` drops entries that can no longer change a decision. What that means is the caller's
 *     business; this class only knows the deadline it is given.
 *   - `maxEntries` is the backstop for the case where every entry is still live: a burst of new
 *     devices inside one TTL window must not be able to grow the map without limit either.
 *
 * Eviction never happens on a read, so no request pays for a sweep it did not ask for. It happens
 * on a write, either because the map is full or because a quarter of the TTL has passed since the
 * last sweep - frequent enough that expired entries do not accumulate, rare enough that a hot path
 * does not walk the whole map on every write. Map preserves insertion order, so the oldest entry is
 * the first one iteration yields.
 */
export class BoundedMap {
  constructor({ maxEntries = 100_000, ttlMs = null, now = () => Date.now() } = {}) {
    const cap = Math.floor(Number(maxEntries));
    this.maxEntries = Number.isFinite(cap) && cap > 0 ? cap : 100_000;
    const ttl = Number(ttlMs);
    this.ttlMs = Number.isFinite(ttl) && ttl > 0 ? ttl : null;
    this.sweepIntervalMs = this.ttlMs === null ? null : Math.max(1, Math.floor(this.ttlMs / 4));
    this.now = now;
    this.lastSweepAt = this.now();
    this.entries = new Map();
  }

  /** The stored value, or undefined. Reads never mutate: an entry leaves on a write or not at all. */
  get(key) {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (this.ttlMs !== null && this.now() - entry.at >= this.ttlMs) return undefined;
    return entry.value;
  }

  has(key) {
    return this.get(key) !== undefined;
  }

  /**
   * Store a value. Writing an existing key refreshes it in place rather than moving it to the end:
   * for a "last seen" map that keeps eviction order equal to first-seen order, which is the order a
   * cap should evict in.
   */
  set(key, value) {
    const at = this.now();
    if (this.entries.has(key)) {
      this.entries.set(key, { value, at });
      return this;
    }
    const dueForSweep = this.sweepIntervalMs !== null && at - this.lastSweepAt >= this.sweepIntervalMs;
    if (dueForSweep || this.entries.size >= this.maxEntries) this.evict(at);
    this.entries.set(key, { value, at });
    return this;
  }

  delete(key) {
    return this.entries.delete(key);
  }

  clear() {
    this.entries.clear();
    this.lastSweepAt = this.now();
  }

  /** Live entries. Expired ones are not counted, so a test can assert what a reader would see. */
  size() {
    if (this.ttlMs === null) return this.entries.size;
    const now = this.now();
    let live = 0;
    for (const entry of this.entries.values()) if (now - entry.at < this.ttlMs) live += 1;
    return live;
  }

  /** Drop expired entries; if that is not enough, drop the oldest inserted until there is room. */
  evict(now = this.now()) {
    this.lastSweepAt = now;
    if (this.ttlMs !== null) {
      for (const [key, entry] of this.entries) {
        if (now - entry.at >= this.ttlMs) this.entries.delete(key);
      }
    }
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
  }
}
