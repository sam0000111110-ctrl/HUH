// The account status has to be ON the user document, not only in the ledger.
//
// The app's gate reads `status` from `users/{uid}`; the server only ever wrote the revocation mark
// and the reason, so the field was always the client's own default and a suspended account's device
// could not tell "never suspended" from "the server did not say". These cases go through the real
// admin status endpoint, so what they prove is the path an operator actually uses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';
import { runBackfillUserStatus } from '../scripts/backfillUserStatus.mjs';

function startServer() {
  const writes = [];
  const clears = [];
  const adminBridge = {
    setDocument: async (args) => {
      writes.push(args);
      return { configured: true, ok: true };
    },
    deleteDocumentFields: async (args) => {
      clears.push(args);
      return { configured: true, ok: true };
    },
    getDocument: async () => ({ configured: true, exists: true, fields: {} }),
    syncUserClaims: async () => ({ configured: true, ok: true }),
    disableAndRevokeUser: async () => ({ configured: true, ok: true })
  };
  const tokens = {
    admin_tok: { uid: 'admin_1', name: 'Admin', email: 'a@huh.app', adminRole: 'SUPER_ADMIN' },
    target_tok: { uid: 'target_1', name: 'Target', email: 't@huh.app' }
  };
  const ledger = new MemoryLedgerStore({});
  // Authority lives in the ledger, so the fixture puts the admin role there rather than on the token.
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
      writes,
      clears,
      getLedger: created.getLedger,
      close: () => new Promise((r) => server.close(r))
    }));
  });
}

const postStatus = (baseUrl, status) => fetch(`${baseUrl}/api/admin/users/target_1/status`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer admin_tok' },
  body: JSON.stringify({ status, reason: 'test' })
});

const statusWrites = (writes) => writes.filter((w) => w.path === 'users/target_1' && w.fields && 'status' in w.fields);

test('a suspension through the admin endpoint leaves the status on the user document', async () => {
  const srv = await startServer();
  try {
    const res = await postStatus(srv.baseUrl, 'SUSPENDED');
    assert.equal(res.status, 200);
    const written = statusWrites(srv.writes);
    assert.equal(written.length, 1, 'exactly one write carries the status');
    assert.equal(written[0].fields.status, 'SUSPENDED');
    assert.equal(written[0].merge, true, 'merged, so the write cannot drop the rest of the profile');
    // The mark the rules compare against travels in the same write, so the two can never disagree.
    assert.ok(written[0].fields.accessRevokedAtMs > Date.now(), 'the revocation mark is in the same write');
    assert.equal(written[0].fields.accessRevokedReason, 'SUSPENDED');
  } finally {
    await srv.close();
  }
});

test('re-activation sets the status back to ACTIVE and clears the mark', async () => {
  const srv = await startServer();
  try {
    assert.equal((await postStatus(srv.baseUrl, 'SUSPENDED')).status, 200);
    srv.writes.length = 0;
    srv.clears.length = 0;
    assert.equal((await postStatus(srv.baseUrl, 'ACTIVE')).status, 200);
    const written = statusWrites(srv.writes);
    assert.equal(written.length, 1, 'one write states the status');
    assert.equal(written[0].fields.status, 'ACTIVE', 'ACTIVE is written, not left absent: absence has to mean unknown');
    assert.equal(written[0].fields.accessRevokedAtMs, undefined, 'and the mark is not re-written');
    const cleared = srv.clears.filter((c) => c.path === 'users/target_1');
    assert.equal(cleared.length, 1);
    assert.deepEqual(cleared[0].fieldPaths.sort(), ['accessRevokedAtMs', 'accessRevokedReason']);
  } finally {
    await srv.close();
  }
});

test('a ban writes BANNED, which is the same word the client parses', async () => {
  const srv = await startServer();
  try {
    assert.equal((await postStatus(srv.baseUrl, 'BANNED')).status, 200);
    const written = statusWrites(srv.writes);
    assert.equal(written.length, 1);
    assert.equal(written[0].fields.status, 'BANNED');
    assert.equal(written[0].fields.accessRevokedReason, 'BANNED');
  } finally {
    await srv.close();
  }
});

// The backfill covers accounts moderated before the server wrote the field. It must write the
// ledger's status per account: a blanket ACTIVE would mark a suspended account active again.
function fakeBridge(existing) {
  const written = [];
  return {
    written,
    getDocument: async ({ path }) => {
      const uid = path.replace('users/', '');
      if (!(uid in existing)) return { configured: true, exists: false, fields: {} };
      return { configured: true, exists: true, fields: { status: existing[uid] } };
    },
    setDocument: async (args) => {
      written.push(args);
      return { configured: true, ok: true };
    }
  };
}

