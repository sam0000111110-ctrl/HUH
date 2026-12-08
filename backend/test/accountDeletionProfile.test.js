// The profile document after account deletion: the person leaves it, the record stays.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import {
  anonymizeProfileForDeletedUser,
  ANONYMIZED_DISPLAY_NAME,
  PROFILE_FIELDS_TO_REMOVE
} from '../src/profileAnonymize.js';

function fakeFirestore({ docs = {}, failWrites = false } = {}) {
  const store = new Map(Object.entries(docs));
  return {
    store,
    async setDocument({ path, fields = {}, merge = true } = {}) {
      if (failWrites) throw new Error('firestore write failed (500)');
      const existing = merge ? { ...(store.get(path) || {}) } : {};
      store.set(path, { ...existing, ...fields });
      return { configured: true, ok: true };
    },
    async deleteDocumentFields({ path, fieldPaths = [] } = {}) {
      const existing = { ...(store.get(path) || {}) };
      const cleared = [];
      for (const field of fieldPaths) {
        if (field in existing) {
          delete existing[field];
          cleared.push(field);
        }
      }
      store.set(path, existing);
      return { configured: true, ok: true, existed: true, cleared };
    },
    async disableAndRevokeUser() {
      return { configured: true, ok: true };
    },
    async deleteUser() {
      return { configured: true, ok: true, deleted: true };
    }
  };
}

const FULL_PROFILE = {
  uid: 'me',
  displayName: 'Sam Adam',
  photoUrl: 'content://media/external/images/1234',
  bio: 'hello',
  country: 'EG',
  phoneNumber: '+201211780776',
  email: 'old@example.com',
  dob: '1989-09-19',
  createdAt: 1_600_000_000_000,
  updatedAtMs: 1_600_000_000_000,
  profileVisibility: 'PUBLIC',
  status: 'ACTIVE',
  ageVerified: true,
  isAdmin: false,
  isHost: true
};

test('the person leaves the profile document and the record stays', async () => {
  const bridge = fakeFirestore({ docs: { 'users/me': FULL_PROFILE } });

  const result = await anonymizeProfileForDeletedUser({ adminBridge: bridge, uid: 'me' });

  assert.equal(result.anonymized, true);
  assert.equal(result.errors, 0);
  assert.equal(result.removedFields, 6);

  const doc = bridge.store.get('users/me');
  assert.equal(doc.displayName, ANONYMIZED_DISPLAY_NAME);
  assert.equal(doc.displayName, '__deleted__');
  assert.equal(doc.profileVisibility, 'PRIVATE_HIDDEN');
  for (const field of ['photoUrl', 'bio', 'country', 'phoneNumber', 'email', 'dob']) {
    assert.equal(field in doc, false, `${field} survived`);
  }
  // Everything a report, a moderation record, a payout or a role check points at is still there.
  assert.equal(doc.uid, 'me');
  assert.equal(doc.createdAt, 1_600_000_000_000);
  assert.equal(doc.status, 'ACTIVE');
  assert.equal(doc.ageVerified, true);
  assert.equal(doc.isAdmin, false);
  assert.equal(doc.isHost, true);
});

test('a second run changes nothing, so a retried deletion is safe', async () => {
  const bridge = fakeFirestore({ docs: { 'users/me': FULL_PROFILE } });
  await anonymizeProfileForDeletedUser({ adminBridge: bridge, uid: 'me', nowMs: 1_700_000_000_000 });
  const afterFirst = { ...bridge.store.get('users/me') };

  const second = await anonymizeProfileForDeletedUser({ adminBridge: bridge, uid: 'me', nowMs: 1_700_000_000_000 });
  assert.equal(second.anonymized, true);
  assert.equal(second.removedFields, 0);
  assert.deepEqual(bridge.store.get('users/me'), afterFirst);
});

test('a failed profile write is counted and not thrown', async () => {
  const bridge = fakeFirestore({ docs: { 'users/me': FULL_PROFILE }, failWrites: true });
  const result = await anonymizeProfileForDeletedUser({ adminBridge: bridge, uid: 'me' });
  assert.equal(result.anonymized, false);
  assert.equal(result.errors, 1);
  assert.equal(result.reason, 'PROFILE_WRITE_FAILED');
  assert.equal(bridge.store.get('users/me').displayName, 'Sam Adam');
});

test('no bridge is reported, not thrown', async () => {
  const result = await anonymizeProfileForDeletedUser({ adminBridge: null, uid: 'me' });
  assert.equal(result.anonymized, false);
  assert.equal(result.reason, 'NO_BRIDGE');
});

test('the field list is the identifying one', () => {
  assert.deepEqual([...PROFILE_FIELDS_TO_REMOVE], ['photoUrl', 'bio', 'country', 'phoneNumber', 'email', 'dob']);
});

test('DELETE /api/account anonymises the profile and reports it', async () => {
  const bridge = fakeFirestore({ docs: { 'users/reporter_1': { ...FULL_PROFILE, uid: 'reporter_1' } } });
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  const env = {
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    ANDROID_PACKAGE_NAME: 'com.aistudio.ayer.live'
  };
  const tokenVerifier = async (token) => {
    if (!token.startsWith('u:')) return null;
    const uid = token.slice(2);
    return { uid, name: uid, email: `${uid}@example.com`, isAdmin: false };
  };
  const { server } = createCallServer({
    env,
    ledger,
    tokenVerifier,
    firebaseAdminBridge: bridge,
    fetchImpl: async () => new Response('{}', { status: 200 })
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const res = await fetch(`${baseUrl}/api/account`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer u:reporter_1' }
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.deleted, true);
    assert.equal(body.profileAnonymization.anonymized, true);
    const doc = bridge.store.get('users/reporter_1');
    assert.equal(doc.displayName, '__deleted__');
    assert.equal('photoUrl' in doc, false);
    assert.equal('email' in doc, false);
    assert.equal(doc.uid, 'reporter_1');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
