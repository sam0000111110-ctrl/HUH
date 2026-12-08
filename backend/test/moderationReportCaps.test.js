// One open report per reporter and target, and a daily cap per reporter that is counted separately
// for urgent reports. Without the first, a double tap becomes two queue entries; without the second,
// one account can bury the moderation queue, and a flood of urgent reports can hide in the same
// allowance as ordinary ones.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

// Pinned as values rather than imported, so this file tests the rule's behaviour and not a
// mirror of the constant.
const REPORTS_PER_DAY = 20;
const URGENT_PER_DAY = 5;

const mk = () => new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000, env: {} });

const file = (ledger, extra = {}) => ledger.createModerationReport({
  reportType: 'USER_PROFILE',
  reporterUid: 'reporter_1',
  reason: 'abuse',
  ...extra
});

test('the same report twice returns the first one instead of a second queue entry', async () => {
  const ledger = mk();
  const first = await file(ledger, { targetUserId: 'target_1', chatId: 'c1', messageId: 'm1' });
  const again = await file(ledger, { targetUserId: 'target_1', chatId: 'c1', messageId: 'm1' });
  assert.equal(again.id, first.id);
  assert.equal(again.duplicate, true);
  assert.equal(ledger.moderationReports.size, 1, 'one row, not two');
});

test('a different message is a different report', async () => {
  const ledger = mk();
  const first = await file(ledger, { targetUserId: 'target_1', chatId: 'c1', messageId: 'm1' });
  const second = await file(ledger, { targetUserId: 'target_1', chatId: 'c1', messageId: 'm2' });
  assert.notEqual(second.id, first.id);
  assert.equal(ledger.moderationReports.size, 2);
});

test('a reporter hits the daily cap, and the day starts again after midnight', async () => {
  let now = 1_760_000_000_000;
  const ledger = new MemoryLedgerStore({ nowProvider: () => now, env: {} });
  for (let i = 0; i < REPORTS_PER_DAY; i += 1) {
    await file(ledger, { targetUserId: `target_${i}` });
  }
  await assert.rejects(
    () => file(ledger, { targetUserId: 'one_too_many' }),
    (e) => e.code === 'REPORT_DAILY_CAP' && e.statusCode === 429 && typeof e.details.nextAvailableAtMs === 'number'
  );

  // Midnight UTC is the window: a report filed the next day goes through.
  now = Math.ceil(now / 86400000) * 86400000 + 1000;
  const nextDay = await file(ledger, { targetUserId: 'one_too_many' });
  assert.ok(nextDay.id);
});

test('urgent reports have their own allowance', async () => {
  const ledger = mk();
  // Use up the ordinary allowance first.
  for (let i = 0; i < REPORTS_PER_DAY; i += 1) {
    await file(ledger, { targetUserId: `target_${i}` });
  }
  // A child-safety report is still filed: the urgent allowance is separate, and burying it behind
  // the ordinary one would be the worst possible failure mode.
  const urgent = await file(ledger, { reportType: 'CHILD_SAFETY', reason: 'CHILD_SAFETY', targetUserId: 'urgent_target' });
  assert.equal(urgent.priority, 'URGENT');

  for (let i = 1; i < URGENT_PER_DAY; i += 1) {
    await file(ledger, { reportType: 'CHILD_SAFETY', reason: 'CHILD_SAFETY', targetUserId: `urgent_${i}` });
  }
  await assert.rejects(
    () => file(ledger, { reportType: 'CHILD_SAFETY', reason: 'CHILD_SAFETY', targetUserId: 'urgent_over' }),
    (e) => e.code === 'URGENT_REPORT_DAILY_CAP' && e.statusCode === 429
  );
});
