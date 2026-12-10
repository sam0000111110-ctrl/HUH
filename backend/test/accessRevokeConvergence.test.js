// A mark that fails to reach Firestore leaves the ban in the ledger and the rules blind. The ledger is
// the authority and the ban must stand, but the mirror has to converge: the row carries a durable flag
// and the account's next authenticated request lands the mark. This is that convergence, end to end.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

function startServer({ failFirstWrite = true, failAlways = false, failDeleteOnce = false } = {}) {
  const attempts = [];
  let failNext = failFirstWrite;
  let failDelete = failDeleteOnce;
  const adminBridge = {
    setDocument: async (args) => {
      // Only the revocation write fails: the ban's other claims writes are a different path and must
      // not be what this test is measuring.
      if ((failAlways || failNext) && args.fields && args.fields.accessRevokedReason) {
        failNext = false;
        attempts.push({ path: args.path, ok: false });
        throw new Error('firestore unavailable');
      }
      attempts.push({ path: args.path, ok: true, fields: args.fields });
      return { configured: true, ok: true };
    },
    deleteDocumentFields: async (args) => {
      if (failDelete) {
        failDelete = false;
        attempts.push({ path: args.path, ok: false, cleared: args.fieldPaths });
        throw new Error('firestore unavailable');
      }
      attempts.push({ path: args.path, ok: true, cleared: args.fieldPaths });
      return { configured: true, ok: true };
    },
    syncUserClaims: async () => ({ configured: true, ok: true }),
    disableAndRevokeUser: async () => ({ configured: true, ok: true })
  };
  const tokens = {
    admin_tok: { uid: 'admin_1', name: 'Admin', email: 'a@huh.app', adminRole: 'SUPER_ADMIN' },
    target_tok: { uid: 'target_1', name: 'Target', email: 't@huh.app' }
  };
  const ledger = new MemoryLedgerStore({});
  seedLedgerAdminRolesSync(ledger, { admin_1: 'SUPER_ADMIN' });
  const created = createCallServer({
    env: { LIVEKIT_URL: 'wss://test.livekit.local', LIVEKIT_API_KEY: 'lk', LIVEKIT_API_SECRET: 'lk-test' },
    ledger,
    tokenVerifier: async (token) => tokens[token] || null,
    firebaseAdminBridge: adminBridge
  });
  const { server } = created;
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      baseUrl: `http://127.0.0.1:${server.address().port}`,
      attempts,
      ledger,
      close: () => new Promise((r) => server.close(r))
    }));
  });
}

