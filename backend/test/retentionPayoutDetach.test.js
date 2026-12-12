// P5-04: an account with any payout_requests row could not be deleted at all.
//
// payout_requests.uid was ON DELETE RESTRICT and the deletion path never touched those rows, so
// DELETE FROM users failed on the foreign key, the transaction rolled back, `failed` climbed, and the
// same account was retried on every pass for ever with no alert - while the bank details it holds sat
// there with no retention window.
//
// The decision taken here, and what these tests pin:
//   * the payout row is a financial record and is KEPT, not cascaded away;
//   * it is detached from the account instead (uid NULL, a keyed fingerprint, anonymised_at), which
//     is what lets the delete proceed;
//   * a deletion that keeps failing counts its attempts, records the error and is parked for a person
//     once it can never succeed, instead of retrying every night in silence.
//
// The fake below enforces the foreign key the way PostgreSQL does: a DELETE FROM users whose account
// still has a payout row attached is refused. That is the "before" state, reproduced, not described.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  runRetentionPurge,
  resolveRetentionConfig,
  payoutUidFingerprint,
  hashId
} from '../src/retentionPurge.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-12T00:00:00Z');

/**
 * A tiny database: users, their payout rows and their ledger rows, with the payout foreign key
 * enforced the way the real schema did it (RESTRICT) until the row is detached.
 */
function fakeDb({ users = [], payouts = [], ledger = [], parked = [], failDelete = false } = {}) {
  const issued = [];
  const state = {
    users: users.map((u) => ({ retention_attempts: 0, retention_permanent_failure_at: null, ...u })),
    payouts: payouts.map((p) => ({ uid: p.uid, id: p.id, status: p.status || 'PAID', uid_fingerprint: null, anonymised_at: null })),
    ledger: ledger.map((l) => ({ ...l }))
  };
  const run = async (sql, params = []) => {
    const flat = sql.replace(/\s+/g, ' ').trim();
    issued.push({ sql: flat, params });
    if (flat.includes('FROM users') && flat.includes('deleted_at IS NOT NULL') && flat.startsWith('SELECT')) {
      const cutoff = Number(params[0]);
      const limit = Number(params[1] || 100);
      return {
        rows: state.users
          .filter((u) => u.deleted_at != null && u.deleted_at < cutoff && !u.retention_permanent_failure_at)
          .slice(0, limit)
          .map((u) => ({ uid: u.uid }))
      };
    }
    if (flat.startsWith('UPDATE users')) {
      const [uid, message, limit] = params;
      const user = state.users.find((u) => u.uid === uid);
      if (!user) return { rows: [] };
      user.retention_attempts += 1;
      user.retention_last_error = message;
      if (!user.retention_permanent_failure_at && user.retention_attempts >= Number(limit)) {
        user.retention_permanent_failure_at = NOW;
      }
      return { rows: [{ retention_attempts: user.retention_attempts, parked: Boolean(user.retention_permanent_failure_at) }] };
    }
    if (flat.includes('FROM ledger_holds')) return { rows: [] };
    if (flat.includes('FROM moderation_reports')) return { rows: [] };
    if (flat.includes('FROM payout_requests') && flat.includes('count(*)')) {
      return { rows: [{ n: state.payouts.filter((p) => p.uid === params[0]).length }] };
    }
    if (flat.includes('FROM payout_requests')) {
      return { rows: state.payouts.filter((p) => p.uid === params[0] && ['PENDING_REVIEW', 'APPROVED'].includes(p.status)) };
    }
    if (flat.includes('FROM ledger_entries') && flat.includes('created_at >')) return { rows: [] };
    if (flat.includes('FROM iap_transactions') && flat.includes('verified_at >')) return { rows: [] };
    if (flat.includes('count(*)') && (flat.includes('FROM ledger_entries') || flat.includes('FROM iap_transactions'))) {
      return { rows: [{ n: 0 }] };
    }
    if (flat.startsWith('UPDATE payout_requests')) {
      const [uid, fingerprint] = params;
      const mine = state.payouts.filter((p) => p.uid === uid);
      for (const row of mine) {
        row.uid = null;
        row.uid_fingerprint = row.uid_fingerprint || fingerprint;
        row.anonymised_at = NOW;
      }
      return { rowCount: mine.length, rows: [] };
    }
    if (flat.startsWith('DELETE FROM users')) {
      const uid = params[0];
      // The foreign key, as it was: a payout row still attached refuses the delete.
      if (state.payouts.some((p) => p.uid === uid)) {
        const err = new Error('update or delete on table "users" violates foreign key constraint "payout_requests_uid_fkey"');
        err.code = '23503';
        throw err;
      }
      if (failDelete) {
        const err = new Error('permission denied for table users');
        err.code = '42501';
        throw err;
      }
      state.users = state.users.filter((u) => u.uid !== uid);
      return { rowCount: 1, rows: [] };
    }
    if (flat.startsWith('DELETE') || flat.startsWith('INSERT') || flat.startsWith('SET LOCAL')) {
      return { rows: [], rowCount: 1 };
    }
    return { rows: [] };
  };
  return {
    issued,
    state,
    query: run,
    withTransaction: async (fn) => fn({ query: run })
  };
}

