// Rows the sweep gave up on are parked as NEEDS_HUMAN and nothing else reads them: the sweep only
// queries PENDING, so without this a parked row is content that stays and nobody knows. This is the
// reader, and the one action that puts a row back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

const DOCS = {
  'content_purge_queue/OPEN_REPORT_aaaaaaaaaaaaaaaaaaaaaaaa': {
    kind: 'OPEN_REPORT', status: 'NEEDS_HUMAN', uid: 'u1', attempts: 8,
    updatedAt: '2026-12-09T08:00:00.000Z', firstAttemptAt: '2026-12-08T20:00:00.000Z',
    lastAttemptAt: '2026-12-09T07:59:00.000Z', lastError: 'storage 500'
  },
  'content_purge_queue/ACCOUNT_CONTENT_RETRY_bbbbbbbbbbbbbbbbbbbbbbbb': {
    kind: 'ACCOUNT_CONTENT_RETRY', status: 'NEEDS_HUMAN', uid: 'u2', attempts: 8,
    updatedAt: '2026-12-07T10:00:00.000Z', lastAttemptAt: '2026-12-07T11:00:00.000Z'
  },
  'content_purge_queue/MESSAGE_MEDIA_cccccccccccccccccccccccc': {
    kind: 'MESSAGE_MEDIA', status: 'PENDING', uid: 'u3', attempts: 2, updatedAt: '2026-12-09T09:00:00.000Z'
  }
};

