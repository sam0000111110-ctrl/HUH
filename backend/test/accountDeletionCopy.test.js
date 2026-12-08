import test from 'node:test';
import assert from 'node:assert/strict';
import { deletionMoneyNotice, authDeletionNotice } from '../src/accountDeletionCopy.js';

// The words a person reads when they delete their account. Both functions are pure: the numbers
// come from the store's summary, and nothing here decides whether the deletion happens.

test('the money notice names every balance the account loses, in its own numbers', () => {
  const notice = deletionMoneyNotice({
    pointsBalance: 750,
    withdrawableEarningsCoins: 400,
    reservedPayoutCoins: 500,
    openPayoutRequests: 1,
    pendingRefundRequests: 2,
    debtCoins: 30
  });
  for (const n of ['750', '400', '500', '2', '30']) assert.match(notice, new RegExp(n));
  assert.match(notice, /لا يمكن استرجاع/);
});

test('an account with nothing to lose gets no notice at all', () => {
  assert.equal(deletionMoneyNotice({ pointsBalance: 0, withdrawableEarningsCoins: 0, reservedPayoutCoins: 0, openPayoutRequests: 0, pendingRefundRequests: 0, debtCoins: 0 }), '');
  assert.equal(deletionMoneyNotice(null), '');
});

test('the auth notice says plainly whether the person can still sign in', () => {
  const gone = authDeletionNotice({ authRecordGone: true });
  assert.equal(gone.authRecordGone, true);
  assert.equal(gone.signInStillPossible, false);

  const still = authDeletionNotice({ authRecordGone: false, reason: 'NO_DELETE_SUPPORT' });
  assert.equal(still.authRecordGone, false);
  assert.equal(still.signInStillPossible, true);
  assert.match(still.authNotice, /Firebase Admin/);

  // A missing result is not a success: the record is not gone unless something said it is.
  const unknown = authDeletionNotice(null);
  assert.equal(unknown.signInStillPossible, true);
});
