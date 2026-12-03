import test from 'node:test';
import assert from 'node:assert/strict';
import { createMoneyRateLimiter, RateLimiter, validateProductionEnv } from '../src/hardening.js';

test('RateLimiter blocks after the limit and resets after the window', () => {
  let t = 0;
  const rl = new RateLimiter({ limit: 2, windowMs: 1000, now: () => t });
  assert.equal(rl.check('a').allowed, true);
  assert.equal(rl.check('a').allowed, true);
  assert.equal(rl.check('a').allowed, false);
  assert.equal(rl.check('b').allowed, true);
  t = 1001;
  assert.equal(rl.check('a').allowed, true);
});

test('validateProductionEnv is a no-op outside production', () => {
  assert.deepEqual(validateProductionEnv({ NODE_ENV: 'development' }), []);
});

test('validateProductionEnv rejects missing, placeholder and unsafe values', () => {
  const problems = validateProductionEnv({ NODE_ENV: 'production', ALLOW_DEV_AUTH: 'true', LIVEKIT_URL: 'ws://x' });
  assert.ok(problems.some((p) => p.includes('DATABASE_URL')));
  assert.ok(problems.some((p) => p.includes('ALLOW_DEV_AUTH')));
  assert.ok(problems.some((p) => p.includes('wss://')));
});

test('validateProductionEnv accepts a complete configuration', () => {
  const env = {
    NODE_ENV: 'production',
    LIVEKIT_URL: 'wss://rtc.prod.test',
    LIVEKIT_API_KEY: 'k1',
    LIVEKIT_API_SECRET: 's1',
    FIREBASE_PROJECT_ID: 'huh-prod',
    DATABASE_URL: 'postgres://u:p@db.prod.test/huh',
    GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: '{}'
  };
  assert.deepEqual(validateProductionEnv(env), []);
});

test('money endpoints get a per-user budget, separate from the per-IP one', () => {
  const limiter = createMoneyRateLimiter({ MONEY_RATE_LIMIT_PER_MINUTE: '3' });
  const key = 'user_a:/api/wallet/gift';
  assert.equal(limiter.check(key).allowed, true);
  assert.equal(limiter.check(key).allowed, true);
  assert.equal(limiter.check(key).allowed, true);
  const blocked = limiter.check(key);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec > 0);
  assert.equal(limiter.check('user_b:/api/wallet/gift').allowed, true);
  assert.equal(limiter.check('user_a:/api/wallet/spend').allowed, true);
});

test('the money limiter defaults to 30 per minute', () => {
  const limiter = createMoneyRateLimiter({});
  for (let i = 0; i < 30; i += 1) assert.equal(limiter.check('u:/api/wallet/gift').allowed, true);
  assert.equal(limiter.check('u:/api/wallet/gift').allowed, false);
});

test('production refuses to start with more than one instance', () => {
  const env = {
    NODE_ENV: 'production',
    LIVEKIT_URL: 'wss://rtc.prod.test',
    LIVEKIT_API_KEY: 'k1',
    LIVEKIT_API_SECRET: 's1',
    FIREBASE_PROJECT_ID: 'huh-prod',
    DATABASE_URL: 'postgres://u:p@db.prod.test/huh',
    GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: '{}',
    INSTANCE_COUNT: '2'
  };
  const problems = validateProductionEnv(env);
  assert.ok(problems.some((p) => p.includes('INSTANCE_COUNT')), JSON.stringify(problems));
  assert.deepEqual(validateProductionEnv({ ...env, INSTANCE_COUNT: '1' }), []);
  assert.deepEqual(validateProductionEnv({ ...env, INSTANCE_COUNT: undefined, REPLICA_COUNT: '3' }).filter((p) => p.includes('INSTANCE_COUNT')).length, 1);
});
