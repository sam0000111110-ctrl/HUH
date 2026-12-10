// Rows the sweep gave up on are parked as NEEDS_HUMAN and nothing else reads them: the sweep only
// queries PENDING, so without this a parked row is content that stays and nobody knows. This is the
// reader, and the one action that puts a row back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

const DOCS = {
  'content_purge_queue/OPEN_REPORT_parked': {
    kind: 'OPEN_REPORT', status: 'NEEDS_HUMAN', uid: 'u1', attempts: 8,
    updatedAt: '2026-12-09T08:00:00.000Z', firstAttemptAt: '2026-12-08T20:00:00.000Z',
    lastAttemptAt: '2026-12-09T07:59:00.000Z', lastError: 'storage 500'
  },
  'content_purge_queue/ACCOUNT_CONTENT_RETRY_old': {
    kind: 'ACCOUNT_CONTENT_RETRY', status: 'NEEDS_HUMAN', uid: 'u2', attempts: 8,
    updatedAt: '2026-12-07T10:00:00.000Z', lastAttemptAt: '2026-12-07T11:00:00.000Z'
  },
  'content_purge_queue/MESSAGE_MEDIA_pending': {
    kind: 'MESSAGE_MEDIA', status: 'PENDING', uid: 'u3', attempts: 2, updatedAt: '2026-12-09T09:00:00.000Z'
  }
};

function startServer() {
  const writes = [];
  // The order of the two side effects is part of the contract: the row is written, then the audit
  // that records who wrote it. A test that only checks both happened cannot see a swap.
  const events = [];
  const docs = new Map(Object.entries(DOCS).map(([k, v]) => [k, { ...v }]));
  const adminBridge = {
    listDocuments: async ({ collectionId }) => {
      assert.equal(collectionId, 'content_purge_queue');
      return { configured: true, documents: [...docs.entries()].map(([path, fields]) => ({ path, fields: { ...fields } })), nextPageToken: null };
    },
    getDocument: async ({ path }) => (docs.has(path) ? { configured: true, exists: true, fields: { ...docs.get(path) } } : { configured: true, exists: false, fields: {} }),
    setDocument: async (args) => {
      events.push('write');
      writes.push(args);
      const existing = docs.get(args.path) || {};
      docs.set(args.path, { ...existing, ...args.fields });
      return { configured: true, ok: true };
    },
    deleteDocumentFields: async () => ({ configured: true, ok: true }),
    syncUserClaims: async () => ({ configured: true, ok: true }),
    disableAndRevokeUser: async () => ({ configured: true, ok: true })
  };
  const tokens = {
    super_tok: { uid: 'admin_super', name: 'S', email: 's@huh.app' },
    mod_tok: { uid: 'admin_mod', name: 'M', email: 'm@huh.app' }
  };
  const ledger = new MemoryLedgerStore({});
  seedLedgerAdminRolesSync(ledger, { admin_super: 'SUPER_ADMIN', admin_mod: 'MODERATION_ADMIN' });
  const recordAuthAudit = ledger.recordAuthAudit.bind(ledger);
  ledger.recordAuthAudit = async (args) => {
    events.push('audit');
    return recordAuthAudit(args);
  };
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
      events,
      docs,
      ledger,
      close: () => new Promise((r) => server.close(r))
    }));
  });
}

const call = (baseUrl, method, path, token) => fetch(`${baseUrl}${path}`, {
  method,
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  ...(method === 'POST' ? { body: '{}' } : {})
});

test('a super admin sees the parked rows with the numbers a person needs', async () => {
  const srv = await startServer();
  try {
    const res = await call(srv.baseUrl, 'GET', '/api/admin/content-purge/needs-human', 'super_tok');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.count, 2, 'only the two NEEDS_HUMAN rows, not the PENDING one');
    const parked = body.rows.find((r) => r.path === 'content_purge_queue/OPEN_REPORT_parked');
    assert.equal(parked.uid, 'u1');
    assert.equal(parked.kind, 'OPEN_REPORT');
    assert.equal(parked.attempts, 8);
    assert.equal(parked.firstAttemptAtMs, Date.parse('2026-12-08T20:00:00.000Z'));
    assert.equal(parked.lastAttemptAtMs, Date.parse('2026-12-09T07:59:00.000Z'));
    assert.equal(parked.lastError, 'storage 500');

    const older = body.rows.find((r) => r.path === 'content_purge_queue/ACCOUNT_CONTENT_RETRY_old');
    assert.equal(older.firstAttemptAtMs, Date.parse('2026-12-07T10:00:00.000Z'), 'a row with no firstAttemptAt falls back to when it was queued');
  } finally {
    await srv.close();
  }
});

