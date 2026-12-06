/**
 * Shared state for more than one backend instance.
 *
 * Everything here is coordination, never money: the ledger stays in Postgres. The interface is small
 * on purpose, so the memory implementation (single instance, tests, local development) and the Redis
 * implementation (multiple instances) can be held to the same contract test.
 *
 * See docs/DESIGN_SCALE_OUT.md for what moves here and what happens when the store is unavailable.
 */

const DEFAULT_PREFIX = 'huh:';

/** Milliseconds until a wall-clock instant, never negative. */
function ttlFrom(nowMs, ttlMs) {
  const ttl = Number(ttlMs) || 0;
  return ttl > 0 ? ttl : 0;
}

/**
 * Single-process store. Expiry is lazy (checked on read, plus a bounded sweep on write), so nothing
 * here holds a timer that would keep the process alive.
 */
export class MemoryStateStore {
  constructor({ prefix = DEFAULT_PREFIX, now = () => Date.now(), maxEntries = 100_000 } = {}) {
    this.mode = 'memory';
    this.prefix = prefix;
    this.now = now;
    this.maxEntries = maxEntries;
    this.entries = new Map(); // key -> { value, expiresAtMs }
    this.stats = { hits: 0, misses: 0, writes: 0, expired: 0 };
  }

  _key(key) {
    return `${this.prefix}${key}`;
  }

  _live(entry) {
    if (!entry) return null;
    if (entry.expiresAtMs && this.now() >= entry.expiresAtMs) {
      this.stats.expired += 1;
      return null;
    }
    return entry;
  }

  _sweepIfNeeded() {
    if (this.entries.size < this.maxEntries) return;
    for (const [key, entry] of this.entries) {
      if (!this._live(entry)) this.entries.delete(key);
    }
    if (this.entries.size >= this.maxEntries) {
      // Still full of live entries: drop the oldest, a Map keeps insertion order.
      const overflow = this.entries.size - this.maxEntries + 1;
      let dropped = 0;
      for (const key of this.entries.keys()) {
        this.entries.delete(key);
        if (++dropped >= overflow) break;
      }
    }
  }

  _put(key, value, ttlMs) {
    this._sweepIfNeeded();
    const ttl = ttlFrom(this.now(), ttlMs);
    this.entries.set(key, { value, expiresAtMs: ttl > 0 ? this.now() + ttl : 0 });
    this.stats.writes += 1;
  }

  async incrWindow(key, windowMs) {
    const k = this._key(key);
    const live = this._live(this.entries.get(k));
    const window = ttlFrom(this.now(), windowMs) || 60_000;
    if (!live) {
      this._put(k, 1, window);
      return { count: 1, resetAtMs: this.now() + window };
    }
    const count = Number(live.value) + 1;
    this.entries.set(k, { value: count, expiresAtMs: live.expiresAtMs });
    return { count, resetAtMs: live.expiresAtMs };
  }

  async getJson(key) {
    const entry = this._live(this.entries.get(this._key(key)));
    if (!entry) {
      this.stats.misses += 1;
      return null;
    }
    this.stats.hits += 1;
    return entry.value;
  }

  async setJson(key, value, ttlMs) {
    this._put(this._key(key), value, ttlMs);
    return true;
  }

  async del(key) {
    return this.entries.delete(this._key(key));
  }

  /** One winner across every instance. Returns true when this call created the key. */
  async setIfAbsent(key, value, ttlMs) {
    const k = this._key(key);
    if (this._live(this.entries.get(k))) return false;
    this._put(k, value, ttlMs);
    return true;
  }

  async hIncrBy(key, field, by = 1, ttlMs = 0) {
    const k = this._key(key);
    const live = this._live(this.entries.get(k));
    const hash = live && live.value instanceof Map ? live.value : new Map();
    const next = Number(hash.get(field) || 0) + Number(by || 0);
    hash.set(field, next);
    if (live) this.entries.set(k, { value: hash, expiresAtMs: live.expiresAtMs });
    else this._put(k, hash, ttlMs);
    return next;
  }

  async sAdd(key, member, ttlMs = 0) {
    const k = this._key(key);
    const live = this._live(this.entries.get(k));
    const set = live && live.value instanceof Set ? live.value : new Set();
    const added = !set.has(member);
    set.add(member);
    if (live) this.entries.set(k, { value: set, expiresAtMs: live.expiresAtMs });
    else this._put(k, set, ttlMs);
    return added;
  }

