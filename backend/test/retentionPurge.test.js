import test from 'node:test';
import assert from 'node:assert/strict';
import { runRetentionPurge, resolveRetentionConfig, RETENTION_DEFAULTS, hashId } from '../src/retentionPurge.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-06T00:00:00Z');

/**
 * A tiny SQL stand-in: it answers the queries the pass makes from a table map and records every
 * statement, so a test can assert both what was decided and what was issued.
 */
function fakeDb({
  users = [],
  ledger = [],
  iap = [],
  holds = [],
  payouts = [],
  reports = [],
  calls = [],
  callSessions = [],
  streams = [],
  samples = [],
  payoutRecords = [],
  failOn = null
} = {}) {
  const issued = [];
  const run = async (sql, params = []) => {
    issued.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
    if (failOn && sql.includes(failOn)) throw new Error('database unavailable');
    if (sql.includes('FROM users') && sql.includes('deleted_at IS NOT NULL')) {
      const cutoff = Number(params[0]);
      return { rows: users.filter((u) => u.deleted_at != null && u.deleted_at < cutoff).map((u) => ({ uid: u.uid })) };
    }
    if (sql.includes('FROM ledger_holds') && sql.includes("status = 'ACTIVE'")) {
      return { rows: holds.filter((h) => h.uid === params[0] && h.status === 'ACTIVE') };
    }
    // The payout record window: a decided row goes one year after the decision, an open one never.
    if (sql.includes('FROM payout_requests') && sql.includes('COALESCE(reviewed_at')) {
      const cutoff = Date.parse(params[0]);
      const decided = (row) => Date.parse(row.reviewed_at || row.cancelled_at || row.created_at);
      const eligible = payoutRecords.filter((row) => ['PAID', 'REJECTED', 'CANCELLED'].includes(row.status) && decided(row) <= cutoff);
      if (sql.includes('count(*)')) return { rows: [{ n: eligible.length }] };
      if (sql.startsWith('DELETE')) return { rowCount: Math.min(Number(params[1] || eligible.length), eligible.length), rows: [] };
      return { rows: eligible.slice(0, Number(params[1] || 20)).map((row) => ({ k: row.id })) };
    }
    if (sql.includes('FROM payout_requests')) {
      return { rows: payouts.filter((p) => p.uid === params[0] && ['PENDING_REVIEW', 'APPROVED'].includes(p.status)) };
    }
    if (sql.includes('FROM moderation_reports') && sql.includes('reporter_uid = $1')) {
      return {
        rows: reports.filter(
          (r) => (r.reporter_uid === params[0] || r.target_user_id === params[0]) && r.status === 'PENDING_REVIEW'
        )
      };
    }
    if (sql.includes('FROM ledger_entries') && sql.includes('created_at >')) {
      return { rows: ledger.filter((l) => l.uid === params[0] && Date.parse(l.created_at) > Date.parse(params[1])) };
    }
    if (sql.includes('FROM iap_transactions') && sql.includes('verified_at >')) {
      return { rows: iap.filter((l) => l.uid === params[0] && Date.parse(l.verified_at) > Date.parse(params[1])) };
    }
    if (sql.includes('count(*)') && (sql.includes('FROM ledger_entries') || sql.includes('FROM iap_transactions'))) {
      const table = sql.includes('iap_transactions') ? iap : ledger;
      const column = sql.includes('iap_transactions') ? 'verified_at' : 'created_at';
      const n = table.filter((l) => l.uid === params[0] && Date.parse(l[column]) <= Date.parse(params[1])).length;
      return { rows: [{ n }] };
    }
    if (sql.includes('FROM moderation_reports') && sql.includes('DISTINCT stream_id')) {
      return { rows: reports.filter((r) => r.status === 'PENDING_REVIEW') };
    }
    // The record windows: call_completions, call_sessions, broadcast_sessions, moderation_samples.
    if (sql.includes('FROM call_completions') || sql.includes('FROM call_sessions') ||
        sql.includes('FROM broadcast_sessions') || sql.includes('FROM moderation_samples')) {
      const table = sql.includes('FROM call_completions') ? 'calls'
        : sql.includes('FROM call_sessions') ? 'callSessions'
        : sql.includes('FROM broadcast_sessions') ? 'streams'
        : 'samples';
      const rows = { calls, callSessions, streams, samples }[table];
      const column = table === 'callSessions' ? 'updated_at' : table === 'streams' ? 'ended_at_ms' : 'created_at';
      const keyColumn = table === 'calls' || table === 'callSessions' ? 'call_id' : 'id';
      const cutoff = params[0];
      const due = (row) => {
        const value = table === 'streams' ? Number(row.ended_at_ms) : Date.parse(row[column]);
        return value <= (table === 'streams' ? Number(cutoff) : Date.parse(cutoff));
      };
      // The report guard: a sample whose stream or user has an open report is kept.
      const open = reports.filter((r) => r.status === 'PENDING_REVIEW');
      const guarded = (row) => {
        if (table !== 'samples') return true;
        return !open.some((r) => (r.stream_id && r.stream_id === row.stream_id) || (r.target_user_id && r.target_user_id === row.user_uid));
      };
      const eligible = rows.filter((row) => due(row) && guarded(row));
      if (sql.includes('count(*)')) return { rows: [{ n: eligible.length }] };
      if (sql.startsWith('DELETE')) {
        const limit = Number(params[1] || eligible.length);
        return { rowCount: Math.min(limit, eligible.length), rows: [] };
      }
      const limit = Number(params[1] || 20);
      return { rows: eligible.slice(0, limit).map((row) => ({ k: row[keyColumn] })) };
    }
    if (sql.startsWith('DELETE') || sql.startsWith('INSERT') || sql.startsWith('SET LOCAL')) {
      return { rows: [], rowCount: sql.startsWith('DELETE FROM ledger_entries') ? 2 : 1 };
    }
    return { rows: [] };
  };
  return {
    issued,
    query: run,
    withTransaction: async (fn) => fn({ query: run })
  };
}

