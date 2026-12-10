// The underage lock lives in the ledger, and the Firestore rule reads a mirror of it on the user
// document. The rule fails closed, so a mirror that never landed refuses a legitimate applicant:
// the write is retried inline, then a durable flag on the row lands it on the account's next
// authenticated request. This covers the mirror, the flag, and the retry.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';

const env = {
  LIVEKIT_URL: 'wss://test.livekit.local',
  LIVEKIT_API_KEY: 'lk_test_key',
  LIVEKIT_API_SECRET: 'lk-test',
  FIRST_PURCHASE_BONUS_PERCENT: '0',
  RANK_GIFT_DISCOUNT_ENABLED: 'false'
};

const tokens = {
  minor_tok: { uid: 'minor_1', name: 'Minor', email: 'm@huh.app', isAdmin: false }
};

function fakeFirestore({ failWrites = false } = {}) {
  const store = new Map();
  const writes = [];
  return {
    store,
    writes,
    setFailWrites(value) { this.fail = value; },
    fail: failWrites,
    async setDocument({ path, fields = {}, merge = true } = {}) {
      if (this.fail) throw new Error('firestore write failed (500)');
      writes.push({ path, fields });
      const existing = merge ? { ...(store.get(path) || {}) } : {};
      store.set(path, { ...existing, ...fields });
      return { configured: true, ok: true };
    },
    async disableAndRevokeUser() { return { configured: true, ok: true }; },
    async deleteUser() { return { configured: true, ok: true, deleted: true }; },
    async deleteDocumentFields() { return { configured: true, ok: true, existed: true, cleared: [] }; }
  };
}

async function startServer({ bridge = fakeFirestore(), databaseUrl = null, ageVerificationProvider = null } = {}) {
  const { server, getLedger } = createCallServer({
    env: databaseUrl ? { ...env, DATABASE_URL: databaseUrl } : env,
    tokenVerifier: async (token) => tokens[token] || null,
    firebaseAdminBridge: bridge,
    ageVerificationProvider
  });
  const ledger = await getLedger();
  await ledger.ensureUser({ uid: 'minor_1', displayName: 'Minor', email: 'm@huh.app' });
  const baseUrl = await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
  });
  return { baseUrl, ledger, bridge, close: () => new Promise((r) => server.close(r)) };
}