  async sMembers(key) {
    const entry = this._live(this.entries.get(this._key(key)));
    if (!entry || !(entry.value instanceof Set)) return [];
    return [...entry.value];
  }

  async sRem(key, member) {
    const entry = this._live(this.entries.get(this._key(key)));
    if (!entry || !(entry.value instanceof Set)) return false;
    return entry.value.delete(member);
  }

  async close() {}
}

/**
 * Redis-backed store. The client is injected: this module never opens a connection itself, so a
 * build with STATE_STORE=memory never needs the dependency.
 *
 * The client surface used here is the node-redis v4 one: incr, pExpire, pTTL, get, set (with PX and
 * NX), del, hIncrBy, sAdd, sMembers, sRem.
 */
export class RedisStateStore {
  constructor({ client, prefix = DEFAULT_PREFIX, now = () => Date.now() } = {}) {
    if (!client) throw new TypeError('RedisStateStore needs a connected client');
    this.mode = 'redis';
    this.client = client;
    this.prefix = prefix;
    this.now = now;
    this.stats = { hits: 0, misses: 0, writes: 0, expired: 0 };
  }

  _key(key) {
    return `${this.prefix}${key}`;
  }

  async incrWindow(key, windowMs) {
    const k = this._key(key);
    const window = ttlFrom(this.now(), windowMs) || 60_000;
    const count = Number(await this.client.incr(k));
    if (count === 1) await this.client.pExpire(k, window);
    const ttl = Number(await this.client.pTTL(k));
    return { count, resetAtMs: this.now() + (ttl > 0 ? ttl : window) };
  }

  async getJson(key) {
    const raw = await this.client.get(this._key(key));
    if (raw === null || raw === undefined) {
      this.stats.misses += 1;
      return null;
    }
    this.stats.hits += 1;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  async setJson(key, value, ttlMs) {
    const k = this._key(key);
    const ttl = ttlFrom(this.now(), ttlMs);
    this.stats.writes += 1;
    if (ttl > 0) await this.client.set(k, JSON.stringify(value), { PX: ttl });
    else await this.client.set(k, JSON.stringify(value));
    return true;
  }

  async del(key) {
    return (await this.client.del(this._key(key))) > 0;
  }

  async setIfAbsent(key, value, ttlMs) {
    const k = this._key(key);
    const ttl = ttlFrom(this.now(), ttlMs);
    const stored = typeof value === 'string' ? value : JSON.stringify(value);
    const res = ttl > 0
      ? await this.client.set(k, stored, { NX: true, PX: ttl })
      : await this.client.set(k, stored, { NX: true });
    return res === 'OK';
  }

  async hIncrBy(key, field, by = 1, ttlMs = 0) {
    const k = this._key(key);
    const next = Number(await this.client.hIncrBy(k, field, Number(by || 0)));
    const ttl = ttlFrom(this.now(), ttlMs);
    if (ttl > 0) await this.client.pExpire(k, ttl);
    return next;
  }

  async sAdd(key, member, ttlMs = 0) {
    const k = this._key(key);
    const added = Number(await this.client.sAdd(k, member)) > 0;
    const ttl = ttlFrom(this.now(), ttlMs);
    if (ttl > 0) await this.client.pExpire(k, ttl);
    return added;
  }

  async sMembers(key) {
    return (await this.client.sMembers(this._key(key))) || [];
  }

  async sRem(key, member) {
    return Number(await this.client.sRem(this._key(key), member)) > 0;
  }

  async close() {
    try {
      await this.client.quit?.();
    } catch {
      // A closed connection is not an error worth surfacing here.
    }
  }
}

export const STATE_STORE_MODES = Object.freeze({ MEMORY: 'memory', REDIS: 'redis' });

/** `memory` unless STATE_STORE says otherwise. A missing or unusable client stays on memory. */
export function resolveStateStoreMode(env = process.env) {
  const raw = String(env.STATE_STORE || '').trim().toLowerCase();
  if (raw === STATE_STORE_MODES.REDIS) return STATE_STORE_MODES.REDIS;
  return STATE_STORE_MODES.MEMORY;
}

export function createStateStore({ env = process.env, redisClient = null } = {}) {
  const mode = resolveStateStoreMode(env);
  if (mode === STATE_STORE_MODES.REDIS && redisClient) {
    return new RedisStateStore({ client: redisClient, prefix: String(env.STATE_STORE_PREFIX || DEFAULT_PREFIX) });
  }
  return new MemoryStateStore({ prefix: String(env.STATE_STORE_PREFIX || DEFAULT_PREFIX) });
}