function startServer({ pageLimit = Infinity, holdReads = 0, failAudit = false, failAuditOnce = false, failPutBack = false, failReread = false, noUpdateTime = false, onAudit = null, extraDocs = {} } = {}) {
  const writes = [];
  // The order of the two side effects is part of the contract: the row is written, then the audit
  // that records who wrote it. A test that only checks both happened cannot see a swap.
  const events = [];
  const docs = new Map(Object.entries({ ...DOCS, ...extraDocs }).map(([k, v]) => [k, { ...v }]));
  // Firestore's updateTime: bumped by every write, and what a conditional write names.
  const versions = new Map([...docs.keys()].map((k) => [k, 1]));
  const listCalls = [];
  const reads = [];
  let waiting = [];
  const adminBridge = {
    listDocuments: async ({ collectionId, pageToken = null }) => {
      assert.equal(collectionId, 'content_purge_queue');
      listCalls.push({ pageToken });
      const all = [...docs.entries()].map(([path, fields]) => ({ path, fields: { ...fields } }));
      const start = pageToken ? Number(pageToken) : 0;
      const documents = all.slice(start, start + pageLimit);
      const next = start + pageLimit < all.length ? String(start + pageLimit) : null;
      return { configured: true, documents, nextPageToken: next };
    },
    getDocument: async ({ path }) => {
      reads.push(path);
      // The second read is the re-read the unrecorded branch makes after a failed put-back.
      if (failReread && reads.length > 1) throw new Error('row store down');
      const snapshot = docs.has(path)
        ? { configured: true, exists: true, fields: { ...docs.get(path) }, ...(noUpdateTime ? {} : { updateTime: `v${versions.get(path)}` }) }
        : { configured: true, exists: false, fields: {} };
      if (holdReads > 0) {
        // Every read waits here until holdReads of them have happened, so all of them see the row
        // before any of them writes. That is the interleaving the route has to survive.
        await new Promise((resolve) => {
          waiting.push(resolve);
          if (waiting.length >= holdReads) { const go = waiting; waiting = []; go.forEach((fn) => fn()); }
        });
      }
      return snapshot;
    },
    setDocument: async (args) => {
      events.push('write');
      writes.push(args);
      // writes[0] is the requeue, writes[1] the put-back. A put-back that throws is the branch where
      // the requeue is real, unrecorded and no longer requeueable.
      if (failPutBack && writes.length > 1) throw new Error('row store down');
      if (args.precondition?.updateTime && args.precondition.updateTime !== `v${versions.get(args.path)}`) {
        return { configured: true, ok: false, conflict: true };
      }
      const existing = docs.get(args.path) || {};
      docs.set(args.path, { ...existing, ...args.fields });
      versions.set(args.path, (versions.get(args.path) || 0) + 1);
      return { configured: true, ok: true, updateTime: `v${versions.get(args.path)}` };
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
  let auditCalls = 0;
  ledger.recordAuthAudit = async (args) => {
    events.push('audit');
    auditCalls += 1;
    if (onAudit) onAudit({ docs, versions });
    if (failAudit) throw new Error('audit store down');
    if (failAuditOnce && auditCalls === 1) throw new Error('audit store down');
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
      listCalls,
      reads,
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
    const parked = body.rows.find((r) => r.path === 'content_purge_queue/OPEN_REPORT_aaaaaaaaaaaaaaaaaaaaaaaa');
    assert.equal(parked.uid, 'u1');
    assert.equal(parked.kind, 'OPEN_REPORT');
    assert.equal(parked.attempts, 8);
    assert.equal(parked.firstAttemptAtMs, Date.parse('2026-12-08T20:00:00.000Z'));
    assert.equal(parked.lastAttemptAtMs, Date.parse('2026-12-09T07:59:00.000Z'));
    assert.equal(parked.lastError, 'storage 500');

    const older = body.rows.find((r) => r.path === 'content_purge_queue/ACCOUNT_CONTENT_RETRY_bbbbbbbbbbbbbbbbbbbbbbbb');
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
    const res = await call(srv.baseUrl, 'POST', '/api/admin/content-purge/needs-human/OPEN_REPORT_aaaaaaaaaaaaaaaaaaaaaaaa/requeue', 'super_tok');
    assert.equal(res.status, 200, JSON.stringify(await res.clone().json().catch(() => ({}))));
    const write = srv.writes.find((w) => w.path === 'content_purge_queue/OPEN_REPORT_aaaaaaaaaaaaaaaaaaaaaaaa');
    assert.equal(write.fields.status, 'PENDING');
    assert.equal(write.fields.attempts, 0, 'the budget is given back, or the row parks again on the next failure');
    assert.equal(write.merge, true);
    const audit = await srv.ledger.getAuditLogs({ action: 'CONTENT_PURGE_ROW_REQUEUED', limit: 10 });
    assert.equal(audit.length, 1, 'the requeue leaves a row an admin can be held to');
    assert.equal(audit[0].actorUid, 'admin_super');
    assert.equal(audit[0].details.path, 'content_purge_queue/OPEN_REPORT_aaaaaaaaaaaaaaaaaaaaaaaa');
  } finally {
    await srv.close();
  }
});

test('a row that is not parked is not requeued, and a missing row is not invented', async () => {
  const srv = await startServer();
  try {
    const pending = await call(srv.baseUrl, 'POST', '/api/admin/content-purge/needs-human/MESSAGE_MEDIA_cccccccccccccccccccccccc/requeue', 'super_tok');
    assert.equal(pending.status, 409, 'a PENDING row is still being worked; its budget must not be reset');

    const missing = await call(srv.baseUrl, 'POST', '/api/admin/content-purge/needs-human/OPEN_REPORT_dddddddddddddddddddddddd/requeue', 'super_tok');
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
    const res = await call(srv.baseUrl, 'POST', '/api/admin/content-purge/needs-human/OPEN_REPORT_aaaaaaaaaaaaaaaaaaaaaaaa/requeue', 'mod_tok');
    assert.equal(res.status, 403, 'operator-only: a moderation admin does not get the requeue');
    assert.equal(srv.writes.length, 0, 'a refused requeue writes nothing');
    const audit = await srv.ledger.getAuditLogs({ action: 'CONTENT_PURGE_ROW_REQUEUED', limit: 10 });
    assert.equal(audit.length, 0, 'and it leaves no audit row claiming a requeue happened');
  } finally {
    await srv.close();
  }
});

const PARKED = 'OPEN_REPORT_aaaaaaaaaaaaaaaaaaaaaaaa';
const REQUEUE = (id) => `/api/admin/content-purge/needs-human/${id}/requeue`;

test('two requeues of one park: one 200, one visible refusal, one write that lands and one audit row', async () => {
  // Both reads are held until both have happened, so both see NEEDS_HUMAN with attempts 8 before
  // either writes. Before the fix both answered 200, both wrote, and the second audit row recorded
  // previousAttempts 8 for a row the first had already reset.
  const srv = await startServer({ holdReads: 2 });
  try {
    const [r1, r2] = await Promise.all([
      call(srv.baseUrl, 'POST', REQUEUE(PARKED), 'super_tok'),
      call(srv.baseUrl, 'POST', REQUEUE(PARKED), 'super_tok')
    ]);
    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [200, 409], 'one requeue wins and the other is refused out loud');
    const loser = await (r1.status === 409 ? r1 : r2).json();
    assert.equal(loser.code ?? loser.error?.code ?? loser.error, 'PURGE_ROW_CHANGED', JSON.stringify(loser));
    const audit = await srv.ledger.getAuditLogs({ action: 'CONTENT_PURGE_ROW_REQUEUED', limit: 10 });
    assert.equal(audit.length, 1, 'one park, one requeue, one audit row');
    assert.equal(audit[0].details.previousAttempts, 8);
    assert.equal(srv.docs.get(`content_purge_queue/${PARKED}`).status, 'PENDING');
  } finally {
    await srv.close();
  }
});

