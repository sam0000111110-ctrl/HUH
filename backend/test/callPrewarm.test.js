import test from 'node:test';
import assert from 'node:assert/strict';
import { CallPrewarmCache } from '../src/callPrewarm.js';
import { verifyHs256Jwt } from '../src/livekitJwt.js';
import { defaultCallReliabilityConfig } from '../src/callReliability.js';

function enabledConfig() {
  const config = defaultCallReliabilityConfig();
  config.flags.startupSpeed = true;
  return config;
}

const creds = { apiKey: 'test-key', apiSecret: 'test-secret' };

test('no token is issued while the flag is off', () => {
  const cache = new CallPrewarmCache({ config: defaultCallReliabilityConfig(), now: () => 1000 });
  assert.equal(cache.enabled, false);
  assert.equal(cache.issue({ uid: 'u1', callId: 'c1', roomName: 'room-1', ...creds }), null);
});

test('an issued token verifies and is scoped to the user', () => {
  const cache = new CallPrewarmCache({ config: enabledConfig(), now: () => 1000 });
  const entry = cache.issue({ uid: 'u1', callId: 'c1', roomName: 'room-1', ...creds, livekitUrl: 'wss://livekit.example' });
  assert.ok(entry.token);
  const payload = verifyHs256Jwt(entry.token, creds.apiSecret);
  assert.equal(payload.sub, 'u1');
  assert.equal(entry.livekitUrl, 'wss://livekit.example');
  assert.ok(entry.expiresAtMs > 1000);
});

test('a fresh token is reused and a stale one is replaced', () => {
  let now = 1000;
  const cache = new CallPrewarmCache({ config: enabledConfig(), now: () => now });
  const first = cache.issue({ uid: 'u1', callId: 'c1', roomName: 'room-1', ...creds });
  const again = cache.issue({ uid: 'u1', callId: 'c1', roomName: 'room-1', ...creds });
  assert.equal(again.token, first.token);
  now = first.expiresAtMs - 10_000;
  const refreshed = cache.issue({ uid: 'u1', callId: 'c1', roomName: 'room-1', ...creds });
  assert.notEqual(refreshed.token, first.token);
});

test('a consumed token is not handed out twice', () => {
  const cache = new CallPrewarmCache({ config: enabledConfig(), now: () => 1000 });
  const first = cache.issue({ uid: 'u1', callId: 'c1', roomName: 'room-1', ...creds });
  cache.consume('u1');
  const second = cache.issue({ uid: 'u1', callId: 'c1', roomName: 'room-1', ...creds });
  assert.notEqual(second.token, first.token);
});

test('the cache stays bounded and prunes expired entries', () => {
  let now = 1000;
  const cache = new CallPrewarmCache({ config: enabledConfig(), now: () => now, maxEntries: 2 });
  cache.issue({ uid: 'u1', callId: 'c1', roomName: 'room-1', ...creds });
  cache.issue({ uid: 'u2', callId: 'c2', roomName: 'room-2', ...creds });
  cache.issue({ uid: 'u3', callId: 'c3', roomName: 'room-3', ...creds });
  assert.equal(cache.entries.size, 2);
  now += 10 * 60 * 1000;
  cache.prune();
  assert.equal(cache.entries.size, 0);
});

test('no token is issued for a room that does not exist yet', () => {
  const cache = new CallPrewarmCache({ config: enabledConfig(), now: () => 1000 });
  assert.equal(cache.issue({ uid: 'u1', ...creds }), null);
  assert.equal(cache.entries.size, 0);
});

test('the token lifetime stays short even when the config asks for an hour', () => {
  const config = enabledConfig();
  config.turn.credentialTtlSeconds = 3600;
  const cache = new CallPrewarmCache({ config, now: () => 0 });
  assert.ok(cache.ttlSeconds() <= 300);
});
