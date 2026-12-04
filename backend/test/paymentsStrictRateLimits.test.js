import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { createStrictMoneyRateLimiters, STRICT_MONEY_ROUTE_LIMITS } from '../src/hardening.js';

test('strict limiter: per-user, per-route, defaults and env overrides', () => {
  const l = createStrictMoneyRateLimiters({});
  const route = '/api/payouts/request';
  for (let i = 0; i < 5; i++) assert.equal(l.check('u1', route).allowed, true);
  const blocked = l.check('u1', route);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec > 0 && blocked.retryAfterSec <= 3600);
  assert.equal(l.check('u2', route).allowed, true, 'other users are unaffected');
  assert.equal(l.check('u1', '/api/wallet/spend').allowed, true, 'routes without a strict tier pass through');

  const custom = createStrictMoneyRateLimiters({ PAYOUT_REQUEST_LIMIT_PER_HOUR: '2' });
  assert.equal(custom.check('u', route).allowed, true);
  assert.equal(custom.check('u', route).allowed, true);
  assert.equal(custom.check('u', route).allowed, false);

  for (const bad of ['0', '-3', 'abc', '']) {
    const b = createStrictMoneyRateLimiters({ PAYOUT_REQUEST_LIMIT_PER_HOUR: bad });
    for (let i = 0; i < STRICT_MONEY_ROUTE_LIMITS[route].limit; i++) assert.equal(b.check('u', route).allowed, true);
    assert.equal(b.check('u', route).allowed, false, `bad value "${bad}" falls back to the default, not "unlimited"`);
  }
});

test('server: hammering verify-play-subscription and payouts gets 429 with Retry-After', async () => {
  const { server } = createCallServer({
    env: { LIVEKIT_URL: 'wss://t.local', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's-12345678901234567890', RATE_LIMIT_PER_MINUTE: '1000', MONEY_RATE_LIMIT_PER_MINUTE: '1000' },
    tokenVerifier: async (t) => (t === 'tok' ? { uid: 'uidX', name: 'X', email: 'x@huh.app', isAdmin: false } : null)
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const hit = (path) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok' }, body: '{}' });
    let last;
    for (let i = 0; i < 6; i++) last = await hit('/api/payouts/request');
    assert.equal(last.status, 429);
    assert.ok(Number(last.headers.get('retry-after')) > 0);
    const early = await hit('/api/billing/verify-play-subscription');
    assert.notEqual(early.status, 429, 'a separate route has its own budget');
    let sub;
    for (let i = 0; i < 11; i++) sub = await hit('/api/billing/verify-play-subscription');
    assert.equal(sub.status, 429);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
