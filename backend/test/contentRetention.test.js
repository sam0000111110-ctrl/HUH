import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createCallServer } from '../src/server.js';
import { runContentPurge } from '../src/contentPurge.js';
import { purgeQueueId, isPurgeQueueId } from '../src/contentRetention.js';

process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const USER = 'uidWriter1';
const OTHER = 'uidOther1';
const BUCKET_URL = 'https://firebasestorage.googleapis.com/v0/b/huh-test.appspot.com/o/';

function fakeBridge({ docs, onSet, failReports = false, failDocumentRead = null, failQuery = null } = {}) {
  const store = docs;
  const writes = [];
  return {
    store,
    writes,
    getProjectId: () => 'huh-test',
    getAccessTokenForScope: async () => 'scoped_tok',
    getDocument: async ({ path }) => {
      const clean = String(path).replace(/^\/+/, '');
      if (failDocumentRead && clean.startsWith(failDocumentRead)) throw new Error('firestore read failed');
      const doc = store.get(clean);
      return doc ? { configured: true, exists: true, fields: doc } : { configured: true, exists: false, fields: {} };
    },
    deleteDocument: async ({ path }) => {
      const clean = String(path).replace(/^\/+/, '');
      store.delete(clean);
      return { configured: true, ok: true };
    },
    setDocument: async ({ path, fields = {}, merge = true }) => {
      const clean = String(path).replace(/^\/+/, '');
      const next = merge ? { ...(store.get(clean) || {}), ...fields } : { ...fields };
      store.set(clean, next);
      writes.push({ path: clean, fields });
      if (onSet) onSet(clean, next);
      return { configured: true, ok: true };
    },
    // Firestore scopes a collection-group query to one collection name, so the fake does too.
    queryCollectionGroupPaths: async ({ collectionId, fieldPath, equalsValue }) => {
      if (failReports && collectionId === 'reports') throw new Error('firestore query failed');
      if (failQuery && collectionId === failQuery) throw new Error('firestore query failed');
      return {
        configured: true,
        paths: [...store.keys()].filter(
          (p) => p.split('/').includes(collectionId) && store.get(p)[fieldPath] === equalsValue
        )
      };
    },
    disableAndRevokeUser: async () => ({ ok: true }),
    deleteUser: async () => ({ configured: true, ok: true, deleted: true })
  };
}

