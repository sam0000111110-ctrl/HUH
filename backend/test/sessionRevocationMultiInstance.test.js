// PROBE: two server instances over one ledger, each with its own account-gate cache.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const AUTHED_AT_MS = Date.now() - 60_000;

function start(ledger) {
  const tokens = { old_tok: { uid: 'u1', name: 'U', email: 'u@huh.app', authenticatedAtMs: AUTHED_AT_MS } };
  const created = createCallServer({
    env: { LIVEKIT_URL: 'wss://t.livekit.local', LIVEKIT_API_KEY: 'lk', LIVEKIT_API_SECRET: 's', AUTH_REVOKE_ON_LOGOUT: 'true' },
    ledger,
    tokenVerifier: async (t) => tokens[t] || null
  });
  return new Promise((resolve) => {
    created.server.listen(0, '127.0.0.1', () => resolve({
      baseUrl: `http://127.0.0.1:${created.server.address().port}`,
      close: () => new Promise((r) => created.server.close(r))
    }));
  });
}
const post = (b, p, t) => fetch(`${b}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}` }, body: '{}' });

test('PROBE: a sign-out on one instance refuses the token on another', async () => {
  const ledger = new MemoryLedgerStore({});
  const a = await start(ledger);
  const b = await start(ledger);
  try {
    const warm = await post(b.baseUrl, '/api/auth/sync', 'old_tok');
    assert.notEqual(warm.status, 401, 'instance B served the token before the sign-out (its gate is now warm)');
    const out = await post(a.baseUrl, '/api/auth/logout', 'old_tok');
    assert.equal(out.status, 200);
    const replay = await post(b.baseUrl, '/api/auth/sync', 'old_tok');
    assert.equal(replay.status, 401, 'the sign-out on A refuses the token on B, whose gate cache was warm');
    assert.equal((await replay.json()).error, 'TOKEN_REVOKED');
  } finally {
    await a.close(); await b.close();
  }
});

// The clause that makes the cross-instance case work is the fresh read, and the memory store cannot
// pin it: its gate holds the user object by reference, so the mark shows through a warm cache anyway.
// A Postgres store hands back row snapshots, so a warm gate in instance B keeps the state from before
// the sign-out - which is exactly what a second process would see. This is the test that goes red if
// `|| tokenRevocationEnabled` leaves the freshGate expression.
test('PROBE: a warm gate in another instance cannot serve the pre-sign-out state (Postgres)', { skip: process.env.AUDIT_PG_URL ? false : 'no Postgres configured (set AUDIT_PG_URL)', timeout: 180_000 }, async () => {
  const pg = (await import('pg')).default;
  const { PostgresLedgerStore } = await import('../src/ledgerStore.js');
  const { runMigrations } = await import('../src/migrator.js');
  const { closePoolAndDropDatabase } = await import('./helpers/pgTeardown.js');
  const base = process.env.AUDIT_PG_URL;
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  const name = `huh_multi_${process.pid}_${Date.now().toString(36)}`;
  const url = new URL(base);
  url.pathname = `/${name}`;
  let pool = null;
  const servers = [];
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: url.toString(), max: 6 });
    await runMigrations(pool);
    const ledger = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test' } });
    await ledger.ensureUser({ uid: 'u1', displayName: 'U', email: 'u@huh.app' });

    const tokens = { old_tok: { uid: 'u1', name: 'U', email: 'u@huh.app', authenticatedAtMs: Date.now() - 60_000 } };
    const start = () => new Promise((resolve) => {
      const created = createCallServer({
        env: { LIVEKIT_URL: 'wss://t.livekit.local', LIVEKIT_API_KEY: 'lk', LIVEKIT_API_SECRET: 's', AUTH_REVOKE_ON_LOGOUT: 'true' },
        ledger,
        tokenVerifier: async (t) => tokens[t] || null
      });
      created.server.listen(0, '127.0.0.1', () => resolve({
        baseUrl: `http://127.0.0.1:${created.server.address().port}`,
        close: () => new Promise((r) => created.server.close(r))
      }));
    });
    const a = await start();
    const b = await start();
    servers.push(a, b);
    const warm = await post(b.baseUrl, '/api/auth/sync', 'old_tok');
    assert.notEqual(warm.status, 401, 'B served the token before the sign-out, so its gate cache holds the pre-sign-out row');
    const out = await post(a.baseUrl, '/api/auth/logout', 'old_tok');
    assert.equal(out.status, 200);
    const replay = await post(b.baseUrl, '/api/auth/sync', 'old_tok');
    assert.equal(replay.status, 401, 'B refuses it: its cached row is stale, so the gate had to be read again');
    assert.equal((await replay.json()).error, 'TOKEN_REVOKED');
  } finally {
    for (const s of servers) await s.close().catch(() => {});
    const closer = new pg.Client({ connectionString: base });
    await closer.connect().catch(() => {});
    await closePoolAndDropDatabase({ admin: closer, pool, name }).catch((err) => { console.error(err.message); });
    await closer.end().catch(() => {});
    // Every client opened here is closed, or the file passes and then hangs: the setup client
    // stayed connected and the process never exited, which reads as a slow file rather than a leak.
    await admin.end().catch(() => {});
  }
});
