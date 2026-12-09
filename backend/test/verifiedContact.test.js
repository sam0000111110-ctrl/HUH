// A phone number and an email are proof only when the token says so. Before this change the sync
// route stored whatever the client posted and the admin badge list handed it to a super admin with
// nothing to tell a typed number from a proved one. These tests pin the three rules: a body value
// never verifies itself, a different value replaces the stored one and drops to unverified, and the
// token's verified claim wins and raises the flag.
//
// The flag did not exist before this change, so the red run is a missing-property failure rather
// than proof of a behavioural hole; the hole itself is that listBadgeUsers had no way to say which
// numbers were proved.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { resolveVerifiedContact } from '../src/contactVerification.js';

const BASE_ENV = {
  LIVEKIT_URL: 'wss://lk.test.invalid',
  LIVEKIT_API_KEY: 'lk_key',
  LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
  ANDROID_PACKAGE_NAME: 'com.aistudio.ayer.live',
  NODE_ENV: 'test'
};

async function boot(claims) {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  const tokenVerifier = async (token) => (token.startsWith('u:') ? { uid: token.slice(2), name: token.slice(2), ...claims } : null);
  const { server } = createCallServer({ env: BASE_ENV, ledger, tokenVerifier });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const sync = async (uid, body) => {
    const res = await fetch(`${baseUrl}/api/auth/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer u:${uid}` },
      body: JSON.stringify({ displayName: uid, ...body })
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  return { ledger, sync, close: () => new Promise((r) => server.close(r)) };
}

test('a client-posted phone never verifies itself, whatever the body says', async () => {
  const { ledger, sync, close } = await boot({});
  try {
    const res = await sync('typed_user', { phoneNumber: '+201000000001', phoneVerified: true, emailVerified: true });
    assert.equal(res.status, 200);
    const user = ledger.users.get('typed_user');
    assert.equal(user.phoneNumber, '+201000000001');
    assert.equal(user.phoneVerified, false, 'the body cannot mark its own number verified');
    assert.equal(user.emailVerified, false);
  } finally {
    await close();
  }
});

test('the token verified phone wins over the body and sets the flag', async () => {
  const { ledger, sync, close } = await boot({ phoneNumber: '+201000000009', phoneVerified: true });
  try {
    const res = await sync('proved_user', { phoneNumber: '+201000000001' });
    assert.equal(res.status, 200);
    const user = ledger.users.get('proved_user');
    assert.equal(user.phoneNumber, '+201000000009', 'the verified claim wins over the posted number');
    assert.equal(user.phoneVerified, true);
  } finally {
    await close();
  }
});

test('a different number replaces a verified one and drops the flag', () => {
  const next = resolveVerifiedContact({
    storedValue: '+201000000009', storedVerified: true, incomingValue: '+201000000002', incomingVerified: false
  });
  assert.deepEqual(next, { value: '+201000000002', verified: false }, 'a verified account must not carry a new number as verified');
});

test('the same number keeps its verified flag, and a verified claim can only raise it', () => {
  assert.deepEqual(
    resolveVerifiedContact({ storedValue: '+201000000009', storedVerified: true, incomingValue: '+201000000009', incomingVerified: false }),
    { value: '+201000000009', verified: true }
  );
  assert.deepEqual(
    resolveVerifiedContact({ storedValue: '+201000000009', storedVerified: false, incomingValue: '+201000000009', incomingVerified: true }),
    { value: '+201000000009', verified: true }
  );
  assert.deepEqual(
    resolveVerifiedContact({ storedValue: '+201000000009', storedVerified: true, incomingValue: '', incomingVerified: false }),
    { value: '+201000000009', verified: true }, 'an empty body value changes nothing'
  );
});

test('the admin badge list says which numbers were proved', async () => {
  const { ledger } = { ledger: new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 }) };
  await ledger.ensureUser({ uid: 'proved', displayName: 'proved', phoneNumber: '+201000000009', phoneVerified: true });
  await ledger.ensureUser({ uid: 'typed', displayName: 'typed', phoneNumber: '+201000000001' });
  const rows = await ledger.listBadgeUsers({ phoneOnly: true });
  const byUid = new Map(rows.map((r) => [r.uid, r]));
  assert.equal(byUid.get('proved').phoneVerified, true);
  assert.equal(byUid.get('typed').phoneVerified, false, 'a typed number is shown as unverified, not as confirmed');
  assert.equal(byUid.get('typed').emailVerified, false);
});