/** Deletes the account half of the pass issues (the record windows delete from their own tables). */
function accountDeletes(db) {
  return db.issued.filter((s) =>
    /^DELETE FROM (users|ledger_entries|iap_transactions|wallet_accounts|ledger_holds)\b/.test(s.sql)
  );
}

function config(overrides = {}) {
  return { ...resolveRetentionConfig({}), dryRun: false, ...overrides };
}

test('a record just inside the money window keeps the account, one just outside is purged', async () => {
  const fiveYearsAgo = NOW - RETENTION_DEFAULTS.moneyRetentionYears * 365.25 * DAY;
  const db = fakeDb({
    users: [
      { uid: 'inside', deleted_at: NOW - 90 * DAY },
      { uid: 'outside', deleted_at: NOW - 90 * DAY }
    ],
    ledger: [
      // One day inside the window: the account still has a live money record.
      { uid: 'inside', created_at: new Date(fiveYearsAgo + DAY).toISOString() },
      { uid: 'outside', created_at: new Date(fiveYearsAgo - 400 * DAY).toISOString() }
    ]
  });
  const summary = await runRetentionPurge({ ...db, config: config(), now: NOW });
  assert.equal(summary.examined, 2);
  assert.equal(summary.kept, 1);
  assert.equal(summary.purged, 1);
  const deletes = db.issued.filter((s) => s.sql.startsWith('DELETE FROM users'));
  assert.equal(deletes.length, 1);
  assert.equal(deletes[0].params[0], 'outside');
});

test('a soft-deleted account inside its grace period is never touched', async () => {
  const db = fakeDb({ users: [{ uid: 'fresh', deleted_at: NOW - 5 * DAY }] });
  const summary = await runRetentionPurge({ ...db, config: config(), now: NOW });
  assert.equal(summary.examined, 0);
  assert.equal(summary.purged, 0);
  assert.equal(accountDeletes(db).length, 0);
});