test('the requeue write names the version it read', async () => {
  const srv = await startServer();
  try {
    const res = await call(srv.baseUrl, 'POST', REQUEUE(PARKED), 'super_tok');
    assert.equal(res.status, 200);
    assert.deepEqual(srv.writes[0].precondition, { updateTime: 'v1' });
    assert.deepEqual(srv.events, ['write', 'audit']);
  } finally {
    await srv.close();
  }
});

test('a requeue whose audit cannot be written is put back parked and answers 500, not 200', async () => {
  const srv = await startServer({ failAudit: true });
  try {
    const res = await call(srv.baseUrl, 'POST', REQUEUE(PARKED), 'super_tok');
    assert.equal(res.status, 500);
    const row = srv.docs.get(`content_purge_queue/${PARKED}`);
    assert.equal(row.status, 'NEEDS_HUMAN', 'no requeue without a record of who did it');
    assert.equal(row.attempts, 8);
    assert.equal(row.requeuedAt, null, 'the put-back does not leave a requeuedAt on a row that was not requeued');
    assert.equal(srv.writes[1].precondition.updateTime, 'v2', 'and it names the version the requeue produced');
    const again = await call(srv.baseUrl, 'POST', REQUEUE(PARKED), 'super_tok');
    assert.equal(again.status, 500, 'and the operator can retry, instead of being told 409 for a requeue nobody recorded');
  } finally {
    await srv.close();
  }
});

test('a row id that is not a purge row id is refused before it is a path', async () => {
  const srv = await startServer({ extraDocs: { 'users/admin_a': { status: 'NEEDS_HUMAN', uid: 'admin_a' } } });
  try {
    for (const id of ['..%2Fusers%2Fadmin_a', '%2E%2E%2Fusers%2Fadmin_a', 'OPEN_REPORT_short', `OPEN_REPORT_aaaaaaaaaaaaaaaaaaaaaaaa%2F..%2F..%2Fusers%2Fadmin_a`, 'users', '%E0%A4%A']) {
      const res = await call(srv.baseUrl, 'POST', REQUEUE(id), 'super_tok');
      assert.equal(res.status, 400, id);
      const body = await res.json();
      assert.equal(body.code ?? body.error?.code ?? body.error, 'PURGE_ROW_ID_INVALID', `${id}: ${JSON.stringify(body)}`);
    }
    assert.deepEqual(srv.reads, [], 'no path was ever asked of the bridge');
    assert.equal(srv.writes.length, 0);
    assert.equal(srv.docs.get('users/admin_a').status, 'NEEDS_HUMAN');
  } finally {
    await srv.close();
  }
});

test('a queue longer than one page is listed through nextPageToken, not truncated', async () => {
  const extra = {};
  for (let i = 0; i < 5; i += 1) {
    extra[`content_purge_queue/MESSAGE_MEDIA_${String(i).repeat(24)}`] = { kind: 'MESSAGE_MEDIA', status: 'NEEDS_HUMAN', uid: `x${i}`, attempts: 8 };
  }
  // 8 docs, 2 per page: 4 pages. NEEDS_HUMAN rows: 2 from DOCS + 5 extra = 7.
  const srv = await startServer({ pageLimit: 2, extraDocs: extra });
  try {
    const seen = [];
    let token = null;
    let pages = 0;
    do {
      const q = token ? `?pageToken=${encodeURIComponent(token)}` : '';
      const res = await call(srv.baseUrl, 'GET', `/api/admin/content-purge/needs-human${q}`, 'super_tok');
      assert.equal(res.status, 200);
      const body = await res.json();
      seen.push(...body.rows.map((r) => r.path));
      token = body.nextPageToken;
      pages += 1;
    } while (token && pages < 10);
    assert.equal(pages, 4);
    assert.equal(new Set(seen).size, 7, 'every parked row is reachable');
    assert.deepEqual(srv.listCalls.map((c) => c.pageToken), [null, '2', '4', '6'], 'the token the client sent is the token the bridge got');
  } finally {
    await srv.close();
  }
});

