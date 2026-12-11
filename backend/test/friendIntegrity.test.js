// H51, second half. The rules used to let any signed-in user create a friends document when they
// were the other party in it, with a status of their choosing and no constraint on the name. So a
// modified client could write the recipient's copy with a typed name, or write it as ACCEPTED and
// forge a friendship. The endpoint was an honest second path, not the enforcement point.
//
// The rules are read-only for clients now, and accept, block and remove are server routes that take
// the actor from the token and the target from the body, writing both copies from the profile
// documents.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { isPlainUid } from '../src/friendRequests.js';

const ME = 'friend_me';
const THEM = 'friend_them';
const TOKEN = 'tok_me';

function fakeBridge(seed = {}) {
  const docs = new Map(Object.entries(seed));
  const writes = [];
  const deletes = [];
  return {
    docs,
    writes,
    deletes,
    async getDocument({ path }) {
      const fields = docs.get(path);
      return fields ? { exists: true, fields } : { exists: false, fields: {} };
    },
    async setDocument({ path, fields }) {
      const previous = docs.get(path) || {};
      docs.set(path, { ...previous, ...fields });
      writes.push({ path, fields });
      return { ok: true };
    },
    async deleteDocument({ path }) {
      docs.delete(path);
      deletes.push(path);
      return { ok: true };
    }
  };
}