async function api(baseUrl, path, { method = 'GET', token = null, body = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

function underageSubmission() {
  const now = Date.now();
  return {
    displayName: 'Minor',
    email: 'm@huh.app',
    dob: '2012-01-01',
    acceptedTermsAt: now,
    acceptedPrivacyAt: now
  };
}

test('a submission under 18 mirrors the lock onto the user document the rules read', async () => {
  const srv = await startServer();
  try {
    const submitted = await api(srv.baseUrl, '/api/age-verification/submit', {
      method: 'POST', token: 'minor_tok', body: underageSubmission()
    });
    assert.equal(submitted.status, 403, JSON.stringify(submitted.json));
    const doc = srv.bridge.store.get('users/minor_1');
    assert.ok(doc, 'the mirror wrote the user document');
    assert.equal(doc.underageLocked, true, 'and it says the account is locked');
    assert.equal(doc.underageLockedReason, 'UNDERAGE_SUBMISSION');
    const state = await srv.ledger.getUserGateState('minor_1');
    assert.equal(state.user.underageLocked, true);
    assert.equal(state.user.underageLockPendingMs, null, 'nothing is owed after a write that landed');
  } finally {
    await srv.close();
  }
});

test('a mirror write that fails leaves a durable flag, and the next authenticated request lands it', async () => {
  const bridge = fakeFirestore({ failWrites: true });
  const srv = await startServer({ bridge });
  try {
    const submitted = await api(srv.baseUrl, '/api/age-verification/submit', {
      method: 'POST', token: 'minor_tok', body: underageSubmission()
    });
    assert.equal(submitted.status, 403, JSON.stringify(submitted.json));
    const owed = await srv.ledger.getUserGateState('minor_1');
    assert.equal(owed.user.underageLocked, true, 'the ledger has the lock');
    assert.ok(owed.user.underageLockPendingMs > 0, 'and the row says the mirror still owes the write');

    // The bridge recovers. The account's own next request lands the mirror without anyone retrying
    // by hand, which is what bounds the window in which a legitimate applicant is refused.
    bridge.fail = false;
    // A money route reads the gate fresh from the ledger rather than from the cached profile, which
    // is where the flag lives. The route's own answer does not matter here: what this asserts is the
    // mirror landing on the account's next request.
    await api(srv.baseUrl, '/api/wallet/daily-bonus', { method: 'POST', token: 'minor_tok', body: {} });
    const doc = bridge.store.get('users/minor_1');
    assert.ok(doc, 'the retry wrote the mirror');
    assert.equal(doc.underageLocked, true);
    const settled = await srv.ledger.getUserGateState('minor_1');
    assert.equal(settled.user.underageLockPendingMs, null, 'and the flag is cleared');
  } finally {
    await srv.close();
  }
});

// The store that ships. Without this the file passes while the two UPDATEs and the _mapUser read of
// underage_lock_pending_ms are never executed: the memory store is what a server built without
// DATABASE_URL gets, and that is what CI would otherwise run here.
test('the Postgres store marks, reads back and clears the pending flag', {
  skip: (process.env.AUDIT_PG_URL || process.env.DATABASE_URL) ? false : 'no Postgres configured (set AUDIT_PG_URL)'
}, async () => {
  const { createLedgerStore } = await import('../src/ledgerStore.js');
  const url = process.env.AUDIT_PG_URL || process.env.DATABASE_URL;
  const store = await createLedgerStore({ ...process.env, DATABASE_URL: url, NODE_ENV: 'test' });
  const uid = `pg_uwlock_${process.pid}_${Date.now().toString(36)}`;
  await store.ensureUser({ uid, displayName: uid });

  const marked = await store.markUnderageLockPending({ uid, atMs: 1_700_000_000_000 });
  assert.equal(marked.underageLockPendingMs, 1_700_000_000_000);
  const read = await store.getUserGateStateReadOnly(uid);
  assert.equal(read.user.underageLockPendingMs, 1_700_000_000_000, '_mapUser reads the column back');

  await store.clearUnderageLockPending({ uid });
  const cleared = await store.getUserGateStateReadOnly(uid);
  assert.equal(cleared.user.underageLockPendingMs, null, 'and a clear lands as null, not as zero');
});

test('the Postgres store carries the mirror end to end: a failed write leaves the flag, the next request lands it', {
  skip: (process.env.AUDIT_PG_URL || process.env.DATABASE_URL) ? false : 'no Postgres configured (set AUDIT_PG_URL)'
}, async () => {
  const url = process.env.AUDIT_PG_URL || process.env.DATABASE_URL;
  const bridge = fakeFirestore({ failWrites: true });
  const srv = await startServer({ bridge, databaseUrl: url });
  const uid = `pg_mirror_${process.pid}_${Date.now().toString(36)}`;
  tokens['pg_minor_tok'] = { uid, name: uid, email: `${uid}@huh.app`, isAdmin: false };
  try {
    await srv.ledger.ensureUser({ uid, displayName: uid, email: `${uid}@huh.app` });
    const submitted = await api(srv.baseUrl, '/api/age-verification/submit', {
      method: 'POST', token: 'pg_minor_tok', body: { ...underageSubmission(), email: `${uid}@huh.app` }
    });
    assert.equal(submitted.status, 403, JSON.stringify(submitted.json));
    const owed = await srv.ledger.getUserGateState(uid);
    assert.equal(owed.user.underageLocked, true, 'the ledger locked the account');
    assert.ok(owed.user.underageLockPendingMs > 0, 'and the Postgres row says the mirror owes a write');

    bridge.fail = false;
    await api(srv.baseUrl, '/api/wallet/daily-bonus', { method: 'POST', token: 'pg_minor_tok', body: {} });
    const doc = bridge.store.get(`users/${uid}`);
    assert.ok(doc, 'the retry wrote the mirror');
    assert.equal(doc.underageLocked, true);
    const settled = await srv.ledger.getUserGateState(uid);
    assert.equal(settled.user.underageLockPendingMs, null, 'and the Postgres flag is cleared');
  } finally {
    delete tokens['pg_minor_tok'];
    await srv.close();
  }
});

// The residual: a user document that predates the field was refused by the age rule and nothing
// ever gave it one - the pending flag is set only by a failed mirror write, so the gate retry never
// runs for an account that was never locked. The submit route now mirrors the ledger's answer
// before it responds, which is the only write that reaches such a document.
test('a user document that predates the field gets it on the first submission', async () => {
  const srv = await startServer();
  const uid = 'adult_pre_existing';
  tokens.adult_tok = { uid, name: 'Adult', email: 'adult@huh.app', isAdmin: false };
  try {
    await srv.ledger.ensureUser({ uid, displayName: 'Adult', email: 'adult@huh.app' });
    // The shape the finding named: a document that exists and simply has no field. It is seeded here
    // rather than left absent, because merge semantics make the write the same either way and the
    // document this repairs is one that already exists.
    await srv.bridge.setDocument({ path: `users/${uid}`, fields: { uid, displayName: 'Adult' }, merge: true });
    const before = srv.bridge.store.get(`users/${uid}`);
    assert.ok(before, 'the document exists');
    assert.equal('underageLocked' in before, false, 'and carries no underageLocked at all');
    const submitted = await api(srv.baseUrl, '/api/age-verification/submit', {
      method: 'POST', token: 'adult_tok',
      body: { ...underageSubmission(), email: 'adult@huh.app', dob: '1990-01-01' }
    });
    assert.equal(submitted.status, 201, JSON.stringify(submitted.json));
    const doc = srv.bridge.store.get(`users/${uid}`);
    assert.ok(doc, 'the submission wrote the document');
    assert.equal(doc.underageLocked, false, 'and it says, in so many words, that this account is not locked');
  } finally {
    delete tokens.adult_tok;
    await srv.close();
  }
});

// The lock is cleared in phase 1, before the provider is called, and that order is deliberate: a
// provider outage must not leave the account locked out with nothing able to unlock it. The cost of
// that order is that a provider throw leaves the ledger unlocked and the document still locked, so
// the failure has to carry the clear to the document too. This pins both halves.
test('a provider that throws after the clear answers 503 and mirrors the clear', async () => {
  const provider = { async verify() { throw new Error('idv upstream 502'); } };
  const srv = await startServer({ ageVerificationProvider: provider });
  try {
    const locked = await api(srv.baseUrl, '/api/age-verification/submit', {
      method: 'POST', token: 'minor_tok', body: underageSubmission()
    });
    assert.equal(locked.status, 403, JSON.stringify(locked.json));
    assert.equal(srv.bridge.store.get('users/minor_1').underageLocked, true);

    const now = Date.now();
    const failed = await api(srv.baseUrl, '/api/age-verification/submit', {
      method: 'POST',
      token: 'minor_tok',
      body: { displayName: 'Minor', email: 'm@huh.app', dob: '1995-05-12', acceptedTermsAt: now, acceptedPrivacyAt: now }
    });
    assert.equal(failed.status, 503, JSON.stringify(failed.json));
    assert.equal(failed.json.error, 'AGE_VERIFICATION_UNAVAILABLE', 'the app can tell this apart from "you are underage"');
    // The provider's own words are the operator's, not the client's: the refusal carries no detail
    // and nothing of the upstream message reaches the response.
    assert.deepEqual(failed.json.details, {}, 'the 503 carries no detail');
    assert.equal(JSON.stringify(failed.json).includes('idv upstream 502'), false, 'and none of the provider text');

    const gate = await srv.ledger.getUserGateState('minor_1');
    assert.equal(gate.user.underageLocked, false, 'the clear stays, so the person can retry');
    const doc = srv.bridge.store.get('users/minor_1');
    assert.equal(doc.underageLocked, false, 'and the document the rules read hears about it');
  } finally {
    await srv.close();
  }
});