const fakeStore = (rows) => ({
  mode: 'fake',
  listUserStatuses: async ({ limit, offset }) => rows.slice(offset, offset + limit)
});

test('the backfill dry run counts and writes nothing', async () => {
  const bridge = fakeBridge({ a: 'ACTIVE' });
  const summary = await runBackfillUserStatus({
    store: fakeStore([{ uid: 'a', status: 'ACTIVE' }, { uid: 'b', status: 'ACTIVE' }, { uid: 'c', status: 'SUSPENDED' }]),
    bridge,
    dryRun: true
  });
  assert.equal(summary.seen, 3);
  assert.equal(summary.alreadyCurrent, 1);
  assert.equal(summary.missing, 2);
  assert.equal(summary.stale, 0);
  assert.equal(summary.written, 0);
  assert.equal(bridge.written.length, 0, 'a dry run touches nothing');
});

test('the backfill writes the ledger status, so a suspended account is not marked active', async () => {
  const bridge = fakeBridge({ a: 'ACTIVE', c: 'ACTIVE' });
  const summary = await runBackfillUserStatus({
    store: fakeStore([{ uid: 'a', status: 'ACTIVE' }, { uid: 'b', status: 'ACTIVE' }, { uid: 'c', status: 'SUSPENDED' }]),
    bridge,
    dryRun: false
  });
  assert.equal(summary.alreadyCurrent, 1);
  assert.equal(summary.missing, 1);
  assert.equal(summary.stale, 1);
  assert.equal(summary.written, 2);
  const byUid = Object.fromEntries(bridge.written.map((w) => [w.path.replace('users/', ''), w.fields.status]));
  assert.equal(byUid.b, 'ACTIVE');
  assert.equal(byUid.c, 'SUSPENDED', 'the suspended account keeps SUSPENDED, and a stale ACTIVE is corrected');
  assert.equal(bridge.written.every((w) => w.merge === true), true);
});

test('the backfill is idempotent: a second run writes nothing', async () => {
  const bridge = fakeBridge({});
  const rows = [{ uid: 'a', status: 'ACTIVE' }, { uid: 'b', status: 'BANNED' }];
  const first = await runBackfillUserStatus({ store: fakeStore(rows), bridge, dryRun: false });
  assert.equal(first.written, 2);
  // The second run sees what the first wrote.
  const after = Object.fromEntries(bridge.written.map((w) => [w.path.replace('users/', ''), w.fields.status]));
  const second = await runBackfillUserStatus({
    store: fakeStore(rows),
    bridge: fakeBridge(after),
    dryRun: false
  });
  assert.equal(second.written, 0);
  assert.equal(second.alreadyCurrent, 2);
});

test('both stores can list every account status for the backfill to walk', async () => {
  const ledger = new MemoryLedgerStore({});
  seedLedgerAdminRolesSync(ledger, { admin_1: 'SUPER_ADMIN' });
  await ledger.setUserStatus({ reviewerUid: 'admin_1', targetUid: 'u_active', status: 'ACTIVE' });
  await ledger.setUserStatus({ reviewerUid: 'admin_1', targetUid: 'u_susp', status: 'SUSPENDED' });
  await ledger.setUserStatus({ reviewerUid: 'admin_1', targetUid: 'u_ban', status: 'BANNED' });
  const all = await ledger.listUserStatuses({ limit: 10, offset: 0 });
  const byUid = Object.fromEntries(all.map((r) => [r.uid, r.status]));
  assert.equal(byUid.u_active, 'ACTIVE');
  assert.equal(byUid.u_susp, 'SUSPENDED');
  assert.equal(byUid.u_ban, 'BANNED');
  const firstPage = await ledger.listUserStatuses({ limit: 1, offset: 0 });
  assert.equal(firstPage.length, 1, 'paging works, so a large deployment can be walked');
});

