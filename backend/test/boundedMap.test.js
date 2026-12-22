// Process memory must not grow with the number of users and devices a long-lived process has ever
// seen. The four maps this pins are all caches of exactly that shape, and a plain Map never releases
// an entry: measured, one million entries costs about 97 MB of heap and is held until the process
// restarts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BoundedMap } from '../src/boundedMap.js';

test('BoundedMap: a cap holds, and the oldest entries are the ones evicted', () => {
  const map = new BoundedMap({ maxEntries: 3 });
  map.set('a', 1);
  map.set('b', 2);
  map.set('c', 3);
  map.set('d', 4);
  assert.equal(map.size(), 3, 'the cap holds');
  assert.equal(map.get('a'), undefined, 'the oldest insertion went first');
  assert.equal(map.get('b'), 2);
  assert.equal(map.get('d'), 4);
});

test('BoundedMap: a refresh does not move an entry to the back of the queue', () => {
  const map = new BoundedMap({ maxEntries: 3 });
  map.set('a', 1);
  map.set('b', 2);
  map.set('c', 3);
  map.set('a', 11);
  map.set('d', 4);
  assert.equal(map.get('a'), undefined, 'a re-written key keeps its original place in eviction order');
  assert.equal(map.get('b'), 2);
  assert.equal(map.get('d'), 4);
});

test('BoundedMap: expired entries are not returned and are reclaimed on a later write', () => {
  let now = 1_000;
  const map = new BoundedMap({ maxEntries: 10, ttlMs: 5_000, now: () => now });
  map.set('a', 1);
  map.set('b', 2);
  assert.equal(map.get('a'), 1);
  now += 6_000;
  assert.equal(map.get('a'), undefined, 'a read past the TTL is a miss');
  assert.equal(map.size(), 0, 'and it is not counted as live');
  map.set('c', 3);
  assert.equal(map.entries.size, 1, 'the expired entries were dropped when the next one was written');
});

test('BoundedMap: every entry live and the cap reached still evicts', () => {
  const map = new BoundedMap({ maxEntries: 2, ttlMs: 60_000 });
  for (let i = 0; i < 100; i += 1) map.set(`k${i}`, i);
  assert.equal(map.size(), 2, 'a burst of new keys cannot grow the map past its cap');
});

test('BoundedMap: delete and clear behave like the Map they replace', () => {
  const map = new BoundedMap({ maxEntries: 5 });
  map.set('a', 1);
  assert.equal(map.delete('a'), true);
  assert.equal(map.get('a'), undefined);
  map.set('b', 2);
  map.clear();
  assert.equal(map.size(), 0);
});

// The four maps in server.js that key on a user or a device: each must be the bounded map, not a
// plain Map. A future edit that puts one back is a memory leak that no test would otherwise notice,
// because nothing observable changes until the process has been up for weeks.
test('server: the per-device and per-account caches are bounded', () => {
  const source = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  for (const name of ['deviceSeenAt', 'emergencyStopHistory', 'accessRevokeRetryAt', 'underageLockRetryAt']) {
    const declaration = source
      .split('\n')
      .find((line) => line.trim().startsWith(`const ${name} =`));
    assert.ok(declaration, `${name} must still be declared in server.js`);
    assert.match(declaration, /new BoundedMap\(/, `${name} must be a BoundedMap, not a plain Map: ${declaration.trim()}`);
  }
});