test('an open hold, payout or report keeps the account, and nothing is deleted', async () => {
  for (const db of [
    fakeDb({ users: [{ uid: 'u1', deleted_at: NOW - 90 * DAY }], holds: [{ uid: 'u1', status: 'ACTIVE' }] }),
    fakeDb({ users: [{ uid: 'u1', deleted_at: NOW - 90 * DAY }], payouts: [{ uid: 'u1', status: 'PENDING_REVIEW' }] }),
    fakeDb({ users: [{ uid: 'u1', deleted_at: NOW - 90 * DAY }], reports: [{ reporter_uid: 'u1', status: 'PENDING_REVIEW' }] })
  ]) {
    const summary = await runRetentionPurge({ ...db, config: config(), now: NOW });
    assert.equal(summary.kept, 1);
    assert.equal(summary.purged, 0);
    assert.equal(accountDeletes(db).length, 0);
  }
});

test('dry run is the default and deletes nothing', async () => {
  const db = fakeDb({
    users: [{ uid: 'gone', deleted_at: NOW - 400 * DAY }],
    ledger: [{ uid: 'gone', created_at: new Date(NOW - 6 * 365.25 * DAY).toISOString() }]
  });
  const summary = await runRetentionPurge({ ...db, config: resolveRetentionConfig({}), now: NOW });
  assert.equal(summary.dryRun, true);
  assert.equal(summary.purged, 1);
  assert.equal(db.issued.filter((s) => s.sql.startsWith('DELETE')).length, 0);
  assert.equal(db.issued.filter((s) => s.sql.startsWith('SET LOCAL')).length, 0);
  // The record windows run in dry run too: counts only, no deletes anywhere.
  assert.equal(summary.records.callCompletions.ok, true);
  // The counts it would delete are recorded, and the id is hashed rather than named.
  // The payout rows a real pass would detach are part of what it says it would do: they are the row
  // that used to make the delete impossible (P5-04).
  assert.deepEqual(summary.wouldDelete, [
    { id: hashId('gone'), ledgerEntries: 1, iapTransactions: 0, payoutRowsDetached: 0 }
  ]);
  assert.ok(!JSON.stringify(summary).includes('gone"'));
});

test('a failed batch rolls back, keeps the account and leaves the rest for the next pass', async () => {
  const db = fakeDb({ users: [{ uid: 'a', deleted_at: NOW - 400 * DAY }, { uid: 'b', deleted_at: NOW - 400 * DAY }] });
  const failing = {
    ...db,
    withTransaction: async (fn) => fn({ query: async (sql, params) => {
      if (sql.startsWith('DELETE FROM wallet_accounts')) throw new Error('deadlock');
      return db.query(sql, params);
    } })
  };
  const summary = await runRetentionPurge({ query: db.query, withTransaction: failing.withTransaction, config: config(), now: NOW });
  assert.equal(summary.failed, 2);
  assert.equal(summary.purged, 0);
  assert.equal(summary.ok, false);
});

test('an unanswerable safety check keeps the account instead of deleting it', async () => {
  const db = fakeDb({ users: [{ uid: 'u1', deleted_at: NOW - 400 * DAY }], failOn: 'FROM ledger_holds' });
  const summary = await runRetentionPurge({ ...db, config: config(), now: NOW });
  assert.equal(summary.kept, 1);
  assert.equal(summary.purged, 0);
  assert.equal(accountDeletes(db).length, 0);
});

test('the real pass sets the purge flag, deletes oldest-first inside a transaction and logs the pass', async () => {
  const db = fakeDb({
    users: [{ uid: 'gone', deleted_at: NOW - 400 * DAY }],
    ledger: [{ uid: 'gone', created_at: new Date(NOW - 6 * 365.25 * DAY).toISOString() }]
  });
  const summary = await runRetentionPurge({ ...db, config: config(), now: NOW });
  assert.equal(summary.purged, 1);
  const statements = db.issued.map((s) => s.sql);
  assert.ok(statements.includes(`SET LOCAL huh.retention_purge = 'on'`));
  const ledgerDelete = db.issued.find((s) => s.sql.startsWith('DELETE FROM ledger_entries'));
  assert.ok(ledgerDelete, 'ledger rows are deleted');
  assert.equal(ledgerDelete.params[0], 'gone');
  assert.ok(db.issued.some((s) => s.sql.includes('INSERT INTO retention_purge_deletions')));
  const log = db.issued.find((s) => s.sql.includes('INSERT INTO audit_logs'));
  assert.ok(log, 'one log row per pass');
  assert.equal(log.params[0], 'RETENTION_PURGE_RUN');
  const details = JSON.parse(log.params[1]);
  assert.equal(details.purged, 1);
  assert.equal(details.dryRun, false);
});