test('a moderation admin cannot read the queue', async () => {
  const srv = await startServer();
  try {
    const res = await call(srv.baseUrl, 'GET', '/api/admin/content-purge/needs-human', 'mod_tok');
    assert.equal(res.status, 403, 'operator-only: a moderation admin does not get the purge queue');
  } finally {
    await srv.close();
  }
});

test('a super admin puts a parked row back to PENDING, and the action is audited', async () => {
  const srv = await startServer();
  try {
    const res = await call(srv.baseUrl, 'POST', '/api/admin/content-purge/needs-human/OPEN_REPORT_parked/requeue', 'super_tok');
    assert.equal(res.status, 200, JSON.stringify(await res.clone().json().catch(() => ({}))));
    const write = srv.writes.find((w) => w.path === 'content_purge_queue/OPEN_REPORT_parked');
    assert.equal(write.fields.status, 'PENDING');
    assert.equal(write.fields.attempts, 0, 'the budget is given back, or the row parks again on the next failure');
    assert.equal(write.merge, true);
    const audit = await srv.ledger.getAuditLogs({ action: 'CONTENT_PURGE_ROW_REQUEUED', limit: 10 });
    assert.equal(audit.length, 1, 'the requeue leaves a row an admin can be held to');
    assert.equal(audit[0].actorUid, 'admin_super');
    assert.equal(audit[0].details.path, 'content_purge_queue/OPEN_REPORT_parked');
  } finally {
    await srv.close();
  }
});

test('a row that is not parked is not requeued, and a missing row is not invented', async () => {
  const srv = await startServer();
  try {
    const pending = await call(srv.baseUrl, 'POST', '/api/admin/content-purge/needs-human/MESSAGE_MEDIA_pending/requeue', 'super_tok');
    assert.equal(pending.status, 409, 'a PENDING row is still being worked; its budget must not be reset');

    const missing = await call(srv.baseUrl, 'POST', '/api/admin/content-purge/needs-human/nope/requeue', 'super_tok');
    assert.equal(missing.status, 404);
    assert.equal(srv.writes.length, 0, 'neither call wrote anything');
  } finally {
    await srv.close();
  }
});

test('a moderation admin cannot requeue a parked row either', async () => {
  // The read half was refused and the write half was not: the row's "both routes are super admin"
  // was true of the GET and held by nothing on the POST. The requeue spends the row's attempt
  // budget, so a moderator who can read reports must not be able to reset one.
  const srv = await startServer();
  try {
    const res = await call(srv.baseUrl, 'POST', '/api/admin/content-purge/needs-human/OPEN_REPORT_parked/requeue', 'mod_tok');
    assert.equal(res.status, 403, 'operator-only: a moderation admin does not get the requeue');
    assert.equal(srv.writes.length, 0, 'a refused requeue writes nothing');
    const audit = await srv.ledger.getAuditLogs({ action: 'CONTENT_PURGE_ROW_REQUEUED', limit: 10 });
    assert.equal(audit.length, 0, 'and it leaves no audit row claiming a requeue happened');
  } finally {
    await srv.close();
  }
});

test('the row is written before the audit that records it, and the order is asserted', async () => {
  // This order is the defect, not the contract. The audit is written after the state change, so if
  // it throws, the row is already PENDING and the operator's retry answers 409 for a requeue that
  // did happen: a real requeue, unrecorded and unretryable. The fix has its own row; when it lands,
  // this assertion is the one that changes. Until then it exists so the order cannot be swapped in
  // silence, and it is not evidence that the order is intended.
  const srv = await startServer();
  try {
    const res = await call(srv.baseUrl, 'POST', '/api/admin/content-purge/needs-human/OPEN_REPORT_parked/requeue', 'super_tok');
    assert.equal(res.status, 200);
    assert.deepEqual(srv.events, ['write', 'audit'], 'the write comes first, the audit second');
  } finally {
    await srv.close();
  }
});
