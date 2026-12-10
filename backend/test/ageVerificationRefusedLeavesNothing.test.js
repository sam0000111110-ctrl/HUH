// A submission the route refuses must leave the account exactly as it found it.
//
// The memory store has no rollback, so the order inside submitAgeVerification is the whole
// guarantee: every refusal has to come before the first write. The birth-date lock was cleared
// first and the legal-consent check came after, so a locked account could lift its own underage
// lock with an adult date and no consent, get a 400 back, and keep the lifted lock. The state is the
// assertion here, not the status code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

function newStore() {
  const now = Date.parse('2026-06-01T12:00:00Z');
  return new MemoryLedgerStore({ env: { NODE_ENV: 'test' }, nowProvider: () => now });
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

// Everything a submission can write: the user row, the submission map, the audit trail.
const snapshot = (store, uid) => structuredClone({
  user: store.users.get(uid),
  submission: store.ageVerifications.get(uid) ?? null,
  auditCount: store.auditLogs.length,
  audits: store.auditLogs.map((e) => e.action)
});

async function lockedAccount(uid) {
  const store = newStore();
  await assert.rejects(() => submit(store, uid, '2010-05-01'), (e) => e.code === 'UNDERAGE_FORBIDDEN');
  assert.equal(store.users.get(uid).underageLocked, true);
  return store;
}

for (const [label, extra] of [
  ['no terms acceptance', { acceptedTermsAt: undefined }],
  ['no privacy acceptance', { acceptedPrivacyAt: undefined }],
  ['neither', { acceptedTermsAt: undefined, acceptedPrivacyAt: undefined }]
]) {
  test(`a locked account correcting to an adult date with ${label} is refused and stays exactly as it was`, async () => {
    const store = await lockedAccount('u_lock');
    const before = snapshot(store, 'u_lock');
    await assert.rejects(() => submit(store, 'u_lock', '1995-05-01', extra), (e) => e.code === 'LEGAL_CONSENT_REQUIRED');
    assert.deepEqual(snapshot(store, 'u_lock'), before, 'same user row, same submission, same audit trail');
    assert.equal(store.users.get('u_lock').underageLocked, true, 'a refused correction does not lift the lock');
    assert.equal(store.users.get('u_lock').dob, '2010-05-01');
  });
}

test('a locked account correcting while a submission is already pending is refused and stays exactly as it was', async () => {
  const store = await lockedAccount('u_pend');
  store.ageVerifications.set('u_pend', {
    uid: 'u_pend', status: 'PENDING_REVIEW', submittedAtMs: 5, acceptedTermsAt: 1, acceptedPrivacyAt: 1
  });
  const before = snapshot(store, 'u_pend');
  await assert.rejects(() => submit(store, 'u_pend', '1995-05-01'), (e) => e.code === 'AGE_VERIFICATION_PENDING');
  assert.deepEqual(snapshot(store, 'u_pend'), before);
  assert.equal(store.users.get('u_pend').underageLocked, true);
});

test('a refused adult submission with no consent writes nothing for an account that was never locked', async () => {
  const store = newStore();
  await assert.rejects(() => submit(store, 'u_new', '1995-05-01', { acceptedTermsAt: undefined }), (e) => e.code === 'LEGAL_CONSENT_REQUIRED');
  const user = store.users.get('u_new');
  assert.ok(!user.dob, 'no birth date was stored');
  assert.notEqual(user.ageVerificationStatus, 'PENDING_REVIEW');
  assert.equal(store.ageVerifications.has('u_new'), false, 'no submission entry');
  assert.deepEqual(store.auditLogs.map((e) => e.action).filter((a) => a.startsWith('UNDERAGE')), []);
});

test('an underage date is still locked and told so with or without consent: the answer is the 403 it is given', async () => {
  // Pinned so the consent reorder cannot quietly let a minor probe the age check without being locked.
  const store = newStore();
  await assert.rejects(() => submit(store, 'u_minor', '2010-05-01', { acceptedTermsAt: undefined }), (e) => e.code === 'UNDERAGE_FORBIDDEN');
  assert.equal(store.users.get('u_minor').underageLocked, true);
  assert.equal(store.ageVerifications.get('u_minor').status, 'REJECTED_UNDERAGE');
});

test('a correction with consent still clears the lock and is accepted', async () => {
  const store = await lockedAccount('u_ok');
  const result = await submit(store, 'u_ok', '1995-05-01');
  assert.equal(result.status, 'PENDING_REVIEW');
  assert.equal(store.users.get('u_ok').underageLocked, false);
  assert.ok(store.auditLogs.some((e) => e.action === 'UNDERAGE_LOCK_CLEARED_BY_CORRECTION'));
});
