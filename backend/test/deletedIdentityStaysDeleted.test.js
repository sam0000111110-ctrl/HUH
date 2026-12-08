import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

function store() {
  return new MemoryLedgerStore({
    nowProvider: () => 1_750_000_000_000,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), FIRST_PURCHASE_BONUS_PERCENT: '0', RANK_GIFT_DISCOUNT_ENABLED: 'false' }
  });
}

// Deleting an account erases the name, the email and the phone number in place. The sync that runs
// on every sign-in then wrote them back, so a deleted person's identity reappeared on their row the
// next time anything synced them - and every screen that reads a profile reads that row.
test('a sync after deletion does not put the identity back', async () => {
  const s = store();
  await s.ensureUser({ uid: 'gone_1', displayName: 'Real Name', email: 'real@example.com', phoneNumber: '+201234567890' });
  await s.deleteUserAccount({ uid: 'gone_1' });
  const erased = (await s.ensureUser({ uid: 'gone_1' })).user;
  assert.ok(erased.deletedAt, 'the account is deleted');
  assert.equal(erased.email, '');
  assert.equal(erased.phoneNumber, '');

  // The next sign-in sync carries the identity the provider still knows.
  const after = (await s.ensureUser({ uid: 'gone_1', displayName: 'Real Name', email: 'real@example.com', phoneNumber: '+201234567890' })).user;
  assert.ok(after.deletedAt, 'still deleted');
  assert.equal(after.displayName, 'حساب محذوف', 'the name stays erased');
  assert.equal(after.email, '', 'the email stays erased');
  assert.equal(after.phoneNumber, '', 'the phone number stays erased');
});

test('a live account still takes the name and email from the sync', async () => {
  const s = store();
  await s.ensureUser({ uid: 'live_1', displayName: 'First' });
  const renamed = (await s.ensureUser({ uid: 'live_1', displayName: 'Second', email: 'two@example.com' })).user;
  assert.equal(renamed.displayName, 'Second');
  assert.equal(renamed.email, 'two@example.com');
});
