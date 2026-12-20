process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';
process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, PostgresLedgerStore, isChildSafetyReport } from '../src/ledgerStore.js';

const mk = () => new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000, env: { PAYOUT_SETTLEMENT_HOLD_HOURS: '0' } });

test('only an explicit CHILD_SAFETY type or reason is urgent', () => {
  assert.equal(isChildSafetyReport({ reportType: 'child_safety', reason: 'x' }), true);
  assert.equal(isChildSafetyReport({ reportType: 'USER_PROFILE', reason: ' child_safety ' }), true);
  assert.equal(isChildSafetyReport({ reportType: 'USER_PROFILE', reason: 'spam' }), false);
});

test('memory: urgent report is listed as a case, normal one is not', async () => {
  const l = mk();
  const normal = await l.createModerationReport({ reportType: 'USER_PROFILE', reporterUid: 'a', reason: 'spam' });
  const urgent = await l.createModerationReport({ reportType: 'USER_PROFILE', reporterUid: 'a', reason: 'CHILD_SAFETY', chatId: 'c1', messageId: 'm1' });
  assert.equal(normal.priority, 'NORMAL');
  assert.equal(urgent.priority, 'URGENT');
  const cases = await l.listSafetyCases({});
  assert.deepEqual(cases.map((c) => c.id), [urgent.id]);
});

test('memory: steps are recorded, filing needs a reference, unknown steps and normal reports are refused', async () => {
  const l = mk();
  const u = await l.createModerationReport({ reportType: 'CHILD_SAFETY', reporterUid: 'a', reason: 'CHILD_SAFETY' });
  // A different target, because one open report per reporter and target is now a duplicate: the same
  // reporter filing about the same thing twice returns the first report instead of a second one.
  const n = await l.createModerationReport({ reportType: 'USER_PROFILE', reporterUid: 'a', reason: 'spam', targetUserId: 'other_user' });
  const hidden = await l.recordSafetyCaseStep({ reviewerUid: 'adm', reportId: u.id, step: 'CONTENT_HIDDEN' });
  assert.ok(hidden.contentHiddenAtMs);
  assert.ok((await l.recordSafetyCaseStep({ reviewerUid: 'adm', reportId: u.id, step: 'EVIDENCE_NOTED' })).evidenceNotedAtMs);
  await assert.rejects(l.recordSafetyCaseStep({ reviewerUid: 'adm', reportId: u.id, step: 'EXTERNAL_REPORT_FILED' }), { code: 'REFERENCE_REQUIRED' });
  const filed = await l.recordSafetyCaseStep({ reviewerUid: 'adm', reportId: u.id, step: 'EXTERNAL_REPORT_FILED', reference: 'ref\n123' });
  assert.equal(filed.externalReportRef, 'ref 123');
  assert.ok(filed.externalReportedAtMs);
  await assert.rejects(l.recordSafetyCaseStep({ reviewerUid: 'adm', reportId: u.id, step: 'DELETE_ALL' }), { code: 'INVALID_STEP' });
  await assert.rejects(l.recordSafetyCaseStep({ reviewerUid: 'adm', reportId: n.id, step: 'CONTENT_HIDDEN' }), { code: 'SAFETY_CASE_NOT_FOUND' });
  assert.ok(l.auditLogs.some((a) => a.action === 'SAFETY_CASE_STEP' && a.details.step === 'CONTENT_HIDDEN'));
});

test('postgres: insert carries priority, steps update only urgent rows and write an audit row', async () => {
  const seen = [];
  const row = { id: 'rep_1', report_type: 'CHILD_SAFETY', reporter_uid: 'a', reason: 'CHILD_SAFETY', details: '', status: 'PENDING_REVIEW', priority: 'URGENT', created_at: new Date(), content_hidden_at: new Date() };
  const pool = {
    query: async (sql, params) => {
      seen.push({ sql, params });
      // The duplicate-and-cap read answers "nothing filed yet"; every other statement answers with
      // the row. A blanket one-row answer made the read look like an open duplicate of itself.
      if (/SELECT \* FROM moderation_reports WHERE reporter_uid/.test(sql)) return { rows: [], rowCount: 0 };
      return { rows: [row], rowCount: 1 };
    }
  };
  const l = new PostgresLedgerStore({ pool, env: {} });
  const created = await l.createModerationReport({ reportType: 'CHILD_SAFETY', reporterUid: 'a', reason: 'CHILD_SAFETY' });
  assert.equal(created.priority, 'URGENT');
  const inserts = () => seen.filter((entry) => /INSERT INTO moderation_reports/.test(entry.sql));
  // One statement: the insert carries the priority and the duplicate guard travels with it, so a
  // second filing of the same thing cannot pass a check the insert does not see.
  assert.match(inserts()[0].sql, /details, priority, low_trust, counts_toward_ban, trust_evidence\)/);
  assert.match(inserts()[0].sql, /WHERE NOT EXISTS \(/);
  assert.equal(inserts()[0].params[9], 'URGENT');
  const normal = await l.createModerationReport({ reportType: 'USER_PROFILE', reporterUid: 'a', reason: 'spam' });
  assert.equal(inserts()[1].params[9], 'NORMAL');
  await assert.rejects(l.recordSafetyCaseStep({ reviewerUid: 'adm', reportId: 'rep_1', step: 'EXTERNAL_REPORT_FILED' }), { code: 'REFERENCE_REQUIRED' });
  const listed = await l.listSafetyCases({});
  assert.equal(listed.length, 1);
  assert.match(seen.at(-1).sql, /priority = \$1/);
});
