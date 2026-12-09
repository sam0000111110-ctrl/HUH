// A token could be replayed after logout. Nothing bound a token to a device, logout was local to the
// client, and the only revocation in the tree ran on ban, suspension, safety action and deletion - so
// a token captured before sign-out kept working until it expired.
//
// The mark is written at sign-out and compared against the token's own auth_time, which is when the
// person actually authenticated. A token issued before the mark is refused; a fresh sign-in carries a
// newer auth_time and is let through. The behaviour change is behind AUTH_REVOKE_ON_LOGOUT, off by
// default, because a client holding a token in memory sees a 401 it did not see before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

// Real wall-clock times, because the mark is written with Date.now(): the old token authenticated a
// minute ago, the fresh one a minute from now.
const AUTHED_AT_MS = Date.now() - 60_000;

function startServer({ revokeOnLogout = 'true' } = {}) {
  const tokens = {
    old_tok: { uid: 'u1', name: 'U', email: 'u@huh.app', authenticatedAtMs: AUTHED_AT_MS },
    new_tok: { uid: 'u1', name: 'U', email: 'u@huh.app', authenticatedAtMs: Date.now() + 60_000 }
  };
  const ledger = new MemoryLedgerStore({});
  const created = createCallServer({
    env: {
      LIVEKIT_URL: 'wss://test.livekit.local',
      LIVEKIT_API_KEY: 'lk',
      LIVEKIT_API_SECRET: 'lk-test',
      AUTH_REVOKE_ON_LOGOUT: revokeOnLogout
    },
    ledger,
    tokenVerifier: async (token) => tokens[token] || null
  });
  const { server } = created;
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      baseUrl: `http://127.0.0.1:${server.address().port}`,
      ledger,
      close: () => new Promise((r) => server.close(r))
    }));
  });
}

const post = (baseUrl, path, token, body = {}) => fetch(`${baseUrl}${path}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  body: JSON.stringify(body)
});

test('a token captured before sign-out is refused after it, and a fresh sign-in is not', async () => {
  const srv = await startServer();
  try {
    const before = await post(srv.baseUrl, '/api/auth/sync', 'old_tok');
    assert.notEqual(before.status, 401, 'the token works before the sign-out');

    const logout = await post(srv.baseUrl, '/api/auth/logout', 'old_tok');
    assert.equal(logout.status, 200);
    const body = await logout.json();
    assert.equal(body.revocationEnabled, true);
    assert.ok(body.revokedAfterMs > AUTHED_AT_MS, 'the mark is written past the token it is refusing');

    const replay = await post(srv.baseUrl, '/api/auth/sync', 'old_tok');
    assert.equal(replay.status, 401, 'the same token is refused after the sign-out');
    const refused = await replay.json();
    assert.equal(refused.error, 'TOKEN_REVOKED');

    const fresh = await post(srv.baseUrl, '/api/auth/sync', 'new_tok');
    assert.notEqual(fresh.status, 401, 'a newer authentication is let through');
  } finally {
    await srv.close();
  }
});

test('a smaller mark cannot lower one that is already refusing tokens', async () => {
  const ledger = new MemoryLedgerStore({});
  await ledger.ensureUser({ uid: 'skewed', displayName: 'S' });
  const late = Date.now();
  const earlier = late - 10 * 60_000;
  const first = await ledger.markSessionsValidAfter({ uid: 'skewed', atMs: late });
  assert.equal(first.sessionsValidAfterMs, late);
  // Two instances with skewed clocks, or any caller passing an older instant: lowering the mark
  // would hand back every token the earlier sign-out had already refused.
  const second = await ledger.markSessionsValidAfter({ uid: 'skewed', atMs: earlier });
  assert.equal(second.sessionsValidAfterMs, late, 'the mark stays at the later instant');
  const zero = await ledger.markSessionsValidAfter({ uid: 'skewed', atMs: 0 });
  assert.equal(zero.sessionsValidAfterMs, late, 'a zero cannot clear a revocation');
  const state = await ledger.getUserGateState('skewed');
  assert.equal(state.user.sessionsValidAfterMs, late, 'the gate the route reads still carries it');
});

test('with the flag off, signing out changes nothing a client would notice', async () => {
  const srv = await startServer({ revokeOnLogout: 'false' });
  try {
    const logout = await post(srv.baseUrl, '/api/auth/logout', 'old_tok');
    assert.equal(logout.status, 200);
    assert.equal((await logout.json()).revocationEnabled, false);
    const after = await post(srv.baseUrl, '/api/auth/sync', 'old_tok');
    assert.notEqual(after.status, 401, 'off by default, so nothing a logged-out client notices changes');
    assert.equal((await srv.ledger.getUserGateState('u1')).user.sessionsValidAfterMs, 0, 'and no mark is written');
  } finally {
    await srv.close();
  }
});

// The database half, because the memory store is a double: the mark has to survive a round trip
// through the column and come back on the gate the route reads.
test('the mark is written to the database and read back on the gate', { skip: process.env.AUDIT_PG_URL ? false : 'no Postgres configured (set AUDIT_PG_URL)', timeout: 120_000 }, async () => {
  const pg = (await import('pg')).default;
  const { PostgresLedgerStore } = await import('../src/ledgerStore.js');
  const { runMigrations } = await import('../src/migrator.js');
  const { closePoolAndDropDatabase } = await import('./helpers/pgTeardown.js');
  const base = process.env.AUDIT_PG_URL;
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  const name = `huh_session_${process.pid}_${Date.now().toString(36)}`;
  const url = new URL(base);
  url.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: url.toString(), max: 4 });
    await runMigrations(pool);
    const store = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test' } });
    await store.ensureUser({ uid: 'revoked_user', displayName: 'R' });
    const before = await store.getUserGateState('revoked_user');
    assert.equal(before.user.sessionsValidAfterMs, 0, 'a fresh account carries no mark');

    const mark = Date.now();
    const written = await store.markSessionsValidAfter({ uid: 'revoked_user', atMs: mark });
    assert.equal(written.sessionsValidAfterMs, mark);
    const after = await store.getUserGateState('revoked_user');
    assert.equal(after.user.sessionsValidAfterMs, mark, 'the gate the route reads carries the mark');

    // GREATEST in the UPDATE: a smaller write must not lower a mark that is already refusing tokens.
    const lowered = await store.markSessionsValidAfter({ uid: 'revoked_user', atMs: mark - 60_000 });
    assert.equal(lowered.sessionsValidAfterMs, mark, 'a smaller write cannot lower the mark');
    const cleared = await store.markSessionsValidAfter({ uid: 'revoked_user', atMs: 0 });
    assert.equal(cleared.sessionsValidAfterMs, mark, 'a zero cannot clear a revocation');
  } finally {
    const closer = new pg.Client({ connectionString: base });
    await closer.connect().catch(() => {});
    await closePoolAndDropDatabase({ admin: closer, pool, name }).catch((err) => { console.error(err.message); });
    await closer.end().catch(() => {});
    // Every client opened here is closed, or the file passes and then hangs: the setup client
    // stayed connected and the process never exited, which reads as a slow file rather than a leak.
    await admin.end().catch(() => {});
  }
});
