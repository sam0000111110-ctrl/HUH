// A parked purge row is content that should be gone and is not, and nothing reads it: the sweep only
// queries PENDING. These tests hold the signal that says so: a field on /health and a log line, both
// present only while a row is parked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { readParkedRowsState } from '../src/contentPurge.js';

const NOW = Date.parse('2026-12-10T12:00:00.000Z');

function start(rows) {
  const docs = new Map(Object.entries(rows));
  const adminBridge = {
    queryCollectionGroupPaths: async ({ collectionId, fieldPath, equalsValue }) => {
      assert.equal(collectionId, 'content_purge_queue');
      assert.equal(fieldPath, 'status');
      // The sweep asks for PENDING rows to work on; none here, so a pass is only the count. The
      // parked-row read asks for NEEDS_HUMAN and gets the real answer.
      if (equalsValue === 'PENDING') return { paths: [] };
      return { paths: [...docs.entries()].filter(([, f]) => f.status === equalsValue).map(([p]) => p) };
    },
    getDocument: async ({ path }) => (docs.has(path) ? { exists: true, fields: { ...docs.get(path) } } : { exists: false, fields: {} }),
    listDocuments: async () => ({ documents: [], nextPageToken: null }),
    setDocument: async () => ({ ok: true })
  };
  const created = createCallServer({
    env: { LIVEKIT_URL: 'wss://test.livekit.local', LIVEKIT_API_KEY: 'lk', LIVEKIT_API_SECRET: 'lk-test' },
    ledger: new MemoryLedgerStore({}),
    firebaseAdminBridge: adminBridge
  });
  return new Promise((resolve) => created.server.listen(0, '127.0.0.1', () => resolve({
    base: `http://127.0.0.1:${created.server.address().port}`,
    refresh: ({ nowMs } = {}) => created.runContentPurgeNow({ nowMs }),
    runPurge: created.runContentPurgeNow,
    docs,
    close: () => new Promise((r) => created.server.close(r))
  })));
}

async function health(base) {
  const res = await fetch(`${base}/health`);
  return { status: res.status, body: await res.json() };
}

function captureErrors() {
  const original = console.error;
  const lines = [];
  console.error = (...args) => { lines.push(args.join(' ')); };
  return { lines, restore: () => { console.error = original; } };
}

const PARKED = {
  'content_purge_queue/OPEN_REPORT_old': { status: 'NEEDS_HUMAN', firstAttemptAt: '2026-12-08T12:00:00.000Z', attempts: 8 },
  'content_purge_queue/MESSAGE_MEDIA_new': { status: 'NEEDS_HUMAN', updatedAt: '2026-12-10T06:00:00.000Z', attempts: 8 },
  'content_purge_queue/MESSAGE_MEDIA_pending': { status: 'PENDING', attempts: 1 }
};

test('parked rows put their count and the oldest age on /health, and the health status stays ok', async () => {
  const srv = await start(PARKED);
  const cap = captureErrors();
  try {
    await srv.refresh({ nowMs: NOW });
    const { status, body } = await health(srv.base);
    assert.equal(status, 200, 'a parked row must not fail a load balancer check');
    assert.equal(body.status, 'ok');
    assert.equal(body.contentPurgeNeedsHuman.count, 2, 'the PENDING row is not counted');
    assert.equal(body.contentPurgeNeedsHuman.oldestAgeMs, 2 * 24 * 3600 * 1000, 'oldest is the firstAttemptAt two days back');
    assert.equal(body.contentPurgeNeedsHuman.ageReadRows, 2);
    assert.equal(body.contentPurgeNeedsHuman.checkedAt, '2026-12-10T12:00:00.000Z');
  } finally {
    cap.restore();
    await srv.close();
  }
});

test('parked rows produce one loud log line carrying the count, the age, and where to look', async () => {
  const srv = await start(PARKED);
  const cap = captureErrors();
  try {
    await srv.refresh({ nowMs: NOW });
    assert.equal(cap.lines.length, 1);
    assert.match(cap.lines[0], /ALERT content purge: 2 row\(s\) parked for a human, oldest 48h/);
    assert.match(cap.lines[0], /GET \/api\/admin\/content-purge\/needs-human/);
    assert.match(cap.lines[0], /requeue/);
  } finally {
    cap.restore();
    await srv.close();
  }
});

