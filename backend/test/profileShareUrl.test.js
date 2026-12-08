import test from 'node:test';
import assert from 'node:assert/strict';
import { RealtimeBroadcastAndMatchEngine } from '../src/realtimeEngine.js';

// H57: the profile link is the server's, built from the same configured origin as the stream link.
// The app used to build https://ayer.app/u/<id> itself, a domain this product does not run, so the
// QR code and the copied link pointed at nothing.

function engineWith(shareBaseUrl) {
  return new RealtimeBroadcastAndMatchEngine({
    livekitUrl: 'wss://test.livekit.cloud',
    apiKey: 'lk_key_1',
    apiSecret: 'lk_secret_super_strong_test',
    nowProvider: () => 1_780_000_000_000,
    shareBaseUrl
  });
}

test('the profile link uses the configured origin', () => {
  const engine = engineWith('https://share.example.org');
  assert.equal(engine.profileShareUrl('uid_abc123'), 'https://share.example.org/u/uid_abc123');
});

test('a configured path prefix is kept', () => {
  const engine = engineWith('https://example.org/app');
  assert.equal(engine.profileShareUrl('uid_abc123'), 'https://example.org/app/u/uid_abc123');
});

test('with no configured address there is no profile link at all', () => {
  for (const unset of [undefined, null, '', '   ']) {
    const engine = engineWith(unset);
    assert.equal(engine.profileShareUrl('uid_abc123'), null);
  }
});

test('no uid means no link, even when an address is configured', () => {
  const engine = engineWith('https://example.org');
  assert.equal(engine.profileShareUrl(''), null);
  assert.equal(engine.profileShareUrl('   '), null);
  assert.equal(engine.profileShareUrl(undefined), null);
});

test('a hostile uid cannot add path or query parts', () => {
  const engine = engineWith('https://example.org');
  assert.equal(engine.profileShareUrl('a/../b?x=1'), 'https://example.org/u/a%2F..%2Fb%3Fx%3D1');
});

test('the stream link and the profile link share one origin', () => {
  const engine = engineWith('https://example.org');
  assert.match(engine.profileShareUrl('uid_1'), /^https:\/\/example\.org\/u\//);
  assert.equal(engine.profileShareUrl('uid_1').startsWith('https://example.org/'), true);
});
