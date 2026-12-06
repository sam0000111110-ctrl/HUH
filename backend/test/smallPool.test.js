// Small-pool regression test: the pass-4 outage was a nested pool acquisition (a request holding
// one connection while asking for a second), which deadlocked at PG_POOL_MAX=20 and left requests
// sitting on the 5 s connect timeout.
//
// This test boots the real server against a real PostgreSQL with a pool of TWO connections and
// fires concurrent authenticated requests at the endpoints that used to nest. With the fix, a pool
// of 2 is enough. Without it, the requests time out.
//
// Needs a real PostgreSQL: AUDIT_PG_URL or DATABASE_URL. Skipped otherwise so `npm test` stays green.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

const env = {
  ...process.env,
  DATABASE_URL: URL_DB,
  NODE_ENV: 'development',
  ALLOW_DEV_AUTH: 'true',
  LIVEKIT_URL: 'wss://livekit.test.invalid',
  LIVEKIT_API_KEY: 'lk_key',
  LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
  PG_POOL_MAX: '2',
  PG_CONNECT_TIMEOUT_MS: '3000',
  RATE_LIMIT_PER_MINUTE: '1000000',
  RATE_LIMIT_PER_IP_AUTH_PER_MINUTE: '1000000',
  RATE_LIMIT_PER_USER_PER_MINUTE: '1000000',
  GATE_CACHE_TTL_MS: '0'
};

test('the server answers concurrent requests with a pool of two connections', { skip, timeout: 60_000 }, async () => {
  const srv = createCallServer({ env });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${srv.server.address().port}`;
  try {
    await srv.getLedger();
    await srv.getCallStore();

    const paths = ['/api/ranks/me', '/api/gifts', '/api/badges/me', '/api/config/flags', '/api/gifts/feed'];
    const requests = [];
    for (let i = 0; i < 12; i += 1) {
      for (const path of paths) {
        requests.push(
          fetch(`${base}${path}`, { headers: { authorization: `Bearer dev:smallpool${i}` } })
            .then(async (r) => ({ path, status: r.status, body: await r.text() }))
        );
      }
    }
    const results = await Promise.all(requests);
    const failed = results.filter((r) => r.status >= 500 || r.status === 0);
    assert.equal(
      failed.length,
      0,
      `no request may fail with a pool of 2; failures: ${failed.slice(0, 3).map((f) => `${f.path} -> ${f.status} ${f.body.slice(0, 80)}`).join(' | ')}`
    );
    const ok = results.filter((r) => r.status === 200).length;
    assert.ok(ok >= results.length * 0.9, `at least 90% of ${results.length} requests succeed, got ${ok}`);
  } finally {
    srv.server.close();
    if (typeof srv.getLedger === 'function') {
      const ledger = await srv.getLedger().catch(() => null);
      if (ledger && typeof ledger.close === 'function') await ledger.close().catch(() => {});
    }
  }
});
