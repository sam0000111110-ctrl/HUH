import test from 'node:test';
import assert from 'node:assert/strict';
import { RealtimeBroadcastAndMatchEngine, normalizeShareBaseUrl } from '../src/realtimeEngine.js';

// H86: the share link is the server's, built from configuration. The app used to assemble
// https://ayer.app/live/<id> itself, a domain nobody operating this product owns, so every link
// a user copied or sent was dead.

function engineWith(shareBaseUrl) {
  return new RealtimeBroadcastAndMatchEngine({
    livekitUrl: 'wss://test.livekit.cloud',
    apiKey: 'lk_key_1',
    apiSecret: 'lk_secret_super_strong_test',
    nowProvider: () => 1_780_000_000_000,
    shareBaseUrl
  });
}

test('a room carries the configured public link', () => {
  const engine = engineWith('https://share.example.org');
  const started = engine.startBroadcast({ hostUid: 'uid_host_1', hostName: 'Host', title: 'بث' });
  assert.equal(started.stream.shareUrl, `https://share.example.org/live/${started.stream.id}`);
});

test('a configured path prefix is kept and trailing slashes are dropped', () => {
  const engine = engineWith('https://example.org/app/');
  const started = engine.startBroadcast({ hostUid: 'uid_host_2', hostName: 'Host', title: 'بث' });
  assert.equal(started.stream.shareUrl, `https://example.org/app/live/${started.stream.id}`);
});

test('with no configured address the room has no share link at all', () => {
  for (const unset of [undefined, null, '', '   ']) {
    const engine = engineWith(unset);
    const started = engine.startBroadcast({ hostUid: 'uid_host_3', hostName: 'Host', title: 'بث' });
    // Null, not an empty string and not a made-up domain: the app draws no share action.
    assert.equal(started.stream.shareUrl, null);
  }
});

test('the room id is encoded, so a link cannot gain path or query parts', () => {
  const engine = engineWith('https://example.org');
  assert.equal(engine._buildShareUrl('a/../b?x=1'), 'https://example.org/live/a%2F..%2Fb%3Fx%3D1');
});

test('a misconfigured address fails loudly instead of silently disabling sharing', () => {
  assert.throws(() => normalizeShareBaseUrl('ayer.app'), /PUBLIC_SHARE_BASE_URL/);
  assert.throws(() => normalizeShareBaseUrl('ftp://example.org'), /PUBLIC_SHARE_BASE_URL/);
  assert.throws(() => normalizeShareBaseUrl('https://example.org/?a=1'), /PUBLIC_SHARE_BASE_URL/);
  assert.throws(() => normalizeShareBaseUrl('https://example.org/#x'), /PUBLIC_SHARE_BASE_URL/);
  assert.equal(normalizeShareBaseUrl('https://example.org/'), 'https://example.org');
});