test('the config has one money default and reads its overrides from the environment', () => {
  assert.equal(RETENTION_DEFAULTS.moneyRetentionYears, 5);
  assert.equal(RETENTION_DEFAULTS.dryRun, true);
  assert.equal(RETENTION_DEFAULTS.enabled, false);
  const resolved = resolveRetentionConfig({ RETENTION_MONEY_YEARS: '7', RETENTION_PURGE_DRY_RUN: 'false', RETENTION_PURGE_ENABLED: 'true' });
  assert.equal(resolved.moneyRetentionYears, 7);
  assert.equal(resolved.dryRun, false);
  assert.equal(resolved.enabled, true);
});

// --- the record windows: calls, streams, moderation evidence -------------------------------

const monthsBefore = (ms, months) => {
  const d = new Date(ms);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d;
};

test('call records: just inside the 12-month window is kept, just outside is removed', async () => {
  const cutoff = monthsBefore(NOW, RETENTION_DEFAULTS.callRecordMonths);
  const db = fakeDb({
    calls: [
      { call_id: 'inside', created_at: new Date(cutoff.getTime() + DAY).toISOString() },
      { call_id: 'outside', created_at: new Date(cutoff.getTime() - DAY).toISOString() }
    ],
    callSessions: [{ call_id: 'outside', updated_at: new Date(cutoff.getTime() - DAY).toISOString() }]
  });
  const summary = await runRetentionPurge({ ...db, config: config(), now: NOW });
  const deletes = db.issued.filter((s) => s.sql.startsWith('DELETE FROM call_completions'));
  assert.equal(deletes.length, 1);
  assert.equal(summary.records.callCompletions.deleted, 1);
  assert.equal(summary.records.callSessions.deleted, 1);
  // Oldest first, bounded to one batch.
  assert.ok(deletes[0].sql.includes('ORDER BY created_at ASC'));
  assert.ok(deletes[0].sql.includes('LIMIT'));
  const rows = db.issued.filter((s) => s.sql.includes('INSERT INTO retention_purge_deletions'));
  assert.ok(rows.some((s) => s.params.includes('call_completions')));
  assert.ok(rows.some((s) => s.params.includes('callSessions')));
});

test('a dry run removes no call, stream or moderation row and reports what it would remove', async () => {
  const db = fakeDb({
    calls: [{ call_id: 'old', created_at: new Date(NOW - 800 * DAY).toISOString() }],
    streams: [{ id: 's1', ended_at_ms: NOW - 800 * DAY }],
    samples: [{ id: 'm1', stream_id: 's1', user_uid: 'u1', created_at: new Date(NOW - 400 * DAY).toISOString() }]
  });
  const summary = await runRetentionPurge({ ...db, config: resolveRetentionConfig({}), now: NOW });
  assert.equal(summary.dryRun, true);
  assert.equal(db.issued.filter((s) => s.sql.startsWith('DELETE')).length, 0);
  assert.equal(summary.records.callCompletions.wouldDelete, 1);
  assert.equal(summary.records.broadcastSessions.wouldDelete, 1);
  assert.equal(summary.records.moderationEvidence.wouldDelete, 1);
  // Ids in the log are hashed, never named.
  assert.deepEqual(summary.records.callCompletions.wouldDeleteIds, [hashId('old')]);
  assert.ok(!JSON.stringify(summary).includes('"old"'));
});