// The Postgres twin is a different query, so it is proven against a live database rather than
// assumed from the memory store.
test('the Postgres store lists account statuses', {
  skip: (process.env.AUDIT_PG_URL || process.env.DATABASE_URL) ? false : 'no Postgres configured (set AUDIT_PG_URL)',
  timeout: 120_000
}, async () => {
  const pg = (await import('pg')).default;
  const { PostgresLedgerStore } = await import('../src/ledgerStore.js');
  const { runMigrations } = await import('../src/migrator.js');
  const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL;
  const name = `huh_user_status_${process.pid}_${Date.now().toString(36)}`;
  const freshUrl = new URL(URL_DB);
  freshUrl.pathname = `/${name}`;
  let pool = null;
  let admin = null;
  try {
    admin = new pg.Client({ connectionString: URL_DB });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    admin = null;
    pool = new pg.Pool({ connectionString: freshUrl.toString(), max: 4 });
    await runMigrations(pool);
    const store = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test', BANK_ENCRYPTION_KEY: 'k'.repeat(32) } });
    // admin_1 is created first: a role change names an account that exists and no longer mints one.
    await store.ensureUser({ uid: 'admin_1', displayName: 'admin_1' });
    await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'admin_1', isAdmin: true, adminRole: 'SUPER_ADMIN' });
    for (const [uid, status] of [['u_active', 'ACTIVE'], ['u_susp', 'SUSPENDED'], ['u_ban', 'BANNED']]) {
      await store.setUserStatus({ reviewerUid: 'admin_1', targetUid: uid, status });
    }
    const rows = await store.listUserStatuses({ limit: 10, offset: 0 });
    const byUid = Object.fromEntries(rows.map((r) => [r.uid, r.status]));
    assert.equal(byUid.u_active, 'ACTIVE');
    assert.equal(byUid.u_susp, 'SUSPENDED');
    assert.equal(byUid.u_ban, 'BANNED');
    assert.equal(rows.some((r) => r.uid === '__platform__'), false, 'the treasury is not an account to backfill');
  } finally {
    if (pool) await pool.end();
    if (admin) await admin.end().catch(() => {});
    const cleanup = new pg.Client({ connectionString: URL_DB });
    await cleanup.connect().catch(() => {});
    await cleanup.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => {});
    await cleanup.end().catch(() => {});
  }
});

test('the backfill writes DELETED for a deleted account whose document never got it', async () => {
  const bridge = fakeBridge({});
  const summary = await runBackfillUserStatus({
    store: fakeStore([
      { uid: 'u_deleted', status: 'ACTIVE', deletedAt: 1_700_000_000_000 },
      { uid: 'u_active', status: 'ACTIVE', deletedAt: null }
    ]),
    bridge,
    dryRun: false
  });
  const byUid = Object.fromEntries(bridge.written.map((w) => [w.path.replace('users/', ''), w.fields.status]));
  assert.equal(byUid.u_deleted, 'DELETED', 'the deletion is what the document gets, not the ledger status');
  assert.equal(byUid.u_active, 'ACTIVE');
  assert.equal(summary.byStatus.DELETED, 1);
  assert.equal(summary.written, 2);
});

test('the deleted state travels with the status out of the store', async () => {
  const ledger = new MemoryLedgerStore({});
  seedLedgerAdminRolesSync(ledger, { admin_1: 'SUPER_ADMIN' });
  await ledger.setUserStatus({ reviewerUid: 'admin_1', targetUid: 'u_active', status: 'ACTIVE' });
  await ledger.setUserStatus({ reviewerUid: 'admin_1', targetUid: 'u_gone', status: 'ACTIVE' });
  ledger.users.get('u_gone').deletedAt = 1_700_000_000_000;
  const rows = await ledger.listUserStatuses({ limit: 10, offset: 0 });
  const byUid = Object.fromEntries(rows.map((r) => [r.uid, r]));
  assert.equal(byUid.u_gone.deletedAt, 1_700_000_000_000, 'a deleted row comes back, carrying the deletion');
  assert.equal(byUid.u_active.deletedAt, null);
});

test('a document saying DELETED for an account the ledger has not deleted is left alone and counted', async () => {
  const bridge = fakeBridge({ u_conflict: 'DELETED' });
  const summary = await runBackfillUserStatus({
    store: fakeStore([{ uid: 'u_conflict', status: 'ACTIVE', deletedAt: null }]),
    bridge,
    dryRun: false
  });
  assert.equal(bridge.written.length, 0, 'the script does not un-delete an account');
  assert.equal(summary.keptDeletedOnlyOnDocument, 1, 'and the inverse mismatch has its own count');
  assert.equal(summary.stale, 0);
});

test('a deleted account whose document already says DELETED is current, not a conflict', async () => {
  const bridge = fakeBridge({ u_deleted: 'DELETED' });
  const summary = await runBackfillUserStatus({
    store: fakeStore([{ uid: 'u_deleted', status: 'ACTIVE', deletedAt: 1_700_000_000_000 }]),
    bridge,
    dryRun: false
  });
  assert.equal(bridge.written.length, 0);
  assert.equal(summary.alreadyCurrent, 1);
  assert.equal(summary.keptDeletedOnlyOnDocument, 0, 'agreement is not the conflict count');
});
