import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

// H51: friend requests were written from the client straight into Firestore, and the identity in
// the document was whatever the sender typed into the dialog. The recipient's card shows that
// name as the sender's real profile, so the dialog was an impersonation tool.
//
// The request now goes through the server, which reads both identities from the profile
// documents - documents only their owners may write - and ignores any identity in the body.
const CALLER = 'friend_caller';
const TARGET = 'friend_target';
const CALLER_TOKEN = 'tok_caller';

function fakeBridge(seed = {}) {
  const docs = new Map(Object.entries(seed));
  const writes = [];
  return {
    docs,
    writes,
    async getDocument({ path }) {
      const fields = docs.get(path);
      return fields ? { exists: true, fields } : { exists: false, fields: {} };
    },
    async setDocument({ path, fields }) {
      docs.set(path, fields);
      writes.push({ path, fields });
      return { ok: true };
    },
    // The pending-request ceiling counts the caller's own friends subcollection. This file is about
    // identity, so the count answers "nothing pending" rather than being absent: an absent count is
    // a broken count now, and the route refuses on it.
    async querySubcollectionPaths() {
      return { configured: true, paths: [] };
    }
  };
}

async function fundedLedger({ withProfile = true } = {}) {
  const ledger = new MemoryLedgerStore({});
  for (const uid of [CALLER, TARGET]) {
    await ledger.creditPlayPurchase({
      uid,
      packageId: 'pkg_100',
      productId: 'ayer_coins_100',
      coinsCredited: 100,
      priceUsd: 0.99,
      purchaseToken: `ptok_${uid}`
    });
    await ledger.submitAgeVerification({
      uid,
      displayName: uid,
      email: `${uid}@huh.app`,
      dob: '1995-03-15',
      acceptedTermsAt: 1000,
      acceptedPrivacyAt: 1000
    });
    await ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: uid, decision: 'APPROVED' });
  }
  return ledger;
}

async function boot({ seed = {}, withCallerProfile = true } = {}) {
  const ledger = await fundedLedger();
  const bridge = fakeBridge({
    [`users/${TARGET}`]: { displayName: 'سامي', country: 'السعودية' },
    ...(withCallerProfile ? { [`users/${CALLER}`]: { displayName: 'ريم', country: 'مصر' } } : {}),
    ...seed
  });
  const { server } = createCallServer({
    env: { LIVEKIT_URL: 'wss://t.local', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's-12345678901234567890' },
    ledger,
    tokenVerifier: async (t) => (t === CALLER_TOKEN ? { uid: CALLER, name: 'ledger-name', email: 'c@huh.app', isAdmin: false } : null),
    firebaseAdminBridge: bridge
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body, token = CALLER_TOKEN) => {
    const r = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body)
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  return { ledger, bridge, post, close: () => new Promise((r) => server.close(r)) };
}

test('the request carries the profile identity, not the name the sender typed', async () => {
  const s = await boot();
  try {
    const res = await s.post('/api/friends/requests', {
      targetUid: TARGET,
      // A sender who types someone else's identity into the dialog.
      name: 'محتال',
      country: 'أي مكان'
    });
    assert.equal(res.status, 200);

    const outgoing = s.bridge.docs.get(`users/${CALLER}/friends/${TARGET}`);
    assert.equal(outgoing.name, 'سامي', "the sender's own list names the target as their profile does");
    assert.equal(outgoing.country, 'السعودية');
    assert.equal(outgoing.status, 'PENDING_OUTGOING');

    const incoming = s.bridge.docs.get(`users/${TARGET}/friends/${CALLER}`);
    assert.equal(incoming.name, 'ريم', 'the recipient sees the profile name, not the typed one');
    assert.equal(incoming.country, 'مصر');
    assert.equal(incoming.status, 'PENDING_INCOMING');
    assert.notEqual(incoming.name, 'محتال');

    assert.deepEqual(res.body.sender, { name: 'ريم', country: 'مصر' });
  } finally {
    await s.close();
  }
});

test('a caller with no profile document falls back to the account name, never the body', async () => {
  const s = await boot({ withCallerProfile: false });
  try {
    const res = await s.post('/api/friends/requests', { targetUid: TARGET, name: 'محتال' });
    assert.equal(res.status, 200);
    const incoming = s.bridge.docs.get(`users/${TARGET}/friends/${CALLER}`);
    assert.equal(incoming.name, 'ledger-name', 'the verified account name, not the typed one');
    // The blank-profile defaults are the ones the app itself wrote before this endpoint existed
    // (FirestoreChatService.sendFriendRequest), so switching the client over changes only where
    // the identity comes from, not what a friend row looks like.
    assert.equal(incoming.country, 'العالم', 'the same blank-profile default the app used to write');
    assert.deepEqual(res.body.sender, { name: 'ledger-name', country: 'العالم' });
  } finally {
    await s.close();
  }
});

test('a target with no profile is refused and nothing is written', async () => {
  const s = await boot();
  try {
    s.bridge.docs.delete(`users/${TARGET}`);
    const res = await s.post('/api/friends/requests', { targetUid: TARGET });
    assert.equal(res.status, 404);
    assert.equal(res.body.error, 'FRIEND_TARGET_NOT_FOUND');
    assert.equal(s.bridge.writes.length, 0, 'a request to a user who does not exist writes nothing');
  } finally {
    await s.close();
  }
});

test('a request to yourself is refused', async () => {
  const s = await boot();
  try {
    const res = await s.post('/api/friends/requests', { targetUid: CALLER });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'INVALID_FRIEND_TARGET');
    assert.equal(s.bridge.writes.length, 0);
  } finally {
    await s.close();
  }
});

test('a block stops the request before anything is written', async () => {
  const s = await boot();
  try {
    await s.ledger.blockUser({ blockerUid: TARGET, blockedUid: CALLER });
    const res = await s.post('/api/friends/requests', { targetUid: TARGET });
    assert.equal(res.status, 403);
    assert.equal(res.body.error, 'FRIEND_REQUEST_BLOCKED');
    assert.equal(s.bridge.writes.length, 0);
  } finally {
    await s.close();
  }
});