function fakeFetch({ failStorage = false, sink = [] } = {}) {
  return async (url, opts = {}) => {
    if (opts.method === 'DELETE' && url.includes('storage.googleapis.com')) {
      sink.push(decodeURIComponent(url));
      return failStorage ? { ok: false, status: 500 } : { ok: true, status: 204 };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
}

async function deleteAccount({ docs, fetchImpl, adminBridge }) {
  const env = { LIVEKIT_URL: 'wss://test.livekit.local', LIVEKIT_API_KEY: 'lk_test_key', LIVEKIT_API_SECRET: 'lk-test' };
  const bridge = adminBridge || fakeBridge({ docs });
  const { server, realtimeEngine, getLedger } = createCallServer({
    env,
    tokenVerifier: async (token) => (token === 'writer_tok' ? { uid: USER, name: 'W', email: 'w@huh.app', isAdmin: false } : null),
    firebaseAdminBridge: bridge,
    fetchImpl: fetchImpl || fakeFetch()
  });
  realtimeEngine.roomCloser = async () => ({ ok: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const addr = server.address();
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/account`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer writer_tok' }
    });
    const json = await res.json();
    return { status: res.status, json, bridge, ledger: await getLedger() };
  } finally {
    await new Promise((r) => server.close(r));
  }
}

function baseDocs() {
  return new Map(Object.entries({
    'private_chats/c1/messages/m1': {
      senderId: USER,
      mediaUri: `${BUCKET_URL}private_chats%2Fc1%2F${USER}%2Fm1.jpg?alt=media&token=t`
    },
    'private_chats/c1/messages/m2': { senderId: USER, voiceFilePath: `private_chats/c1/${USER}/m2.m4a` },
    'messages/m3': { senderId: USER, text: 'hello' },
    // A stream chat with an open report: kept, and queued for the purge that runs when it closes.
    'private_chats/c9/messages/m4': { senderId: USER, streamId: 'stream_open' },
    'reports/r1': { status: 'PENDING_REVIEW', streamId: 'stream_open', reporterId: OTHER },
    'reports/r2': { status: 'RESOLVED', streamId: 'stream_closed', reporterId: USER },
    'streams/s1': { hostUid: USER },
    // The fields the app actually writes: `callerId` and `calleeId`, not `callerUid`.
    'calls/call1': { callerId: USER },
    'calls/call2': { calleeId: USER },
    [`unlocks/m1_${USER}`]: { uid: USER },
    // Someone else's documents: the queries do not return them and nothing may touch them.
    'private_chats/c2/messages/m9': { senderId: OTHER },
    'streams/s2': { hostUid: OTHER },
    'calls/call3': { callerId: OTHER, calleeId: 'uidThird1' }
  }));
}

test('deleting the account removes the messages and media the user wrote, keeps the chat under review, and queues it', async () => {
  const docs = baseDocs();
  const sink = [];
  const { status, json, bridge } = await deleteAccount({ docs, fetchImpl: fakeFetch({ sink }) });
  assert.equal(status, 200);
  assert.equal(json.deleted, true);

  assert.ok(!docs.has('private_chats/c1/messages/m1'));
  assert.ok(!docs.has('private_chats/c1/messages/m2'));
  assert.ok(!docs.has('messages/m3'));
  assert.ok(sink.some((u) => u.includes(`private_chats/c1/${USER}/m1.jpg`)), 'image object');
  assert.ok(sink.some((u) => u.includes(`private_chats/c1/${USER}/m2.m4a`)), 'voice object');

  // The chat under review stays, and so does the report protecting it.
  assert.ok(docs.has('private_chats/c9/messages/m4'));
  assert.ok(docs.has('reports/r1'));
  // The user's own resolved report and owned documents go.
  assert.ok(!docs.has('reports/r2'));
  assert.ok(!docs.has('streams/s1'));
  assert.ok(!docs.has('calls/call1'), 'the call the user placed');
  assert.ok(!docs.has('calls/call2'), 'the call the user received');
  assert.ok(!docs.has(`unlocks/m1_${USER}`));
  // Nothing of the other user's was touched.
  assert.ok(docs.has('private_chats/c2/messages/m9'));
  assert.ok(docs.has('streams/s2'));
  assert.ok(docs.has('calls/call3'), 'a call between two other accounts');

  // The kept chat is written down before anything can forget it.
  const queued = [...docs.entries()].filter(([p]) => p.startsWith('content_purge_queue/'));
  assert.equal(queued.length, 1);
  const fields = queued[0][1];
  assert.equal(fields.kind, 'OPEN_REPORT');
  assert.equal(fields.status, 'PENDING');
  assert.equal(fields.messagePath, 'private_chats/c9/messages/m4');
  assert.equal(fields.streamId, 'stream_open');
  assert.deepEqual(fields.objectPaths, []);

  assert.equal(json.contentCleanup.keptForOpenReport, 1);
  assert.equal(json.contentCleanup.removedMessages, 3);
  assert.equal(json.contentCleanup.queuedForRetry, 1);
  assert.equal(json.contentCleanup.errors, 0);
});

test('an unreadable report set deletes nothing and queues the whole cleanup for a retry', async () => {
  const docs = baseDocs();
  const sink = [];
  const bridge = fakeBridge({ docs, failReports: true });
  const { status, json } = await deleteAccount({ docs, fetchImpl: fakeFetch({ sink }), adminBridge: bridge });
  assert.equal(status, 200);
  assert.equal(json.deleted, true);

  // Fail safe: not one message, report or stream was touched.
  assert.ok(docs.has('private_chats/c1/messages/m1'));
  assert.ok(docs.has('private_chats/c1/messages/m2'));
  assert.ok(docs.has('messages/m3'));
  assert.ok(docs.has('private_chats/c9/messages/m4'));
  assert.ok(docs.has('reports/r2'));
  assert.ok(docs.has('streams/s1'));
  assert.equal(sink.length, 0);

  const queued = [...docs.entries()].filter(([p]) => p.startsWith('content_purge_queue/'));
  assert.equal(queued.length, 1);
  assert.equal(queued[0][1].kind, 'ACCOUNT_CONTENT_RETRY');
  assert.equal(queued[0][1].uid, USER);
  assert.equal(json.contentCleanup.deferredForUnknownReports, 1);
  assert.equal(json.contentCleanup.removedMessages, 0);
});

test('a media object that will not delete keeps its message and queues the object paths', async () => {
  const docs = baseDocs();
  const { status, json } = await deleteAccount({ docs, fetchImpl: fakeFetch({ failStorage: true }) });
  assert.equal(status, 200);

  // The message is the only durable reference to the object, so it stays.
  assert.ok(docs.has('private_chats/c1/messages/m1'));
  const queued = [...docs.entries()].filter(([p, v]) => p.startsWith('content_purge_queue/') && v.kind === 'MESSAGE_MEDIA');
  // Both messages with media stay: each is the only reference to an object that would not go.
  assert.equal(queued.length, 2);
  const byPath = new Map(queued.map(([, v]) => [v.messagePath, v]));
  assert.deepEqual(byPath.get('private_chats/c1/messages/m1').objectPaths, [`private_chats/c1/${USER}/m1.jpg`]);
  assert.deepEqual(byPath.get('private_chats/c1/messages/m2').objectPaths, [`private_chats/c1/${USER}/m2.m4a`]);
  // The message with no media still goes.
  assert.ok(!docs.has('messages/m3'));
  assert.equal(json.contentCleanup.queuedForRetry, 3); // the open-report chat and the two messages with media
});

test('an open report the user filed is kept with the reporter detached, not deleted', async () => {
  const docs = baseDocs();
  docs.set('reports/r3', { status: 'PENDING_REVIEW', streamId: 'stream_other', reporterId: USER, reporterName: 'W' });
  const { status, json } = await deleteAccount({ docs });
  assert.equal(status, 200);

  const kept = docs.get('reports/r3');
  assert.ok(kept, 'the open report stays as review evidence');
  assert.equal(kept.status, 'PENDING_REVIEW');
  assert.equal(kept.reporterId, 'deleted_account');
  assert.equal(kept.reporterName, '');
  assert.ok(!docs.has('reports/r2'), 'a resolved report still goes');
  assert.equal(json.contentCleanup.anonymizedReports, 1);
});

test('the purge leaves a chat alone while its report is open, and deletes it once the report closes', async () => {
  const docs = new Map(Object.entries({
    'content_purge_queue/OPEN_REPORT_x': {
      kind: 'OPEN_REPORT',
      status: 'PENDING',
      uid: USER,
      messagePath: 'private_chats/c9/messages/m4',
      streamId: 'stream_open',
      objectPaths: [`private_chats/c9/${USER}/m4.jpg`]
    },
    'private_chats/c9/messages/m4': {
      senderId: USER,
      streamId: 'stream_open',
      mediaUri: `${BUCKET_URL}private_chats%2Fc9%2F${USER}%2Fm4.jpg?alt=media&token=t`
    },
    'reports/r1': { status: 'PENDING_REVIEW', streamId: 'stream_open', reporterId: OTHER }
  }));
  const bridge = fakeBridge({ docs });
  const sink = [];

  const open = await runContentPurge({ adminBridge: bridge, fetchImpl: fakeFetch({ sink }) });
  assert.equal(open.stillOpen, 1);
  assert.equal(open.purged, 0);
  assert.ok(docs.has('private_chats/c9/messages/m4'));
  assert.ok(docs.has('content_purge_queue/OPEN_REPORT_x'));
  assert.equal(docs.get('content_purge_queue/OPEN_REPORT_x').attempts, 1);
  assert.equal(sink.length, 0);

  // The moderator closes the report: the next pass finishes the job.
  docs.set('reports/r1', { status: 'RESOLVED', streamId: 'stream_open', reporterId: OTHER });
  const closed = await runContentPurge({ adminBridge: bridge, fetchImpl: fakeFetch({ sink }) });
  assert.equal(closed.purged, 1);
  assert.ok(!docs.has('private_chats/c9/messages/m4'));
  assert.ok(!docs.has('content_purge_queue/OPEN_REPORT_x'));
  assert.ok(sink.some((u) => u.includes(`private_chats/c9/${USER}/m4.jpg`)));
});

test('the purge touches nothing while the report set cannot be read', async () => {
  const docs = new Map(Object.entries({
    'content_purge_queue/OPEN_REPORT_x': {
      kind: 'OPEN_REPORT',
      status: 'PENDING',
      uid: USER,
      messagePath: 'private_chats/c9/messages/m4',
      streamId: 'stream_open',
      objectPaths: [`private_chats/c9/${USER}/m4.jpg`]
    },
    'private_chats/c9/messages/m4': { senderId: USER, streamId: 'stream_open' },
    'reports/r1': { status: 'PENDING_REVIEW', streamId: 'stream_open', reporterId: OTHER }
  }));
  const bridge = fakeBridge({ docs, failReports: true });
  const sink = [];
  const summary = await runContentPurge({ adminBridge: bridge, fetchImpl: fakeFetch({ sink }) });
  assert.equal(summary.deferred, 1);
  assert.equal(summary.purged, 0);
  assert.ok(docs.has('private_chats/c9/messages/m4'));
  assert.ok(docs.has('content_purge_queue/OPEN_REPORT_x'));
  assert.equal(sink.length, 0);
});

test('the purge finishes a queued account cleanup once the reports can be read', async () => {
  const docs = baseDocs();
  docs.set('content_purge_queue/ACCOUNT_CONTENT_RETRY_x', {
    kind: 'ACCOUNT_CONTENT_RETRY',
    status: 'PENDING',
    uid: USER,
    reason: 'REPORTS_UNREADABLE'
  });
  const bridge = fakeBridge({ docs });
  const summary = await runContentPurge({ adminBridge: bridge, fetchImpl: fakeFetch() });
  assert.equal(summary.purged, 1);
  assert.ok(!docs.has('messages/m3'));
  assert.ok(!docs.has('content_purge_queue/ACCOUNT_CONTENT_RETRY_x'));
  // The open-report chat is still protected, and its own row is now queued.
  assert.ok(docs.has('private_chats/c9/messages/m4'));
  assert.ok([...docs.keys()].some((p) => p.startsWith('content_purge_queue/OPEN_REPORT_')));
});

test('a collection-group query that fails is reported as a failure, not read as an empty result', async () => {
  const docs = baseDocs();
  const sink = [];
  const bridge = fakeBridge({ docs, failQuery: 'streams' });
  const { status, json } = await deleteAccount({ docs, fetchImpl: fakeFetch({ sink }), adminBridge: bridge });
  assert.equal(status, 200);
  const cleanup = json.contentCleanup;

  // The failure is named: which collection, which field, and why.
  assert.equal(cleanup.queryFailed, true);
  assert.deepEqual(cleanup.queryFailures.map((f) => [f.collectionId, f.fieldPath, f.reason]), [
    ['streams', 'hostUid', 'QUERY_FAILED']
  ]);
  assert.match(cleanup.queryFailures[0].error, /firestore query failed/);

  // The stream the query would have found is still there, because the query never answered.
  assert.ok(docs.has('streams/s1'), 'the unqueried stream document must survive');
  // Everything the other queries did answer was still removed: a failure does not stop the sweep.
  assert.ok(!docs.has('private_chats/c1/messages/m1'));
  assert.ok(!docs.has('calls/call1'));
  assert.ok(!docs.has(`unlocks/m1_${USER}`));
  assert.equal(cleanup.errors, 1);

  // The failure is finishable, not only visible: the account is queued for another pass and the row
  // names the collection that did not run.
  const retryRows = [...docs.entries()]
    .filter(([path, fields]) => path.startsWith('content_purge_queue/') && fields.kind === 'ACCOUNT_CONTENT_RETRY');
  assert.equal(retryRows.length, 1, 'the failed collection must be queued');
  assert.equal(retryRows[0][1].uid, USER);
  assert.equal(retryRows[0][1].collectionId, 'streams');
  assert.equal(retryRows[0][1].fieldPath, 'hostUid');
  assert.equal(retryRows[0][1].reason, 'QUERY_FAILED');
});

test('a query that answers with no documents is an empty result, not a failure', async () => {
  const docs = new Map(Object.entries({
    'reports/r0': { status: 'RESOLVED', streamId: 'stream_closed', reporterId: OTHER },
    'streams/s9': { hostUid: OTHER }
  }));
  const sink = [];
  const { status, json } = await deleteAccount({ docs, fetchImpl: fakeFetch({ sink }) });
  assert.equal(status, 200);
  const cleanup = json.contentCleanup;
  assert.equal(cleanup.queryFailed, false);
  assert.deepEqual(cleanup.queryFailures, []);
  assert.equal(cleanup.errors, 0);
  assert.equal(cleanup.removedMessages, 0);
  assert.equal(cleanup.removedDocuments, 0);
  assert.ok(docs.has('streams/s9'), 'another account\'s stream is untouched');
});

test('the audit row carries the query failures, not just the response body', async () => {
  const docs = baseDocs();
  const sink = [];
  const bridge = fakeBridge({ docs, failQuery: 'streams' });
  const { json, ledger } = await deleteAccount({ docs, fetchImpl: fakeFetch({ sink }), adminBridge: bridge });
  assert.equal(json.contentCleanup.queryFailed, true);

  const rows = await ledger.getAuditLogs({ action: 'ACCOUNT_CONTENT_CLEANUP', targetId: USER });
  assert.equal(rows.length, 1, 'one audit row for the deletion');
  assert.equal(rows[0].details.queryFailed, true, 'the row says the scrub did not finish');
  assert.deepEqual(rows[0].details.queryFailures.map((f) => f.collectionId), ['streams']);
  assert.equal(rows[0].details.queryFailures[0].reason, 'QUERY_FAILED');
});

test('a queued account cleanup that has used its attempts is marked for a human, not retried for ever', async () => {
  const docs = baseDocs();
  docs.set('content_purge_queue/ACCOUNT_CONTENT_RETRY_capped', {
    kind: 'ACCOUNT_CONTENT_RETRY',
    status: 'PENDING',
    uid: USER,
    reason: 'QUERY_FAILED',
    attempts: 8,
    lastError: 'the collection-group query kept failing'
  });
  const bridge = fakeBridge({ docs });
  const summary = await runContentPurge({ adminBridge: bridge, fetchImpl: fakeFetch() });
  assert.equal(summary.needsHuman, 1, 'the capped row is counted as needing a human');
  const row = docs.get('content_purge_queue/ACCOUNT_CONTENT_RETRY_capped');
  assert.ok(row, 'the row is kept: a row that disappears is worse than one that retries');
  assert.equal(row.status, 'NEEDS_HUMAN');
  assert.equal(row.attempts, 8, 'the count that ended it is the cap itself, so the name and the number agree');
  assert.equal(row.lastError, 'the collection-group query kept failing', 'and the last error it saw');
  assert.ok(docs.has('messages/m3'), 'the capped row did not run a cleanup');
});

test('a queued account cleanup under the cap still runs', async () => {
  const docs = baseDocs();
  docs.set('content_purge_queue/ACCOUNT_CONTENT_RETRY_under', {
    kind: 'ACCOUNT_CONTENT_RETRY',
    status: 'PENDING',
    uid: USER,
    reason: 'QUERY_FAILED',
    attempts: 7
  });
  const bridge = fakeBridge({ docs });
  const summary = await runContentPurge({ adminBridge: bridge, fetchImpl: fakeFetch() });
  assert.equal(summary.purged, 1, 'the row under the cap is still retried');
  assert.ok(!docs.has('messages/m3'));
  assert.ok(!docs.has('content_purge_queue/ACCOUNT_CONTENT_RETRY_under'));
});

test('two queued rows for one account run one cleanup, and both rows finish', async () => {
  const docs = baseDocs();
  for (const collectionId of ['messages', 'private_chats']) {
    docs.set(`content_purge_queue/ACCOUNT_CONTENT_RETRY_${collectionId}`, {
      kind: 'ACCOUNT_CONTENT_RETRY',
      status: 'PENDING',
      uid: USER,
      reason: 'QUERY_FAILED',
      collectionId
    });
  }
  const bridge = fakeBridge({ docs });
  const cleanups = [];
  const summary = await runContentPurge({
    adminBridge: bridge,
    fetchImpl: fakeFetch(),
    cleanupFn: async ({ uid }) => {
      cleanups.push(uid);
      return { deferredForUnknownReports: 0, errors: 0 };
    }
  });
  assert.deepEqual(cleanups, [USER], 'the cleanup itself ran once, which is what a revert of the grouping breaks');
  assert.equal(summary.accounts, 1, 'and the counter agrees');
  assert.equal(summary.purged, 2, 'and both rows finish');
  assert.ok(!docs.has('content_purge_queue/ACCOUNT_CONTENT_RETRY_messages'));
  assert.ok(!docs.has('content_purge_queue/ACCOUNT_CONTENT_RETRY_private_chats'));
});

test('a report-read outage does not charge attempts to an account whose cleanup never ran', async () => {
  const docs = baseDocs();
  docs.set('content_purge_queue/ACCOUNT_CONTENT_RETRY_outage', {
    kind: 'ACCOUNT_CONTENT_RETRY',
    status: 'PENDING',
    uid: USER,
    reason: 'QUERY_FAILED',
    attempts: 8
  });
  const bridge = fakeBridge({ docs, failReports: true });
  const summary = await runContentPurge({ adminBridge: bridge, fetchImpl: fakeFetch() });
  const row = docs.get('content_purge_queue/ACCOUNT_CONTENT_RETRY_outage');
  assert.equal(row.status, 'PENDING', 'a deferral is not an attempt, so the row is not parked');
  assert.equal(row.attempts, 8, 'and its count is untouched');
  assert.equal(summary.deferred, 1);
  assert.equal(summary.needsHuman, 0);
  assert.ok(docs.has('messages/m3'), 'nothing was purged while the reports could not be read');
});

test('a clean sweep reports zero for the counters the run log reads', async () => {
  const docs = baseDocs();
  const bridge = fakeBridge({ docs });
  const summary = await runContentPurge({ adminBridge: bridge, fetchImpl: fakeFetch() });
  assert.equal(summary.accounts, 0, 'no account cleanup ran, so the field is 0 and not undefined');
  assert.equal(summary.needsHuman, 0);
  assert.deepEqual(summary.needsHumanRows, []);
});

test('a parked row is named in the run log, so it is visible without opening the queue', async () => {
  const docs = baseDocs();
  docs.set('content_purge_queue/ACCOUNT_CONTENT_RETRY_parked', {
    kind: 'ACCOUNT_CONTENT_RETRY',
    status: 'PENDING',
    uid: USER,
    reason: 'QUERY_FAILED',
    attempts: 8
  });
  const bridge = fakeBridge({ docs });
  const warnings = [];
  const realWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  let summary;
  try {
    summary = await runContentPurge({ adminBridge: bridge, fetchImpl: fakeFetch() });
  } finally {
    console.warn = realWarn;
  }
  assert.deepEqual(summary.needsHumanRows, ['content_purge_queue/ACCOUNT_CONTENT_RETRY_parked']);
  const logPath = [...docs.keys()].find((k) => k.startsWith('content_purge_log/'));
  assert.ok(logPath, 'the sweep wrote its run log');
  assert.equal(warnings.length, 1, 'and the sweep alerts on it rather than only counting it');
  assert.match(warnings[0], /need a human/);
  assert.match(warnings[0], /ACCOUNT_CONTENT_RETRY_parked/, 'the alert names the row');
  const logged = docs.get(logPath);
  assert.equal(logged.needsHuman, 1, 'the log carries the count');
  assert.deepEqual(logged.needsHumanRows, ['content_purge_queue/ACCOUNT_CONTENT_RETRY_parked'], 'and the paths');
});

test('a dry run still records that a row is parked, on purpose', async () => {
  const docs = baseDocs();
  docs.set('content_purge_queue/ACCOUNT_CONTENT_RETRY_dry', {
    kind: 'ACCOUNT_CONTENT_RETRY',
    status: 'PENDING',
    uid: USER,
    reason: 'QUERY_FAILED',
    attempts: 8
  });
  const bridge = fakeBridge({ docs });
  await runContentPurge({ adminBridge: bridge, fetchImpl: fakeFetch(), dryRun: true });
  const row = docs.get('content_purge_queue/ACCOUNT_CONTENT_RETRY_dry');
  assert.equal(row.status, 'NEEDS_HUMAN', 'the status change is recorded even on a dry run');
  assert.ok(docs.has('messages/m3'), 'and nothing was deleted');
});

test('a per-account deferral is not an attempt either, however many sweeps it lasts', async () => {
  const docs = baseDocs();
  const path = 'content_purge_queue/ACCOUNT_CONTENT_RETRY_defer';
  docs.set(path, {
    kind: 'ACCOUNT_CONTENT_RETRY',
    status: 'PENDING',
    uid: USER,
    reason: 'QUERY_FAILED',
    attempts: 7
  });
  const bridge = fakeBridge({ docs });
  const deferring = async () => ({ deferredForUnknownReports: 1, errors: 0 });
  for (let sweep = 1; sweep <= 9; sweep += 1) {
    const summary = await runContentPurge({ adminBridge: bridge, fetchImpl: fakeFetch(), cleanupFn: deferring });
    assert.equal(summary.needsHuman, 0, `sweep ${sweep} did not park the row`);
    assert.equal(summary.deferred, 1, `sweep ${sweep} counted the deferral once, in the one field`);
    assert.equal(summary.deferrals, undefined, `sweep ${sweep} has no second field to disagree with it`);
  }
  const row = docs.get(path);
  assert.equal(row.status, 'PENDING', 'nine deferrals leave it queued, not parked');
  assert.equal(row.attempts, 7, 'and the attempt count untouched');
  assert.ok(docs.has('messages/m3'), 'the content is still there because no cleanup ever completed');
});

test('only a cleanup that ran and returned errors counts toward the cap', async () => {
  const docs = baseDocs();
  const path = 'content_purge_queue/ACCOUNT_CONTENT_RETRY_fail';
  docs.set(path, {
    kind: 'ACCOUNT_CONTENT_RETRY',
    status: 'PENDING',
    uid: USER,
    reason: 'QUERY_FAILED',
    attempts: 7
  });
  const bridge = fakeBridge({ docs });
  const failing = async () => ({ deferredForUnknownReports: 0, errors: 2 });
  const first = await runContentPurge({ adminBridge: bridge, fetchImpl: fakeFetch(), cleanupFn: failing });
  assert.equal(first.needsHuman, 0, 'one failure is under the cap');
  assert.equal(docs.get(path).attempts, 8, 'a cleanup that ran and failed is an attempt');
  const second = await runContentPurge({ adminBridge: bridge, fetchImpl: fakeFetch(), cleanupFn: failing });
  assert.equal(second.needsHuman, 1, 'and at the cap the row is parked');
  assert.equal(docs.get(path).status, 'NEEDS_HUMAN');
});

test('a report-read outage does not charge attempts to an open report or a message media row either', async () => {
  const docs = baseDocs();
  const openPath = 'content_purge_queue/OPEN_REPORT_outage';
  const mediaPath = 'content_purge_queue/MESSAGE_MEDIA_outage';
  docs.set(openPath, { kind: 'OPEN_REPORT', status: 'PENDING', streamId: 'stream_gone', attempts: 8 });
  docs.set(mediaPath, { kind: 'MESSAGE_MEDIA', status: 'PENDING', attempts: 8 });
  const bridge = fakeBridge({ docs, failReports: true });
  const summary = await runContentPurge({ adminBridge: bridge, fetchImpl: fakeFetch() });
  for (const path of [openPath, mediaPath]) {
    const row = docs.get(path);
    assert.equal(row.status, 'PENDING', `${path} is still queued: the outage is not the row's fault`);
    assert.equal(row.attempts, 8, `${path} keeps its count, because nothing was attempted`);
  }
  assert.equal(summary.deferred, 2, 'both rows are counted as deferred once');
  assert.equal(summary.needsHuman, 0, 'and neither is parked');
});

test('the first attempt is stamped on the row once, and kept when the row is retried', async () => {
  // The listing reads `firstAttemptAt` so a human can see how long a row has been failing, and the
  // listing test supplies it in its own fixture - so removing the write that puts it there kept the
  // whole suite green. This is that write.
  const docs = new Map(Object.entries({
    'content_purge_queue/OPEN_REPORT_x': {
      kind: 'OPEN_REPORT',
      status: 'PENDING',
      uid: USER,
      messagePath: 'private_chats/c9/messages/m4',
      streamId: 'stream_open',
      objectPaths: [`private_chats/c9/${USER}/m4.jpg`],
      // Fixed, not generated: the write under test copies this string, and two passes in the same
      // millisecond would otherwise agree on a freshly minted timestamp too. The assertion has to
      // be about the field being carried, not about the clock being slow.
      firstAttemptAt: '2026-12-08T20:00:00.000Z'
    },
    'private_chats/c9/messages/m4': { senderId: USER, streamId: 'stream_open' },
    'reports/r1': { status: 'PENDING_REVIEW', streamId: 'stream_open', reporterId: OTHER }
  }));
  const bridge = fakeBridge({ docs });
  const rowWrites = () => bridge.writes.filter((w) => w.path === 'content_purge_queue/OPEN_REPORT_x');

  const FIRST = '2026-12-08T20:00:00.000Z';
  await runContentPurge({ adminBridge: bridge, fetchImpl: fakeFetch() });
  const first = rowWrites()[0];
  assert.ok(first, 'the attempt was recorded');
  // The exact string, so a freshly minted timestamp on every attempt cannot satisfy this.
  assert.equal(first.fields.firstAttemptAt, FIRST, 'the write carries the first attempt the row already holds');

  // A second pass keeps it: it is the first attempt, not the latest one. The value is a fixed
  // string, so an overwrite is red even when both passes land in the same millisecond.
  await runContentPurge({ adminBridge: bridge, fetchImpl: fakeFetch() });
  const second = rowWrites()[1];
  assert.equal(second.fields.firstAttemptAt, FIRST, 'the first attempt is carried again, not overwritten by a retry');
  assert.notEqual(second.fields.lastAttemptAt, undefined);
});

// The purge-queue row id is an identity, not a checksum: it is the address a retry writes to, so the
// same work has to land on the same document. sha1 was the default it was written with, and its
// collision resistance is gone; sha256 costs nothing here. The id is truncated to 24 hex digits for
// a readable path segment, which is what isPurgeQueueId accepts.
test('the purge queue id is derived with sha256, and is still the shape the queue accepts', () => {
  const key = `private_chats/c1/messages/m1`;
  const expected = crypto.createHash('sha256').update(key).digest('hex').slice(0, 24);
  const sha1Id = crypto.createHash('sha1').update(key).digest('hex').slice(0, 24);

  assert.equal(purgeQueueId('OPEN_REPORT', key), `OPEN_REPORT_${expected}`);
  assert.notEqual(purgeQueueId('OPEN_REPORT', key), `OPEN_REPORT_${sha1Id}`, 'not the sha1 digest');
  assert.equal(isPurgeQueueId(purgeQueueId('OPEN_REPORT', key)), true, 'the queue and the admin route accept it');

  // Deterministic, and still one row per key rather than one per call.
  assert.equal(purgeQueueId('OPEN_REPORT', key), purgeQueueId('OPEN_REPORT', key));
  assert.notEqual(purgeQueueId('OPEN_REPORT', key), purgeQueueId('OPEN_REPORT', `${key}2`));
  assert.notEqual(purgeQueueId('OPEN_REPORT', key), purgeQueueId('MESSAGE_MEDIA', key), 'the kind is in the id');
});
