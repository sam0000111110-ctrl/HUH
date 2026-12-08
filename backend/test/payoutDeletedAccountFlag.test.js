import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

// D5: an admin deciding a payout has to see that the requester's account is deleted.
//
// The queue row carried a display name and nothing about the account behind it, so a payout for
// someone who deleted their account looked exactly like a normal one. The flag is informational:
// the decision still belongs to the reviewer.

const HOST = 'u_flag_host';
const OTHER_HOST = 'u_flag_host_2';
const BANK = { bankAccountHolder: 'Sam Adam', bankName: 'CIB', ibanOrAccount: 'EG380019000500000000263180002' };

async function storeWithPayouts() {
  const s = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  s.payoutHoldHoursOverride = 0;
  for (const uid of [HOST, OTHER_HOST]) {
    const { user, wallet } = s._ensureUserSync({ uid });
    user.ageVerified = true;
    user.isHost = true;
    user.hostCommissionPercent = 70;
    // Withdrawable earnings, set the way provenancePayoutSubset1d sets them: this test is about the
    // flag on the row, not about how the coins were earned.
    wallet.hostEarningsCoins = 1_000;
    wallet.hostEarningsWithdrawableCoins = 1_000;
  }
  const hostReq = await s.createPayoutRequest({ uid: HOST, amountCoins: 500, ...BANK });
  const otherReq = await s.createPayoutRequest({ uid: OTHER_HOST, amountCoins: 500, ...BANK });
  return { s, hostReq, otherReq };
}

test('an admin payout row says when the requester deleted their account', async () => {
  const { s, hostReq, otherReq } = await storeWithPayouts();

  const before = await s.listPayoutRequests({ uid: 'admin_1', isAdmin: true, status: 'ALL' });
  const beforeRow = before.find((r) => r.id === hostReq.request.id);
  assert.equal(beforeRow.accountDeleted, false, 'a live account is not flagged');

  await s.deleteUserAccount({ uid: HOST });

  const after = await s.listPayoutRequests({ uid: 'admin_1', isAdmin: true, status: 'ALL' });
  const flagged = after.find((r) => r.id === hostReq.request.id);
  const control = after.find((r) => r.id === otherReq.request.id);
  assert.equal(flagged.accountDeleted, true, 'the deleted requester\'s row is flagged');
  assert.equal(control.accountDeleted, false, 'the other requester is not');
  assert.equal(flagged.amountCoins, beforeRow.amountCoins, 'the flag changes no money field');
  assert.equal(flagged.status, 'PENDING_REVIEW', 'the flag does not decide anything');
});

test('the requester sees the same flag on their own payout list', async () => {
  const { s, hostReq } = await storeWithPayouts();
  await s.deleteUserAccount({ uid: HOST });

  const mine = await s.listPayoutRequests({ uid: HOST, isAdmin: false });
  const row = mine.find((r) => r.id === hostReq.request.id);
  assert.equal(row.accountDeleted, true, 'the two halves map the flag the same way');
});

test('the review response carries the flag, so the decision is made knowing it', async () => {
  const { s, hostReq } = await storeWithPayouts();
  await s.deleteUserAccount({ uid: HOST });

  const reviewed = await s.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId: hostReq.request.id, decision: 'REJECTED', note: 'الحساب محذوف' });
  assert.equal(reviewed.request.accountDeleted, true);
});