async function fundedLedger() {
  const ledger = new MemoryLedgerStore({});
  for (const uid of [ME, THEM]) {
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

async function boot({ seed = {}, blocked = [] } = {}) {
  const ledger = await fundedLedger();
  const bridge = fakeBridge({
    [`users/${ME}`]: { displayName: 'أنا', country: 'مصر' },
    [`users/${THEM}`]: { displayName: 'هم', country: 'السعودية' },
    ...seed
  });
  for (const uid of blocked) await ledger.blockUser({ blockerUid: ME, blockedUid: uid });
  const tokenVerifier = async (token) => (token === TOKEN
    ? { uid: ME, name: 'account name', email: 'me@huh.app', isAdmin: false }
    : null);
  const { server } = createCallServer({
    env: { NODE_ENV: 'test', LIVEKIT_URL: 'wss://x.invalid', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's'.repeat(32) },
    ledger,
    tokenVerifier,
    firebaseAdminBridge: bridge
  });
  const url = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
  const post = async (path, body) => {
    const res = await fetch(`${url}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  return { bridge, ledger, server, post };
}

test('a uid that is not a plain uid is refused before it decides where a write lands', async () => {
  for (const bad of ['a/b', '../users/x', 'a b', 'a\tb', '']) {
    assert.equal(isPlainUid(bad), false, `${JSON.stringify(bad)} must be refused`);
  }
  assert.equal(isPlainUid('AbC_-123'), true);

  const s = await boot();
  try {
    const res = await s.post('/api/friends/requests', { targetUid: `../${THEM}` });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, 'INVALID_FRIEND_TARGET');
    assert.equal(s.bridge.writes.length, 0, 'nothing is written for a refused target');

    const accept = await s.post('/api/friends/accept', { targetUid: `x/${THEM}` });
    assert.equal(accept.status, 400);
    assert.equal(s.bridge.writes.length, 0);
  } finally {
    s.server.close();
  }
});

test('a repeat request after acceptance is a no-op, not a walk back to pending', async () => {
  const s = await boot({
    seed: {
      [`users/${ME}/friends/${THEM}`]: { name: 'هم', country: 'السعودية', status: 'ACCEPTED' },
      [`users/${THEM}/friends/${ME}`]: { name: 'أنا', country: 'مصر', status: 'ACCEPTED' }
    }
  });
  try {
    const res = await s.post('/api/friends/requests', { targetUid: THEM });
    assert.equal(res.status, 200);
    assert.equal(res.json.duplicate, true);
    assert.equal(res.json.status, 'ACCEPTED');
    assert.equal(s.bridge.writes.length, 0, 'the accepted friendship is left alone');
    assert.equal(s.bridge.docs.get(`users/${ME}/friends/${THEM}`).status, 'ACCEPTED');
    assert.equal(s.bridge.docs.get(`users/${THEM}/friends/${ME}`).status, 'ACCEPTED');
  } finally {
    s.server.close();
  }
});

test('accepting a pending request marks both copies, and the other copy carries my profile identity', async () => {
  const s = await boot({
    seed: {
      [`users/${ME}/friends/${THEM}`]: { name: 'هم', country: 'السعودية', status: 'PENDING_INCOMING' },
      [`users/${THEM}/friends/${ME}`]: { name: 'اسم مزيف', country: 'مزيف', status: 'PENDING_OUTGOING' }
    }
  });
  try {
    const res = await s.post('/api/friends/accept', { targetUid: THEM });
    assert.equal(res.status, 200);
    assert.equal(s.bridge.docs.get(`users/${ME}/friends/${THEM}`).status, 'ACCEPTED');
    const theirs = s.bridge.docs.get(`users/${THEM}/friends/${ME}`);
    assert.equal(theirs.status, 'ACCEPTED');
    assert.equal(theirs.name, 'أنا', 'the accepted copy carries the profile name, not the stored guess');
    assert.equal(theirs.country, 'مصر');
  } finally {
    s.server.close();
  }
});

test('a block placed while the request was pending stops the acceptance', async () => {
  const s = await boot({
    seed: {
      [`users/${ME}/friends/${THEM}`]: { name: 'هم', country: 'السعودية', status: 'PENDING_INCOMING' },
      [`users/${THEM}/friends/${ME}`]: { name: 'أنا', country: 'مصر', status: 'PENDING_OUTGOING' }
    },
    blocked: [THEM]
  });
  try {
    const res = await s.post('/api/friends/accept', { targetUid: THEM });
    assert.equal(res.status, 403);
    assert.equal(res.json.error, 'FRIEND_REQUEST_BLOCKED');
    assert.equal(s.bridge.writes.length, 0);
  } finally {
    s.server.close();
  }
});

test('there is nothing to accept unless the request is pending', async () => {
  const s = await boot();
  try {
    const res = await s.post('/api/friends/accept', { targetUid: THEM });
    assert.equal(res.status, 409);
    assert.equal(res.json.error, 'FRIEND_REQUEST_NOT_FOUND');
    assert.equal(s.bridge.writes.length, 0);
  } finally {
    s.server.close();
  }
});

test('remove deletes both copies, which is what declining and unfriending both mean', async () => {
  const s = await boot({
    seed: {
      [`users/${ME}/friends/${THEM}`]: { name: 'هم', country: 'السعودية', status: 'PENDING_INCOMING' },
      [`users/${THEM}/friends/${ME}`]: { name: 'أنا', country: 'مصر', status: 'PENDING_OUTGOING' }
    }
  });
  try {
    const res = await s.post('/api/friends/remove', { targetUid: THEM });
    assert.equal(res.status, 200);
    assert.equal(res.json.removed, true);
    assert.equal(s.bridge.docs.has(`users/${ME}/friends/${THEM}`), false);
    assert.equal(s.bridge.docs.has(`users/${THEM}/friends/${ME}`), false);
  } finally {
    s.server.close();
  }
});

test('block writes the block document and marks both copies', async () => {
  const s = await boot({
    seed: {
      [`users/${ME}/friends/${THEM}`]: { name: 'هم', country: 'السعودية', status: 'ACCEPTED' },
      [`users/${THEM}/friends/${ME}`]: { name: 'أنا', country: 'مصر', status: 'ACCEPTED' }
    }
  });
  try {
    const res = await s.post('/api/friends/block', { targetUid: THEM });
    assert.equal(res.status, 200);
    assert.ok(s.bridge.docs.has(`users/${ME}/blocks/${THEM}`), 'the block document exists');
    assert.equal(s.bridge.docs.get(`users/${ME}/friends/${THEM}`).status, 'BLOCKED');
    assert.equal(s.bridge.docs.get(`users/${THEM}/friends/${ME}`).status, 'BLOCKED');
  } finally {
    s.server.close();
  }
});

test('the rules let a client write nothing on a friends document except the preview line', () => {
  // No emulator in this suite: the shape of the rule is checked at the source, and the emulator
  // suite carries the behavioural cases (the owner's preview write allowed; a status flip, a
  // client-chosen timestamp and the other party's copy refused).
  const rules = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
  const start = rules.indexOf('match /friends/{friendId}');
  assert.ok(start > 0, 'the friends rule exists');
  const rest = rules.slice(start);
  const block = rest.slice(0, rest.indexOf('\n      }'));
  assert.match(block, /allow list:/, 'reads stay');
  assert.match(block, /allow get:/, 'reads stay');
  assert.doesNotMatch(block, /allow create, delete: if isAuthenticated/, 'no client create or delete');
  // isStaff() since the staff split: the predicate names the three platform roles and no longer
  // admits AGENCY_MANAGER. The rule's shape is what this asserts; the name is the one it defines.
  assert.match(block, /allow create, delete: if isStaff\(\)/, 'create and delete stay staff-only');
  assert.doesNotMatch(block, /allow write:/, 'no blanket write');
  // The one client write: the preview line, on the owner's own copy, with the server's clock.
  assert.match(block, /allow update: if isStaff\(\)/, 'staff keep the whole document');
  assert.match(block, /isOwner\(userId\)/, 'the owner branch is scoped to their own copy');
  assert.match(block, /hasOnly\(\['lastMessage', 'updatedAt'\]\)/, 'the owner writes those two fields and nothing else');
  assert.match(block, /request\.resource\.data\.updatedAt == request\.time/, 'and the time is the server\'s');
});