test('the log line repeats hourly or when the count changes, not on every pass', async () => {
  const srv = await start(PARKED);
  const cap = captureErrors();
  try {
    await srv.refresh({ nowMs: NOW });
    await srv.refresh({ nowMs: NOW + 10 * 60 * 1000 });
    assert.equal(cap.lines.length, 1, 'ten minutes later with the same count: quiet');
    srv.docs.set('content_purge_queue/OPEN_REPORT_third', { status: 'NEEDS_HUMAN', updatedAt: '2026-12-10T11:00:00.000Z' });
    await srv.refresh({ nowMs: NOW + 20 * 60 * 1000 });
    assert.equal(cap.lines.length, 2, 'a changed count speaks at once');
    await srv.refresh({ nowMs: NOW + 20 * 60 * 1000 + 61 * 60 * 1000 });
    assert.equal(cap.lines.length, 3, 'and an unchanged one speaks again after an hour');
  } finally {
    cap.restore();
    await srv.close();
  }
});

test('zero parked rows: /health is byte-for-byte what it was before the signal existed, and nothing is logged', async () => {
  const quiet = await start({ 'content_purge_queue/MESSAGE_MEDIA_pending': { status: 'PENDING', attempts: 1 } });
  const never = await start({});
  const cap = captureErrors();
  try {
    await quiet.refresh({ nowMs: NOW });
    const withRefresh = await health(quiet.base);
    const withoutRefresh = await health(never.base); // refresh never ran on this one
    assert.equal(withRefresh.status, 200);
    assert.equal('contentPurgeNeedsHuman' in withRefresh.body, false);
    assert.deepEqual(withRefresh.body, withoutRefresh.body, 'the same keys and values as a server that never looked');
    assert.deepEqual(cap.lines, []);
  } finally {
    cap.restore();
    await quiet.close();
    await never.close();
  }
});

test('once the rows are requeued the field leaves /health, and a later park is announced again', async () => {
  const srv = await start(PARKED);
  const cap = captureErrors();
  try {
    await srv.refresh({ nowMs: NOW });
    for (const [path, fields] of srv.docs) if (fields.status === 'NEEDS_HUMAN') srv.docs.set(path, { ...fields, status: 'PENDING' });
    await srv.refresh({ nowMs: NOW + 60_000 });
    assert.equal('contentPurgeNeedsHuman' in (await health(srv.base)).body, false);
    // Two rows again: the same count as before, and well inside the hour, so only the clear in
    // between can be why it speaks.
    srv.docs.set('content_purge_queue/OPEN_REPORT_again', { status: 'NEEDS_HUMAN', updatedAt: '2026-12-10T11:00:00.000Z' });
    srv.docs.set('content_purge_queue/OPEN_REPORT_again2', { status: 'NEEDS_HUMAN', updatedAt: '2026-12-10T11:00:00.000Z' });
    await srv.refresh({ nowMs: NOW + 120_000 });
    assert.equal(cap.lines.length, 2, 'the same count as before, but it cleared in between, so it speaks');
  } finally {
    cap.restore();
    await srv.close();
  }
});

test('an unreadable queue is unknown, not zero: the last known state stays', async () => {
  const srv = await start(PARKED);
  const cap = captureErrors();
  try {
    await srv.refresh({ nowMs: NOW });
    const original = srv.docs.entries;
    // Make the query throw by swapping the bridge's source of rows out from under it.
    srv.docs.entries = () => { throw new Error('firestore down'); };
    await srv.refresh({ nowMs: NOW + 60_000 });
    srv.docs.entries = original;
    assert.equal((await health(srv.base)).body.contentPurgeNeedsHuman.count, 2, 'an outage does not read as all clear');
  } finally {
    cap.restore();
    await srv.close();
  }
});

test('with more parked rows than the age sample, the count is all of them and the age says how many it read', async () => {
  const rows = {};
  for (let i = 0; i < 60; i += 1) rows[`content_purge_queue/MESSAGE_MEDIA_${i}`] = { status: 'NEEDS_HUMAN', updatedAt: '2026-12-10T06:00:00.000Z' };
  const bridge = {
    queryCollectionGroupPaths: async () => ({ paths: Object.keys(rows) }),
    getDocument: async ({ path }) => ({ exists: true, fields: { ...rows[path] } })
  };
  const state = await readParkedRowsState({ adminBridge: bridge, nowMs: NOW });
  assert.equal(state.count, 60);
  assert.equal(state.ageReadRows, 50, 'the age is the oldest of the rows read, and this says how many');
  assert.equal(state.oldestAgeMs, 6 * 3600 * 1000);
});
