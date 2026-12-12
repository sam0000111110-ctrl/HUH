// A birth date is typed by hand, so getting it wrong is not a crime.
//
// Sam's rule: someone who registers under 18 is refused, but the refusal is not permanent. A
// corrected date that makes them 18 or over lets them continue, and exactly 18 counts. The lock
// used to be a wall in both directions - consulted before the age check, so a corrected date was
// refused as UNDERAGE_LOCKED without ever being read - and it also locked the device, which took
// every other account on a shared phone down with it.
//
// Two things this pins that are easy to lose: the correction carries no penalty and no device rule,
// and a granted correction leaves the person able to continue signup rather than merely clearing a
// field.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MemoryLedgerStore,
  AGE_CORRECTION_MAX_ATTEMPTS_PER_WINDOW,
  AGE_CORRECTION_WINDOW_MS,
  assertAdultVerified
} from '../src/ledgerStore.js';

const DAY = 24 * 60 * 60 * 1000;

function newStore(nowMs = Date.parse('2026-06-01T12:00:00Z')) {
  let now = nowMs;
  const store = new MemoryLedgerStore({ env: { NODE_ENV: 'test' }, nowProvider: () => now });
  return { store, tick: (ms) => { now += ms; }, at: () => now };
}

const submit = (store, uid, dob, extra = {}) => store.submitAgeVerification({
  uid,
  displayName: uid,
  email: `${uid}@example.com`,
  dob,
  acceptedTermsAt: 1000,
  acceptedPrivacyAt: 1000,
  ...extra
});

const userRow = (store, uid) => store.users.get(uid);

test('an underage submission refuses with copy that says the date can be corrected, and locks no device', async () => {
  const { store } = newStore();
  await assert.rejects(
    () => submit(store, 'u_typo', '2010-05-01', { deviceId: 'device_shared_1' }),
    (err) => {
      assert.equal(err.code, 'UNDERAGE_FORBIDDEN');
      assert.match(err.message, /تصحيحه/, 'the refusal tells them the date can be corrected');
      assert.doesNotMatch(err.message, /والجهاز/, 'and stops telling them the device is restricted');
      return true;
    }
  );
  const user = userRow(store, 'u_typo');
  assert.equal(user.underageLocked, true, 'the account is refused for now');
  const locked = store.auditLogs.find((e) => e.action === 'UNDERAGE_ATTEMPT_LOCKED');
  assert.ok(locked, 'the lock is on the trail');
  assert.equal(locked.details.ageYears, 16, 'with the age that failed the rule');
  assert.equal(JSON.stringify(locked.details).includes('2010-05-01'), false, 'and without the date of birth');
  assert.equal(user.underageLockedReason, 'UNDERAGE_SUBMISSION');
  assert.equal(store.underageDeviceLocks.size, 0, 'no device is locked for a birth-date error');
});

test('a corrected adult date clears the lock and the person continues signup', async () => {
  const { store } = newStore();
  await assert.rejects(() => submit(store, 'u_fix', '2010-05-01'));

  const result = await submit(store, 'u_fix', '1995-05-01');
  const user = userRow(store, 'u_fix');

  assert.equal(user.underageLocked, false, 'the lock is gone');
  assert.equal(user.underageLockedReason, null);
  assert.equal(user.ageVerificationStatus, 'PENDING_REVIEW', 'and the submission was accepted, not merely unblocked');
  assert.equal(result.status, 'PENDING_REVIEW');
  const cleared = store.auditLogs.find((e) => e.action === 'UNDERAGE_LOCK_CLEARED_BY_CORRECTION');
  assert.ok(cleared, 'the clear is on the trail');
  // The row records the decision, not the birth date. Nothing purges audit_logs, so a date here is
  // the one copy of it that survives the account deletion that blanks users.dob and drops
  // age_verifications - which is what the privacy policy promises does not happen.
  assert.equal(cleared.details.ageYears, 31, 'the age the correction produced is on the row');
  assert.equal('dob' in cleared.details, false, 'and the date of birth is not');
  assert.equal(JSON.stringify(cleared.details).includes('1995-05-01'), false, 'not anywhere in the row');
});

test('exactly 18 counts as adult and clears the lock', async () => {
  const { store, at } = newStore();
  await assert.rejects(() => submit(store, 'u_18', '2010-05-01'));

  // Born 2008-06-01; today is 2026-06-01, so they are exactly 18 today.
  const result = await submit(store, 'u_18', '2008-06-01');
  assert.equal((userRow(store, 'u_18')).underageLocked, false, 'exactly 18 is old enough');
  assert.equal(result.status, 'PENDING_REVIEW');
  assert.ok(at() > 0);
});

