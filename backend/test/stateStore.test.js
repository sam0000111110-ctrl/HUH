// Contract test for the shared state store.
//
// The same body runs against the memory implementation and against the Redis adapter over a fake
// client, so the adapter's command usage is exercised in CI without a Redis server (there is no
// redis-server on the build machine, only redis-cli).
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStateStore, RedisStateStore, createStateStore, resolveStateStoreMode } from '../src/stateStore.js';

/** The subset of node-redis v4 the adapter uses, with real expiry. */
function fakeRedisClient({ now = () => Date.now() } = {}) {
  const data = new Map(); // key -> { value, expiresAtMs, type }
  const live = (key) => {
    const entry = data.get(key);
    if (!entry) return null;
    if (entry.expiresAtMs && now() >= entry.expiresAtMs) {
      data.delete(key);
      return null;
    }
    return entry;
  };
  const calls = [];
  return {
    calls,
    async incr(key) {
      calls.push(['incr', key]);
      const entry = live(key);
      const next = (entry ? Number(entry.value) : 0) + 1;
      data.set(key, { value: String(next), expiresAtMs: entry?.expiresAtMs || 0, type: 'string' });
      return next;
    },
    async pExpire(key, ms) {
      calls.push(['pExpire', key, ms]);
      const entry = live(key);
      if (!entry) return 0;
      entry.expiresAtMs = now() + ms;
      return 1;
    },
    async pTTL(key) {
      const entry = live(key);
      if (!entry) return -2;
      return entry.expiresAtMs ? Math.max(0, entry.expiresAtMs - now()) : -1;
    },
    async get(key) {
      const entry = live(key);
      return entry ? entry.value : null;
    },
    async set(key, value, opts = {}) {
      calls.push(['set', key, opts]);
      if (opts.NX && live(key)) return null;
      data.set(key, { value, expiresAtMs: opts.PX ? now() + opts.PX : 0, type: 'string' });
      return 'OK';
    },
    async del(key) {
      return data.delete(key) ? 1 : 0;
    },
    async hIncrBy(key, field, by) {
      const entry = live(key);
      const hash = entry ? entry.value : new Map();
      const next = Number(hash.get(field) || 0) + Number(by);
      hash.set(field, next);
      data.set(key, { value: hash, expiresAtMs: entry?.expiresAtMs || 0, type: 'hash' });
      return next;
    },
    async sAdd(key, member) {
      const entry = live(key);
      const set = entry ? entry.value : new Set();
      const added = !set.has(member);
      set.add(member);
      data.set(key, { value: set, expiresAtMs: entry?.expiresAtMs || 0, type: 'set' });
      return added ? 1 : 0;
    },
    async sMembers(key) {
      const entry = live(key);
      return entry ? [...entry.value] : [];
    },
    async sRem(key, member) {
      const entry = live(key);
      if (!entry) return 0;
      return entry.value.delete(member) ? 1 : 0;
    },
    async quit() {}
  };
}

const implementations = [
  ['memory', () => new MemoryStateStore({ now: () => clock })],
  ['redis', () => new RedisStateStore({ client: fakeRedisClient({ now: () => clock }), now: () => clock })]
];

let clock = 1_000_000;

for (const [name, build] of implementations) {
  test(`${name} store: window counters count and expire`, async () => {
    clock = 1_000_000;
    const store = build();
    const first = await store.incrWindow('rl:test', 60_000);
    assert.equal(first.count, 1);
    const second = await store.incrWindow('rl:test', 60_000);
    assert.equal(second.count, 2);
    assert.ok(second.resetAtMs > clock);
    clock += 60_001;
    const afterWindow = await store.incrWindow('rl:test', 60_000);
    assert.equal(afterWindow.count, 1, 'a new window starts after the old one expires');
  });

  test(`${name} store: JSON values round-trip and expire`, async () => {
    clock = 2_000_000;
    const store = build();
    await store.setJson('gate:u1', { status: 'ACTIVE' }, 10_000);
    assert.deepEqual(await store.getJson('gate:u1'), { status: 'ACTIVE' });
    clock += 10_001;
    assert.equal(await store.getJson('gate:u1'), null, 'expired');
    assert.equal(await store.getJson('never-set'), null);
  });

  test(`${name} store: setIfAbsent has exactly one winner`, async () => {
    clock = 3_000_000;
    const store = build();
    assert.equal(await store.setIfAbsent('bill:call1:m1', 'a', 60_000), true);
    assert.equal(await store.setIfAbsent('bill:call1:m1', 'b', 60_000), false);
    clock += 60_001;
    assert.equal(await store.setIfAbsent('bill:call1:m1', 'c', 60_000), true, 'the lease expired');
  });

  test(`${name} store: hashes and sets`, async () => {
    clock = 4_000_000;
    const store = build();
    assert.equal(await store.hIncrBy('h', 'f', 2), 2);
    assert.equal(await store.hIncrBy('h', 'f', 3), 5);
    assert.equal(await store.sAdd('q', 'u1'), true);
    assert.equal(await store.sAdd('q', 'u1'), false);
    assert.deepEqual(await store.sMembers('q'), ['u1']);
    assert.equal(await store.sRem('q', 'u1'), true);
    assert.deepEqual(await store.sMembers('q'), []);
  });

  test(`${name} store: del removes a key`, async () => {
    const store = build();
    await store.setJson('x', 1, 0);
    assert.equal(await store.del('x'), true);
    assert.equal(await store.getJson('x'), null);
  });
}

test('the store mode comes from STATE_STORE and defaults to memory', () => {
  assert.equal(resolveStateStoreMode({}), 'memory');
  assert.equal(resolveStateStoreMode({ STATE_STORE: 'redis' }), 'redis');
  assert.equal(resolveStateStoreMode({ STATE_STORE: 'REDIS' }), 'redis');
  assert.equal(resolveStateStoreMode({ STATE_STORE: 'something-else' }), 'memory');
  assert.equal(resolveStateStoreMode({ STATE_STORE: 'redis', REDIS_URL: '' }), 'redis', 'the flag decides, not REDIS_URL');
});

test('createStateStore falls back to memory when redis is asked for without a client', () => {
  const store = createStateStore({ env: { STATE_STORE: 'redis' }, redisClient: null });
  assert.equal(store.mode, 'memory', 'a build that cannot honour redis must not pretend to');
  const redis = createStateStore({ env: { STATE_STORE: 'redis' }, redisClient: fakeRedisClient() });
  assert.equal(redis.mode, 'redis');
});

test('the memory store never grows without bound', async () => {
  const store = new MemoryStateStore({ maxEntries: 5 });
  for (let i = 0; i < 20; i += 1) await store.setJson(`k${i}`, i, 60_000);
  assert.ok(store.entries.size <= 5, `size ${store.entries.size}`);
});
