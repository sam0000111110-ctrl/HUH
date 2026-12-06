import test from 'node:test';
import assert from 'node:assert/strict';
import { runRetentionPurge, resolveRetentionConfig, RETENTION_DEFAULTS, hashId } from '../src/retentionPurge.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-06T00:00:00Z');

/**
 * A tiny SQL stand-in: it answers the queries the pass makes from a table map and records every
 * statement, so a test can assert both what was decided and what was issued.
 */
function fakeDb({ users = [], ledger = [], iap = [], holds = [], payouts = [], reports = [], failOn = null } = {}) {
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
    if (sql.includes('FROM payout_requests')) {
      return { rows: payouts.filter((p) => p.uid === params[0] && ['PENDING_REVIEW', 'APPROVED'].includes(p.status)) };
    }
    if (sql.includes('FROM moderation_reports')) {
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
    if (sql.includes('count(*)')) {
      const table = sql.includes('iap_transactions') ? iap : ledger;
      const column = sql.includes('iap_transactions') ? 'verified_at' : 'created_at';
      const n = table.filter((l) => l.uid === params[0] && Date.parse(l[column]) <= Date.parse(params[1])).length;
      return { rows: [{ n }] };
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
  assert.equal(db.issued.filter((s) => s.sql.startsWith('DELETE')).length, 0);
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
    assert.equal(db.issued.filter((s) => s.sql.startsWith('DELETE')).length, 0);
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
  // The counts it would delete are recorded, and the id is hashed rather than named.
  assert.deepEqual(summary.wouldDelete, [{ id: hashId('gone'), ledgerEntries: 1, iapTransactions: 0 }]);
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
  assert.equal(db.issued.filter((s) => s.sql.startsWith('DELETE')).length, 0);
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