test('one day short of 18 stays locked, so the boundary is the date and not the attempt', async () => {
  const { store } = newStore(Date.parse('2026-05-31T12:00:00Z'));
  await assert.rejects(
    () => submit(store, 'u_almost', '2008-06-01'),
    (err) => {
      assert.equal(err.code, 'UNDERAGE_FORBIDDEN');
      assert.equal(err.details?.ageYears, 17);
      return true;
    }
  );
  assert.equal((userRow(store, 'u_almost')).underageLocked, true);
});

test('a leap-day birth date is 17 on 28 February and 18 on 1 March', async () => {
  const first = newStore(Date.parse('2026-02-28T12:00:00Z'));
  await assert.rejects(
    () => submit(first.store, 'u_leap', '2008-02-29'),
    (err) => err.code === 'UNDERAGE_FORBIDDEN'
  );

  const second = newStore(Date.parse('2026-03-01T12:00:00Z'));
  const result = await submit(second.store, 'u_leap2', '2008-02-29');
  assert.equal(result.status, 'PENDING_REVIEW', 'on 1 March they are 18');
});

test('resubmitting the same underage date cannot flip the verdict', async () => {
  const { store } = newStore();
  await assert.rejects(() => submit(store, 'u_same', '2010-05-01'));
  await assert.rejects(
    () => submit(store, 'u_same', '2010-05-01'),
    (err) => {
      assert.equal(err.code, 'UNDERAGE_FORBIDDEN');
      assert.equal(err.details?.ageYears, 16, 'the same date cannot become adult by being resent');
      return true;
    }
  );
  const user = userRow(store, 'u_same');
  assert.equal(user.underageLocked, true);
  assert.equal(user.ageVerificationStatus, 'REJECTED_UNDERAGE');
});

test('a second account on the same device is not blocked by the first account\u2019s birth-date error', async () => {
  const { store } = newStore();
  await assert.rejects(() => submit(store, 'u_sibling_a', '2010-05-01', { deviceId: 'device_shared_2' }));

  const sibling = await submit(store, 'u_sibling_b', '1990-01-01', { deviceId: 'device_shared_2' });
  assert.equal(sibling.status, 'PENDING_REVIEW', 'the shared phone is not punished for someone else\u2019s typo');
  assert.equal((userRow(store, 'u_sibling_b')).underageLocked, false);
});

test('guessing is bounded: past the cap a correction is rate-limited and the lock stays', async () => {
  const { store, tick } = newStore();
  await assert.rejects(() => submit(store, 'u_guess', '2010-05-01'));

  // Each refusal is one attempt; the first submission above is the first.
  for (let i = 1; i < AGE_CORRECTION_MAX_ATTEMPTS_PER_WINDOW; i += 1) {
    tick(60_000);
    await assert.rejects(
      () => submit(store, 'u_guess', `2010-05-0${(i % 9) + 1}`),
      (err) => err.code === 'UNDERAGE_FORBIDDEN'
    );
  }

  tick(60_000);
  await assert.rejects(
    () => submit(store, 'u_guess', '2010-06-01'),
    (err) => {
      assert.equal(err.code, 'AGE_CORRECTION_RATE_LIMITED', 'the next attempt waits out the window');
      assert.ok(err.details?.nextAvailableAtMs > 0, 'and is told when to come back');
      return true;
    }
  );
  assert.equal((userRow(store, 'u_guess')).underageLocked, true, 'the lock is untouched by the limiter');

  // A corrected adult date is still refused while the window is closed - the limiter is about
  // repetition, not about which date is typed.
  await assert.rejects(
    () => submit(store, 'u_guess', '1990-01-01'),
    (err) => err.code === 'AGE_CORRECTION_RATE_LIMITED'
  );

  // Once the window passes, the honest correction goes through.
  tick(AGE_CORRECTION_WINDOW_MS);
  const result = await submit(store, 'u_guess', '1990-01-01');
  assert.equal(result.status, 'PENDING_REVIEW');
  assert.equal((userRow(store, 'u_guess')).underageLocked, false);
});

test('a lock set for another reason is still a wall', async () => {
  const { store } = newStore();
  await store.ensureUser({ uid: 'u_other', displayName: 'u', email: 'u@example.com' });
  const user = store.users.get('u_other');
  user.underageLocked = true;
  user.underageLockedReason = 'ADMIN_SUSPENSION';

  await assert.rejects(
    () => submit(store, 'u_other', '1990-01-01'),
    (err) => err.code === 'UNDERAGE_LOCKED'
  );
  assert.equal(user.underageLocked, true);
});

test('the lock no longer survives an admin approval as a dead end', async () => {
  const { store } = newStore();
  await assert.rejects(() => submit(store, 'u_admin', '2010-05-01'));
  // The admin approves the corrected submission the person has already filed.
  await submit(store, 'u_admin', '1995-05-01');
  await store.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: 'u_admin', decision: 'APPROVED' });

  const user = userRow(store, 'u_admin');
  assert.equal(user.ageVerified, true);
  assert.equal(user.underageLocked, false, 'an approved adult is not still locked out');
  assert.doesNotThrow(() => assertAdultVerified(user));
});