const postAs = (baseUrl, path, token, body = {}) => fetch(`${baseUrl}${path}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  body: JSON.stringify(body)
});

test('a mark that failed to reach Firestore lands on the account next authenticated request', async () => {
  const srv = await startServer();
  try {
    const ban = await postAs(srv.baseUrl, '/api/admin/users/target_1/status', 'admin_tok', { status: 'BANNED', reason: 'abuse' });
    assert.equal(ban.status, 200, `the ban itself stands even though the mirror write failed: ${await ban.clone().text()}`);

    const afterBan = await srv.ledger.getUserGateState('target_1');
    assert.equal(afterBan.user.status, 'BANNED');
    assert.equal(typeof afterBan.user.accessRevokePendingMs, 'number', 'the failed mark left a durable flag on the row');
    assert.ok(afterBan.user.accessRevokePendingMs > 0);
    assert.equal(srv.attempts.filter((a) => a.ok).length, 0, 'nothing reached Firestore yet');

    const next = await postAs(srv.baseUrl, '/api/auth/sync', 'target_tok');
    assert.equal(next.status, 403, 'the banned account is still refused on its own next request');

    const landed = srv.attempts.filter((a) => a.ok && a.fields?.accessRevokedReason === 'BANNED');
    assert.equal(landed.length, 1, 'the request retried the mark and it landed');
    assert.equal(typeof landed[0].fields.accessRevokedAtMs, 'number');

    const afterRetry = await srv.ledger.getUserGateState('target_1');
    assert.equal(afterRetry.user.accessRevokePendingMs, null, 'nothing is owed once the mirror has the mark');
  } finally {
    await srv.close();
  }
});

test('a request from a healthy account never touches Firestore', async () => {
  const srv = await startServer({ failFirstWrite: false });
  try {
    await postAs(srv.baseUrl, '/api/auth/sync', 'target_tok');
    assert.equal(srv.attempts.length, 0, 'no pending flag, no write');
  } finally {
    await srv.close();
  }
});

// The other side of the same flag. A re-activation clears the mark instead of writing one, so a failed
// clear used to leave nothing owed, no retry, and an account locked out of its own private chats until
// some later status change. It now leaves the flag too, and the same retry clears it.
test('a failed clear on re-activation converges the same way', async () => {
  const srv = await startServer({ failFirstWrite: false, failDeleteOnce: true });
  try {
    const ban = await postAs(srv.baseUrl, '/api/admin/users/target_1/status', 'admin_tok', { status: 'BANNED', reason: 'abuse' });
    assert.equal(ban.status, 200);
    assert.equal((await srv.ledger.getUserGateState('target_1')).user.accessRevokePendingMs, null, 'the mark landed, so nothing is owed yet');

    const reactivate = await postAs(srv.baseUrl, '/api/admin/users/target_1/status', 'admin_tok', { status: 'ACTIVE' });
    assert.equal(reactivate.status, 200, 'the re-activation itself stands even though the clear failed');
    const afterClear = await srv.ledger.getUserGateState('target_1');
    assert.equal(afterClear.user.status, 'ACTIVE');
    assert.equal(typeof afterClear.user.accessRevokePendingMs, 'number', 'a clear that did not land leaves the flag behind');

    const next = await postAs(srv.baseUrl, '/api/auth/sync', 'target_tok');
    assert.equal(next.status, 200, 'the account is active, so its request is served');

    const cleared = srv.attempts.filter((a) => a.ok && Array.isArray(a.cleared));
    assert.equal(cleared.length, 1, 'the request retried the clear and it landed');
    assert.deepEqual(cleared[0].cleared, ['accessRevokedAtMs', 'accessRevokedReason']);
    assert.equal((await srv.ledger.getUserGateState('target_1')).user.accessRevokePendingMs, null, 'nothing is owed once the clear landed');
  } finally {
    await srv.close();
  }
});

// A permanently failing bridge must not cost one Firestore write per request for as long as it lasts.
// The cap is one attempt per account per minute in this process, and the second request inside that
// window is served from the flag without touching Firestore.
test('a bridge that keeps failing is retried once a minute, not once a request', async () => {
  const srv = await startServer({ failAlways: true });
  try {
    const ban = await postAs(srv.baseUrl, '/api/admin/users/target_1/status', 'admin_tok', { status: 'BANNED', reason: 'abuse' });
    assert.equal(ban.status, 200);
    assert.equal(typeof (await srv.ledger.getUserGateState('target_1')).user.accessRevokePendingMs, 'number', 'the mark never landed, so the flag stands');
    assert.equal(srv.attempts.length, 1, 'the ban tried once');

    const first = await postAs(srv.baseUrl, '/api/auth/sync', 'target_tok');
    assert.equal(first.status, 403);
    assert.equal(srv.attempts.length, 2, 'the first request after the failure retries at once');

    const second = await postAs(srv.baseUrl, '/api/auth/sync', 'target_tok');
    assert.equal(second.status, 403);
    assert.equal(srv.attempts.length, 2, 'the second request inside the window does not write again');
  } finally {
    await srv.close();
  }
});

// The other half: the flag is a column, not process memory, so a restart cannot lose a mark the rules
// depend on. Read back through the same gate call the request path uses.
test('the pending flag is a column: Postgres stores it and clears it', { skip: process.env.AUDIT_PG_URL ? false : 'no Postgres configured (set AUDIT_PG_URL)', timeout: 150_000 }, async () => {
  const pg = (await import('pg')).default;
  const { PostgresLedgerStore } = await import('../src/ledgerStore.js');
  const { runMigrations } = await import('../src/migrator.js');
  const { closePoolAndDropDatabase } = await import('./helpers/pgTeardown.js');
  const base = process.env.AUDIT_PG_URL;
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  const name = `huh_conv_${process.pid}_${Date.now().toString(36)}`;
  const url = new URL(base);
  url.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: url.toString(), max: 4 });
    await runMigrations(pool);
    const store = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test' } });
    await store.ensureUser({ uid: 'flag_user', displayName: 'F' });
    assert.equal((await store.getUserGateState('flag_user')).user.accessRevokePendingMs, null, 'nothing owed to begin with');

    const at = Date.now();
    await store.markAccessRevokePending({ uid: 'flag_user', atMs: at });
    assert.equal((await store.getUserGateState('flag_user')).user.accessRevokePendingMs, at, 'the flag survives a fresh read, so it is on the row');

    await store.clearAccessRevokePending({ uid: 'flag_user' });
    assert.equal((await store.getUserGateState('flag_user')).user.accessRevokePendingMs, null, 'and clearing it is durable too');
  } finally {
    const closer = new pg.Client({ connectionString: base });
    await closer.connect().catch(() => {});
    await closePoolAndDropDatabase({ admin: closer, pool, name }).catch((err) => { console.error(err.message); });
    await closer.end().catch(() => {});
    // Every client opened here is closed, or the file passes and then hangs: this test's setup client
    // stayed connected and the process never exited, which reads as a slow file rather than a leak.
    await admin.end().catch(() => {});
  }
});

// A restart is the case the flag exists for: the process that failed the write is gone and the next
// one has only the row. This is that restart - the flag is set through one store, the account is
// banned in the same database, and a server built on a second store over that database lands the
// mark on the account's next authenticated request. The listener half is the rules file's job
// (rules.report23.test.js case 4): a mark on the document cuts an open listener; this proves the
// mark gets there after the write that was supposed to write it failed.
test('the flag survives a restart: a second process over the same database lands the mark', { skip: process.env.AUDIT_PG_URL ? false : 'no Postgres configured (set AUDIT_PG_URL)', timeout: 150_000 }, async () => {
  const pg = (await import('pg')).default;
  const { PostgresLedgerStore } = await import('../src/ledgerStore.js');
  const { runMigrations } = await import('../src/migrator.js');
  const { closePoolAndDropDatabase } = await import('./helpers/pgTeardown.js');
  const base = process.env.AUDIT_PG_URL;
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  const name = `huh_restart_${process.pid}_${Date.now().toString(36)}`;
  const url = new URL(base);
  url.pathname = `/${name}`;
  let pool = null;
  let pool2 = null;
  let server = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: url.toString(), max: 4 });
    await runMigrations(pool);
    const first = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test' } });
    await first.ensureUser({ uid: 'target_1', displayName: 'Target', email: 't@huh.app' });
    // The reviewer is created here, not by the status change: a status change reads its reviewer
    // and refuses an unknown one, so a test that leaned on the old ensure was leaning on the defect.
    await first.ensureUser({ uid: 'admin_1', displayName: 'Admin', email: 'admin@huh.app' });
    await first.setUserStatus({ reviewerUid: 'admin_1', targetUid: 'target_1', status: 'BANNED', reason: 'abuse' });
    // What the ban's failed Firestore write left behind.
    await first.markAccessRevokePending({ uid: 'target_1', atMs: Date.now() });

    // The next process: its own pool, its own store, nothing carried in memory.
    pool2 = new pg.Pool({ connectionString: url.toString(), max: 4 });
    const second = new PostgresLedgerStore({ pool: pool2, env: { NODE_ENV: 'test' } });
    assert.equal(
      (await second.getUserGateState('target_1')).user.accessRevokePendingMs === null,
      false,
      'the second process sees the flag the first one left on the row'
    );

    const attempts = [];
    const adminBridge = {
      setDocument: async (args) => { attempts.push(args); return { configured: true, ok: true }; },
      deleteDocumentFields: async (args) => { attempts.push(args); return { configured: true, ok: true }; },
      syncUserClaims: async () => ({ configured: true, ok: true }),
      disableAndRevokeUser: async () => ({ configured: true, ok: true })
    };
    const tokens = { target_tok: { uid: 'target_1', name: 'Target', email: 't@huh.app' } };
    const created = createCallServer({
      env: { LIVEKIT_URL: 'wss://test.livekit.local', LIVEKIT_API_KEY: 'lk', LIVEKIT_API_SECRET: 'lk-test' },
      ledger: second,
      tokenVerifier: async (token) => tokens[token] || null,
      firebaseAdminBridge: adminBridge
    });
    server = created.server;
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${baseUrl}/api/auth/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer target_tok' },
      body: JSON.stringify({})
    });
    assert.equal(res.status, 403, 'the banned account is still refused after the restart');
    const landed = attempts.filter((a) => a.fields?.accessRevokedReason === 'BANNED');
    assert.equal(landed.length, 1, 'the restarted process landed the mark on the next request');
    assert.equal(typeof landed[0].fields.accessRevokedAtMs, 'number');
    assert.equal(
      (await second.getUserGateState('target_1')).user.accessRevokePendingMs,
      null,
      'and nothing is owed once it landed'
    );
  } finally {
    if (server) await new Promise((r) => server.close(r)).catch(() => {});
    if (pool2) await pool2.end().catch(() => {});
    const closer = new pg.Client({ connectionString: base });
    await closer.connect().catch(() => {});
    await closePoolAndDropDatabase({ admin: closer, pool, name }).catch((err) => { console.error(err.message); });
    await closer.end().catch(() => {});
    await admin.end().catch(() => {});
  }
});