test('a put-back that finds the row changed does not overwrite it, and says so with its own code', async () => {
  // The requeue wins, so the row is PENDING and the purge worker can take it before the audit throws.
  // Here the worker finishes the row during the audit. An unconditional put-back would write
  // NEEDS_HUMAN over a finished row.
  const srv = await startServer({
    failAudit: true,
    onAudit: ({ docs, versions }) => {
      const path = `content_purge_queue/${PARKED}`;
      docs.set(path, { ...docs.get(path), status: 'DONE' });
      versions.set(path, versions.get(path) + 1);
    }
  });
  try {
    const res = await call(srv.baseUrl, 'POST', REQUEUE(PARKED), 'super_tok');
    assert.equal(res.status, 500);
    const body = await res.json();
    assert.equal(body.code ?? body.error?.code ?? body.error, 'PURGE_REQUEUE_ROLLBACK_CONFLICT', JSON.stringify(body));
    assert.equal(srv.docs.get(`content_purge_queue/${PARKED}`).status, 'DONE', 'the worker\'s result stands');
  } finally {
    await srv.close();
  }
});

test('a requeue whose put-back also fails still answers 500, and says the row is PENDING', async () => {
  // The last branch: the audit failed and the row could not be put back, so the requeue is real,
  // unrecorded and no longer requeueable. The response used to be a bare 500 and the operator had no
  // way to learn that from the console.
  const srv = await startServer({ failAudit: true, failPutBack: true });
  try {
    const res = await call(srv.baseUrl, 'POST', REQUEUE(PARKED), 'super_tok');
    assert.equal(res.status, 500);
    const body = await res.json();
    assert.equal(body.code ?? body.error?.code ?? body.error, 'PURGE_REQUEUE_AUDIT_FAILED_NOT_RESTORED', JSON.stringify(body));
    assert.equal(body.details?.rowStatus, 'PENDING', 'the operator is told what the row actually says');
    assert.equal(body.details?.requeueLanded, true, 'and that the requeue landed');
    assert.equal(srv.docs.get(`content_purge_queue/${PARKED}`).status, 'PENDING', 'which is the truth');
  } finally {
    await srv.close();
  }
});

test('the unrecorded requeue is written to the trail as its own action', async () => {
  // One audit row for one requeue still holds: the first write failed, so the second records that a
  // requeue may have landed unrecorded, under a name that cannot be mistaken for the requeue itself.
  const srv = await startServer({ failAuditOnce: true, failPutBack: true });
  try {
    const res = await call(srv.baseUrl, 'POST', REQUEUE(PARKED), 'super_tok');
    assert.equal(res.status, 500);
    const unrecorded = await srv.ledger.getAuditLogs({ action: 'CONTENT_PURGE_ROW_REQUEUE_UNRECORDED', limit: 10 });
    assert.equal(unrecorded.length, 1, 'the trail says an unrecorded requeue may exist');
    assert.equal(unrecorded[0].targetId, 'admin_auth');
    const mark = typeof unrecorded[0].details === 'string' ? JSON.parse(unrecorded[0].details) : unrecorded[0].details;
    assert.equal(mark.path, `content_purge_queue/${PARKED}`);
    assert.equal(mark.rowStatus, 'PENDING');
    const requeued = await srv.ledger.getAuditLogs({ action: 'CONTENT_PURGE_ROW_REQUEUED', limit: 10 });
    assert.equal(requeued.length, 0, 'and it is not a record of a requeue that was written');
  } finally {
    await srv.close();
  }
});

test('a re-read that fails does not change the answer', async () => {
  const srv = await startServer({ failAudit: true, failPutBack: true, failReread: true });
  try {
    const res = await call(srv.baseUrl, 'POST', REQUEUE(PARKED), 'super_tok');
    assert.equal(res.status, 500, 'the same 500, not a different error');
    const body = await res.json();
    assert.equal(body.code ?? body.error?.code ?? body.error, 'PURGE_REQUEUE_AUDIT_FAILED_NOT_RESTORED');
    assert.equal(body.details?.rowStatus, undefined, 'no rowStatus is invented when the row cannot be read');
    assert.equal(body.details?.requeueLanded, undefined);
  } finally {
    await srv.close();
  }
});

test('a read with no updateTime is refused with 503 and writes nothing', async () => {
  // The conditional write needs the version that was read. Without it the only write left is the
  // unconditional one this route exists to avoid.
  const srv = await startServer({ noUpdateTime: true });
  try {
    const res = await call(srv.baseUrl, 'POST', REQUEUE(PARKED), 'super_tok');
    assert.equal(res.status, 503);
    assert.equal(srv.writes.length, 0);
    const audit = await srv.ledger.getAuditLogs({ action: 'CONTENT_PURGE_ROW_REQUEUED', limit: 10 });
    assert.equal(audit.length, 0);
  } finally {
    await srv.close();
  }
});
