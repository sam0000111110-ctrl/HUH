// A modest ceiling on unanswered friend requests. Without it one account can put a request in front
// of every user it can name, and the recipient cannot tell that apart from a person who is simply
// sociable. The cap counts the server-written friends rows with status PENDING_OUTGOING, so it is
// the same number the app shows in the caller's own list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

// Pinned as a value rather than imported, so these route cases test the rule's behaviour and not a
// mirror of the constant.
const PENDING_LIMIT = 20;

const CALLER = 'friend_caller';
const TARGET = 'friend_target';
const CALLER_TOKEN = 'tok_caller';

function fakeBridge({ seed = {}, pendingPaths = null, countThrows = false } = {}) {
  const docs = new Map(Object.entries(seed));
  const writes = [];
  const queries = [];
  const bridge = {
    docs,
    writes,
    queries,
    async getDocument({ path }) {
      const fields = docs.get(path);
      return fields ? { exists: true, fields } : { exists: false, fields: {} };
    },
    async setDocument({ path, fields }) {
      docs.set(path, fields);
      writes.push({ path, fields });
      return { ok: true };
    }
  };
  if (pendingPaths !== null || countThrows) {
    // The count reads users/{uid}/friends, a single collection under the caller's own document. No
    // collection group, so no composite index and no reading of every pending row in the database.
    bridge.querySubcollectionPaths = async ({ parentPath, collectionId, fieldPath, equalsValue }) => {
      queries.push({ parentPath, collectionId, fieldPath, equalsValue });
      if (countThrows) throw new Error('Firestore query failed (400): FAILED_PRECONDITION');
      const prefix = `${parentPath}/${collectionId}/`;
      return { configured: true, paths: pendingPaths.filter((path) => String(path).startsWith(prefix)) };
    };
  }
  return bridge;
}

async function boot({ seed = {}, pendingPaths = null, countThrows = false } = {}) {
  const ledger = new MemoryLedgerStore({});
  for (const uid of [CALLER, TARGET]) {
    await ledger.creditPlayPurchase({
      uid, packageId: 'pkg_100', productId: 'ayer_coins_100', coinsCredited: 100,
      priceUsd: 0.99, purchaseToken: `ptok_${uid}`
    });
    await ledger.submitAgeVerification({
      uid, displayName: uid, email: `${uid}@huh.app`, dob: '1995-03-15',
      acceptedTermsAt: 1000, acceptedPrivacyAt: 1000
    });
    await ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: uid, decision: 'APPROVED' });
  }
  const bridge = fakeBridge({
    seed: {
      [`users/${TARGET}`]: { displayName: 'سامي', country: 'السعودية' },
      [`users/${CALLER}`]: { displayName: 'ريم', country: 'مصر' },
      ...seed
    },
    pendingPaths,
    countThrows
  });
  const { server } = createCallServer({
    env: { LIVEKIT_URL: 'wss://t.local', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's-12345678901234567890' },
    ledger,
    tokenVerifier: async (t) => (t === CALLER_TOKEN ? { uid: CALLER, name: 'ledger-name', email: 'c@huh.app', isAdmin: false } : null),
    firebaseAdminBridge: bridge
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body) => {
    const r = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${CALLER_TOKEN}` },
      body: JSON.stringify(body)
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  return { ledger, bridge, post, close: () => new Promise((r) => server.close(r)) };
}

const pendingFor = (n) => Array.from({ length: n }, (_, i) => `users/${CALLER}/friends/waiting_${i}`);

test('the pending count reads this account\'s own outgoing rows, not everyone\'s', async () => {
  const { countPendingOutgoing } = await import('../src/friendRequests.js');
  const bridge = fakeBridge({
    pendingPaths: [
      ...pendingFor(2),
      'users/someone_else/friends/waiting_9',
      `users/${CALLER}/friends/waiting_9`
    ]
  });
  assert.equal(await countPendingOutgoing({ adminBridge: bridge, uid: CALLER }), 3);
  // A count that cannot be made is an error, not a zero: the route refuses on it. Returning null here
  // is what let a missing index turn the ceiling off without a word.
  await assert.rejects(() => countPendingOutgoing({ adminBridge: {}, uid: CALLER }), /cannot count friend requests/);
  await assert.rejects(() => countPendingOutgoing({ adminBridge: bridge, uid: '' }), /uid is required/);
  await assert.rejects(
    () => countPendingOutgoing({ adminBridge: fakeBridge({ countThrows: true }), uid: CALLER }),
    /FAILED_PRECONDITION/
  );
});

test('a count that cannot be made refuses the request instead of waving it through', async () => {
  const s = await boot({ countThrows: true });
  try {
    const res = await s.post('/api/friends/requests', { targetUid: TARGET });
    // This is the case that was broken: with .catch(() => null) the cap was skipped and the request
    // was accepted. A ceiling that allows unlimited requests when its count breaks is the hole.
    assert.equal(res.status, 503);
    assert.equal(res.body.error, 'FRIEND_REQUEST_CHECK_UNAVAILABLE');
    assert.equal(s.bridge.writes.filter((w) => String(w.path).includes('/friends/')).length, 0, 'nothing was written');
  } finally {
    await s.close();
  }
});

test('one request past the cap is refused and writes nothing', async () => {
  const s = await boot({ pendingPaths: pendingFor(PENDING_LIMIT) });
  try {
    const res = await s.post('/api/friends/requests', { targetUid: TARGET });
    assert.equal(res.status, 429);
    assert.equal(res.body.error, 'FRIEND_REQUEST_LIMIT');
    assert.equal(res.body.details.pendingLimit, PENDING_LIMIT);
    assert.equal(s.bridge.writes.length, 0, 'a refused request writes neither copy');
    assert.equal(s.bridge.queries.length, 1);
    // One query, scoped to the caller's own document: no collection group, so no composite index to
    // be missing and no reading every pending row in the database to count one account's twenty.
    assert.deepEqual(s.bridge.queries[0], {
      parentPath: `users/${CALLER}`, collectionId: 'friends', fieldPath: 'status', equalsValue: 'PENDING_OUTGOING'
    });
  } finally {
    await s.close();
  }
});

test('the last request under the cap still goes through', async () => {
  const s = await boot({ pendingPaths: pendingFor(PENDING_LIMIT - 1) });
  try {
    const res = await s.post('/api/friends/requests', { targetUid: TARGET });
    assert.equal(res.status, 200);
    assert.equal(s.bridge.docs.get(`users/${CALLER}/friends/${TARGET}`).status, 'PENDING_OUTGOING');
    assert.equal(s.bridge.docs.get(`users/${TARGET}/friends/${CALLER}`).status, 'PENDING_INCOMING');
  } finally {
    await s.close();
  }
});

test('repeating a request that is already pending is not a new request', async () => {
  const s = await boot({
    pendingPaths: pendingFor(PENDING_LIMIT),
    seed: { [`users/${CALLER}/friends/${TARGET}`]: { status: 'PENDING_OUTGOING', name: 'سامي' } }
  });
  try {
    const res = await s.post('/api/friends/requests', { targetUid: TARGET });
    assert.equal(res.status, 200, 'the same request again is not refused by its own count');
    assert.equal(s.bridge.queries.length, 0, 'and it does not even need the count');
  } finally {
    await s.close();
  }
});