test('stream records: the raw row goes after 12 months, the rank aggregates never do', async () => {
  const cutoff = monthsBefore(NOW, RETENTION_DEFAULTS.streamRecordMonths);
  const db = fakeDb({
    streams: [
      { id: 'recent', ended_at_ms: cutoff.getTime() + DAY },
      { id: 'old', ended_at_ms: cutoff.getTime() - DAY }
    ]
  });
  const summary = await runRetentionPurge({ ...db, config: config(), now: NOW });
  assert.equal(summary.records.broadcastSessions.deleted, 1);
  const statements = db.issued.map((s) => s.sql).join('\n');
  assert.ok(!/DELETE[^;]*broadcaster_stats/.test(statements), 'broadcaster_stats is never deleted');
  assert.ok(!/DELETE[^;]*ledger_entries/.test(statements), 'spend totals are untouched by the stream window');
});

test('moderation evidence: 180 days, but a sample an open report references is kept', async () => {
  const db = fakeDb({
    reports: [
      { id: 'r1', stream_id: 'open-stream', target_user_id: 'open-user', status: 'PENDING_REVIEW' },
      { id: 'r2', stream_id: 'closed-stream', target_user_id: 'closed-user', status: 'RESOLVED' }
    ],
    samples: [
      { id: 'keep-stream', stream_id: 'open-stream', user_uid: 'someone', created_at: new Date(NOW - 400 * DAY).toISOString() },
      { id: 'keep-user', stream_id: 'other', user_uid: 'open-user', created_at: new Date(NOW - 400 * DAY).toISOString() },
      { id: 'drop', stream_id: 'closed-stream', user_uid: 'closed-user', created_at: new Date(NOW - 400 * DAY).toISOString() },
      { id: 'fresh', stream_id: 'closed-stream', user_uid: 'closed-user', created_at: new Date(NOW - 30 * DAY).toISOString() }
    ]
  });
  const summary = await runRetentionPurge({ ...db, config: config(), now: NOW });
  assert.equal(summary.records.moderationEvidence.deleted, 1);
  const del = db.issued.find((s) => s.sql.startsWith('DELETE FROM moderation_samples'));
  assert.ok(del.sql.includes('NOT EXISTS'));
  assert.ok(del.sql.includes("status = 'PENDING_REVIEW'"));
});

test('an unreadable open-report set keeps every moderation sample', async () => {
  const db = fakeDb({
    samples: [{ id: 'm1', stream_id: 's1', user_uid: 'u1', created_at: new Date(NOW - 400 * DAY).toISOString() }],
    failOn: 'DISTINCT stream_id'
  });
  const summary = await runRetentionPurge({ ...db, config: config(), now: NOW });
  assert.equal(db.issued.filter((s) => s.sql.startsWith('DELETE FROM moderation_samples')).length, 0);
  assert.equal(summary.records.moderationEvidence.skipped, 'open-reports-unreadable');
  assert.equal(summary.records.moderationEvidence.deleted, 0);
});

test('a failed record batch leaves its rows for the next pass and fails the pass', async () => {
  const db = fakeDb({ calls: [{ call_id: 'c1', created_at: new Date(NOW - 800 * DAY).toISOString() }] });
  const failing = {
    ...db,
    withTransaction: async (fn) => fn({ query: async (sql, params) => {
      if (sql.startsWith('DELETE FROM call_completions')) throw new Error('lock timeout');
      return db.query(sql, params);
    } })
  };
  const summary = await runRetentionPurge({ query: db.query, withTransaction: failing.withTransaction, config: config(), now: NOW });
  assert.equal(summary.records.callCompletions.ok, false);
  assert.equal(summary.records.callCompletions.deleted, 0);
  assert.ok(summary.failed >= 1);
  assert.equal(summary.ok, false);
  // The rest of the pass still ran: one table failing does not stop the others.
  assert.equal(summary.records.broadcastSessions.ok, true);
});

