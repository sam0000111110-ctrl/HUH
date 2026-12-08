// One open submission per account, no resubmission after an approval, and a cooldown after a
// rejection. A resubmission used to overwrite the row and set the account back to PENDING_REVIEW,
// which wiped an approval and let a rejected applicant resubmit in a loop until a reviewer approved
// out of fatigue.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const HOUR = 60 * 60 * 1000;
// The cooldown the store applies after a rejection, pinned here as a value rather than imported so
// this file is a behavioural test of the rule and not a mirror of the constant.
const COOLDOWN_MS = 24 * HOUR;

function setup(startMs = 1_780_000_000_000) {
  let now = startMs;
  const ledger = new MemoryLedgerStore({ nowProvider: () => now });
  return {
    ledger,
    advance: (ms) => { now += ms; },
    submit: (uid, dob = '1995-05-12') => ledger.submitAgeVerification({
      uid,
      displayName: uid,
      email: `${uid}@example.com`,
      dob,
      acceptedTermsAt: 1000,
      acceptedPrivacyAt: 1000
    })
  };
}

test('a second submission while one is pending is refused, and the first is untouched', async () => {
  const { ledger, submit } = setup();
  const first = await submit('pending_1');
  const submittedAtMs = first.submittedAtMs;
  await assert.rejects(() => submit('pending_1'), (e) => e.code === 'AGE_VERIFICATION_PENDING' && e.statusCode === 409);
  const stored = ledger.ageVerifications.get('pending_1');
  assert.equal(stored.submittedAtMs, submittedAtMs, 'the original submission is still the one on file');
  assert.equal(stored.status, 'PENDING_REVIEW');
});

test('a verified account cannot submit again and lose its approval', async () => {
  const { ledger, submit } = setup();
  await submit('verified_1');
  await ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: 'verified_1', decision: 'APPROVED' });
  await assert.rejects(() => submit('verified_1'), (e) => e.code === 'AGE_ALREADY_VERIFIED' && e.statusCode === 409);
  const user = ledger._ensureUserSync({ uid: 'verified_1' }).user;
  assert.equal(user.ageVerified, true);
  assert.equal(user.ageVerificationStatus, 'APPROVED');
});

test('a rejected applicant waits out the cooldown before submitting again', async () => {
  const { ledger, submit, advance } = setup();
  await submit('rejected_1');
  await ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: 'rejected_1', decision: 'REJECTED', reason: 'blurred' });
  const reviewedAtMs = ledger.ageVerifications.get('rejected_1').reviewedAtMs;

  await assert.rejects(
    () => submit('rejected_1'),
    (e) => e.code === 'AGE_VERIFICATION_COOLDOWN' && e.statusCode === 429 &&
      e.details.nextAvailableAtMs === reviewedAtMs + COOLDOWN_MS
  );

  // One hour short of the cooldown is still refused.
  advance(COOLDOWN_MS - HOUR);
  await assert.rejects(() => submit('rejected_1'), (e) => e.code === 'AGE_VERIFICATION_COOLDOWN');

  // Past it, a fresh submission is accepted and goes back to review.
  advance(2 * HOUR);
  const resubmitted = await submit('rejected_1');
  assert.equal(resubmitted.status, 'PENDING_REVIEW');
  assert.equal(resubmitted.rejectionReason, null);
});