function config(overrides = {}) {
  return { ...resolveRetentionConfig({}), dryRun: false, ...overrides };
}

test('before: the payout foreign key refuses the delete, which is the defect', async () => {
  const db = fakeDb({
    users: [{ uid: 'host_1', deleted_at: NOW - 90 * DAY }],
    payouts: [{ uid: 'host_1', id: 'pay_1' }]
  });
  // The statement the old path ran, on its own, exactly as it was.
  await assert.rejects(
    () => db.query(`DELETE FROM users WHERE uid = $1 AND deleted_at IS NOT NULL`, ['host_1']),
    /foreign key constraint "payout_requests_uid_fkey"/
  );
  assert.equal(db.state.payouts[0].uid, 'host_1', 'the row is still attached, so the account stays');
  assert.equal(db.state.users.length, 1);
});

test('after: the account is deleted, and the payout row is kept and detached', async () => {
  const db = fakeDb({
    users: [{ uid: 'host_1', deleted_at: NOW - 90 * DAY }],
    payouts: [{ uid: 'host_1', id: 'pay_1' }, { uid: 'host_1', id: 'pay_2' }]
  });
  const summary = await runRetentionPurge({ ...db, config: config(), now: NOW });

  assert.equal(summary.purged, 1, 'the account was deleted');
  assert.equal(summary.failed, 0);
  assert.equal(db.state.users.length, 0, 'the users row is gone');
  assert.equal(db.state.payouts.length, 2, 'the financial records are kept, not cascaded away');
  for (const row of db.state.payouts) {
    assert.equal(row.uid, null, 'the row is detached from the person');
    assert.equal(row.uid_fingerprint, payoutUidFingerprint('host_1'), 'and keeps a keyed fingerprint');
    assert.equal(row.anonymised_at, NOW, 'and records when that happened');
  }
  assert.equal(summary.anonymisedPayouts, 2);
  // The detachment is audited like every other deletion, without naming the account.
  const audit = db.issued.find((s) => s.sql.startsWith('INSERT INTO retention_purge_deletions')
    && s.sql.includes('detachedFromDeletedAccount'));
  assert.ok(audit, 'the detachment leaves a row in the purge log');
  assert.equal(audit.params[0], 2);
});

test('a deletion that keeps failing is parked and stops being retried, instead of looping for ever', async () => {
  const db = fakeDb({
    users: [{ uid: 'stuck', deleted_at: NOW - 90 * DAY }],
    failDelete: true
  });
  const cfg = config({ maxDeletionAttempts: 3 });
  const passes = [];
  for (let i = 0; i < 4; i += 1) {
    passes.push(await runRetentionPurge({ ...db, config: cfg, now: NOW }));
  }
  assert.deepEqual(passes.map((p) => p.failed), [1, 1, 1, 0], 'the fourth pass does not retry it at all');
  assert.equal(passes[2].parked, 1, 'the third failure parks it');
  assert.equal(db.state.users[0].retention_permanent_failure_at, NOW);
  assert.match(String(db.state.users[0].retention_last_error), /permission denied/);
  assert.equal(passes[2].parkedAccounts[0].id, hashId('stuck'), 'the report names it by hash, not by uid');
  // The candidate query now excludes it, which is why the fourth pass examined nothing.
  assert.equal(passes[3].examined, 0);
  const candidate = db.issued.filter((s) => s.sql.includes('retention_permanent_failure_at IS NULL'));
  assert.ok(candidate.length > 0, 'the selection itself skips parked accounts');
});

test('a dry run says which payout rows a real pass would detach', async () => {
  const db = fakeDb({
    users: [{ uid: 'host_2', deleted_at: NOW - 90 * DAY }],
    payouts: [{ uid: 'host_2', id: 'pay_9' }]
  });
  const summary = await runRetentionPurge({ ...db, config: config({ dryRun: true }), now: NOW });
  assert.equal(summary.dryRun, true);
  assert.deepEqual(summary.wouldDelete, [
    { id: hashId('host_2'), ledgerEntries: 0, iapTransactions: 0, payoutRowsDetached: 1 }
  ]);
  assert.equal(db.issued.filter((s) => s.sql.startsWith('UPDATE payout_requests')).length, 0, 'a dry run detaches nothing');
});

test('the fingerprint is keyed, stable and does not leak the uid', () => {
  const print = payoutUidFingerprint('uid_abc123');
  assert.equal(print, payoutUidFingerprint('uid_abc123'), 'stable, so one account groups together');
  assert.notEqual(print, payoutUidFingerprint('uid_abc124'), 'two accounts never collide');
  assert.match(print, /^[0-9a-f]{64}$/, 'full length, not the 12-character log id');
  assert.ok(!print.includes('uid_abc123'), 'the uid is not recoverable from the stored value');
});