test('every record deletion writes one per-table row naming its window', async () => {
  const db = fakeDb({
    calls: [{ call_id: 'c1', created_at: new Date(NOW - 800 * DAY).toISOString() }],
    streams: [{ id: 's1', ended_at_ms: NOW - 800 * DAY }],
    samples: [{ id: 'm1', stream_id: 's1', user_uid: 'u1', created_at: new Date(NOW - 400 * DAY).toISOString() }]
  });
  await runRetentionPurge({ ...db, config: config(), now: NOW });
  const inserts = db.issued.filter((s) => s.sql.includes('INSERT INTO retention_purge_deletions'));
  const windows = inserts.map((s) => s.params[s.params.length - 1]);
  for (const name of ['callCompletions', 'broadcastSessions', 'moderationEvidence']) {
    assert.ok(windows.includes(name), `${name} wrote a deletion row`);
  }
});

test('the three record windows have one default each and read their overrides', () => {
  assert.equal(RETENTION_DEFAULTS.callRecordMonths, 12);
  assert.equal(RETENTION_DEFAULTS.streamRecordMonths, 12);
  assert.equal(RETENTION_DEFAULTS.moderationEvidenceDays, 180);
  const resolved = resolveRetentionConfig({
    RETENTION_CALL_RECORD_MONTHS: '18',
    RETENTION_STREAM_RECORD_MONTHS: '6',
    RETENTION_MODERATION_EVIDENCE_DAYS: '90'
  });
  assert.equal(resolved.callRecordMonths, 18);
  assert.equal(resolved.streamRecordMonths, 6);
  assert.equal(resolved.moderationEvidenceDays, 90);
});

test('a payout record goes one year after it was decided, and an undecided one never does', async () => {
  const cutoff = monthsBefore(NOW, RETENTION_DEFAULTS.payoutRecordMonths);
  const decidedLongAgo = new Date(cutoff.getTime() - 40 * DAY).toISOString();
  const decidedRecently = new Date(cutoff.getTime() + 40 * DAY).toISOString();
  const db = fakeDb({
    payoutRecords: [
      // Decided, and past the window: this is the record the published one-year period removes.
      { id: 'paid_old', status: 'PAID', created_at: decidedLongAgo, reviewed_at: decidedLongAgo },
      // Filed long ago but still waiting: an open obligation, kept whatever the clock says.
      { id: 'pending_old', status: 'PENDING_REVIEW', created_at: decidedLongAgo, reviewed_at: null },
      { id: 'approved_old', status: 'APPROVED', created_at: decidedLongAgo, reviewed_at: decidedLongAgo },
      // Decided inside the window.
      { id: 'paid_new', status: 'PAID', created_at: decidedRecently, reviewed_at: decidedRecently }
    ]
  });
  const summary = await runRetentionPurge({ ...db, config: config(), now: NOW });
  assert.equal(summary.records.payoutRequests.deleted, 1, 'only the decided row past the window goes');
  assert.equal(summary.records.payoutRequests.ok, true);
  const del = db.issued.find((s) => s.sql.startsWith('DELETE FROM payout_requests'));
  assert.ok(del, 'the window issues one delete');
  assert.ok(del.sql.includes("status IN ('PAID', 'REJECTED', 'CANCELLED')"), 'and it can only reach a final state');
  assert.ok(del.sql.includes('ORDER BY COALESCE(reviewed_at, cancelled_at, created_at) ASC'), 'oldest first, bounded by the batch');
  const audit = db.issued.filter((s) => s.sql.includes('INSERT INTO retention_purge_deletions'));
  assert.ok(audit.some((s) => s.params.includes('payout_requests') && s.params.includes('payoutRequests')), 'the deletion is written down under its window');
});

test('a dry run names no payout record and deletes none', async () => {
  const db = fakeDb({
    payoutRecords: [{ id: 'paid_old', status: 'PAID', created_at: new Date(NOW - 800 * DAY).toISOString(), reviewed_at: new Date(NOW - 800 * DAY).toISOString() }]
  });
  const summary = await runRetentionPurge({ ...db, config: resolveRetentionConfig({}), now: NOW });
  assert.equal(summary.records.payoutRequests.wouldDelete, 1);
  assert.deepEqual(summary.records.payoutRequests.wouldDeleteIds, [hashId('paid_old')]);
  assert.equal(db.issued.filter((s) => s.sql.startsWith('DELETE')).length, 0);
});
