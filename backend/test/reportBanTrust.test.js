// Ten distinct reporters inside seven days bans an account and the devices it has been seen on, and
// an appeal is the only way back. The count is only an abuse signal if the ten are people the account
// actually met, so a filing counts toward the threshold only when its reporter
//   - has an account older than the minimum, and
//   - has actually interacted with the target: a chat, or a call the server saw both of them in.
// A filing that meets neither is still stored and still queued for a moderator - a genuine report
// from a stranger is worth reading - and it bans nobody. These tests hold both halves: the report is
// always filed, and only the qualified filing moves the threshold.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { chatIdFor, createReportRelationshipProbe, evaluateReportTrust, resolveReportTrustPolicy } from '../src/reportTrust.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const OLD = 3 * DAY_MS;

let seq = 0;
const uid = (p) => `${p}_${process.pid}_${Date.now().toString(36)}_${++seq}`;

/**
 * A server with the real report route and the real ledger. The Firestore bridge is a set of document
 * paths that exist, so a chat can be given or withheld per test, and the call engine is the real one.
 */
async function boot({ env: extraEnv = {} } = {}) {
  const ledger = new MemoryLedgerStore({ env: {} });
  await ledger.init();
  const tokens = new Map();
  const docSet = new Set();
  const bridge = {
    getDocument: async ({ path }) => (docSet.has(path) ? { exists: true, fields: {} } : { exists: false, fields: {} }),
    setDocument: async () => ({ ok: true }),
    deleteDocument: async () => ({ ok: true }),
    disableAndRevokeUser: async () => ({ ok: true })
  };
  const { server, callEngine } = createCallServer({
    env: {
      LIVEKIT_URL: 'wss://livekit.test.invalid',
      LIVEKIT_API_KEY: 'lk_key',
      LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
      ...extraEnv
    },
    ledger,
    tokenVerifier: async (token) => tokens.get(token) || null,
    firebaseAdminBridge: bridge
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  /** A signed-in account with an age: OLD means its row was created days ago, 60_000 means a minute. */
  const account = async ({ ageMs = OLD, name = 'user' } = {}) => {
    const id = uid(name);
    const token = `tok_${id}`;
    tokens.set(token, { uid: id, name: id, isAdmin: false });
    ledger._ensureUserSync({ uid: id });
    ledger.users.get(id).createdAtMs = Date.now() - ageMs;
    return { uid: id, token };
  };

  const report = async ({ token, body }) => {
    const res = await fetch(`${baseUrl}/api/reports`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body)
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };

  /** A call the server saw both participants in, seeded in the engine the probe reads. */
  const connectedCall = (a, b) => {
    const callId = `call_${uid('c')}`;
    callEngine.calls.set(callId, {
      callId,
      callerId: a,
      calleeId: b,
      acceptedAt: Date.now() - 60_000,
      firstObservedAtByUid: { [a]: Date.now() - 59_000, [b]: Date.now() - 58_000 },
      connectedDurationSeconds: 42
    });
    return callId;
  };

  return {
    ledger,
    account,
    report,
    connectedCall,
    // Register a Firestore document once the accounts exist, which is when a chat id is known.
    addDoc: (path) => docSet.add(path),
    close: () => new Promise((r) => server.close(r))
  };
}

test('ten unrelated accounts created today do not ban anyone, and every report is still filed', async () => {
  const srv = await boot();
  try {
    const target = await srv.account({ name: 'target' });
    for (let i = 0; i < 10; i += 1) {
      const reporter = await srv.account({ ageMs: 60_000, name: 'throwaway' });
      const res = await srv.report({ token: reporter.token, body: { targetUserId: target.uid, reason: 'abuse' } });
      assert.equal(res.status, 201, 'a stranger can still report in one tap');
      assert.equal(res.json.report.countsTowardBan, false);
      assert.equal(res.json.report.trustEvidence, 'NEW_ACCOUNT', 'and the row says why it did not count');
    }
    assert.equal(srv.ledger.users.get(target.uid).status, 'ACTIVE', 'ten throwaway accounts ban nobody');
    assert.equal(srv.ledger.moderationReports.size, 10, 'all ten reports are in the queue');
    assert.equal(await srv.ledger.countDistinctReportersAgainst({ targetUid: target.uid, sinceMs: 0 }), 0);
  } finally {
    await srv.close();
  }
});

test('ten old accounts that never met the target do not ban either', async () => {
  const srv = await boot();
  try {
    const target = await srv.account({ name: 'target' });
    for (let i = 0; i < 10; i += 1) {
      const reporter = await srv.account({ name: 'stranger' });
      const res = await srv.report({ token: reporter.token, body: { targetUserId: target.uid, reason: 'abuse' } });
      assert.equal(res.status, 201);
      assert.equal(res.json.report.countsTowardBan, false);
      assert.equal(res.json.report.trustEvidence, 'NO_RELATIONSHIP');
    }
    assert.equal(srv.ledger.users.get(target.uid).status, 'ACTIVE', 'an old account is not a relationship');
    assert.equal(srv.ledger.moderationReports.size, 10);
  } finally {
    await srv.close();
  }
});

test('ten people the target actually had a call with do ban it', async () => {
  const srv = await boot();
  try {
    const target = await srv.account({ name: 'target' });
    await srv.ledger.recordDeviceForUser({ uid: target.uid, deviceId: 'device-target' });
    for (let i = 0; i < 10; i += 1) {
      const reporter = await srv.account({ name: 'partner' });
      srv.connectedCall(reporter.uid, target.uid);
      const res = await srv.report({ token: reporter.token, body: { targetUserId: target.uid, reason: 'abuse' } });
      assert.equal(res.status, 201);
      assert.equal(res.json.report.countsTowardBan, true, 'a call the server saw both of them in is a relationship');
      assert.equal(res.json.report.trustEvidence, 'CALL');
    }
    assert.equal(srv.ledger.users.get(target.uid).status, 'BANNED', 'the tenth real partner reaches the threshold');
    assert.equal(await srv.ledger.isDeviceBanned({ uid: target.uid, deviceId: 'device-target' }), true, 'and the device is marked');
  } finally {
    await srv.close();
  }
});

test('a report from inside the chat counts in one tap, and ten of them ban', async () => {
  const srv = await boot();
  try {
    const target = await srv.account({ name: 'target' });
    // The route verifies the message exists inside the chat before it accepts the reference. Without
    // that document the reference is refused, which is the other half of the rule: the chat evidence
    // has to be a chat that exists.
    const unreferenced = await srv.account({ name: 'chatpartner' });
    const refused = await srv.report({
      token: unreferenced.token,
      body: { targetUserId: target.uid, reason: 'harassment', chatId: chatIdFor(unreferenced.uid, target.uid), messageId: 'm0' }
    });
    assert.equal(refused.status, 404);
    assert.equal(refused.json.error, 'REPORT_MESSAGE_NOT_FOUND');
    assert.equal(srv.ledger.moderationReports.size, 0, 'a refused reference files nothing at all');

    for (let i = 0; i < 10; i += 1) {
      const reporter = await srv.account({ name: 'chatpartner' });
      const chatId = chatIdFor(reporter.uid, target.uid);
      srv.addDoc(`private_chats/${chatId}`);
      srv.addDoc(`private_chats/${chatId}/messages/m${i}`);
      const filed = await srv.report({
        token: reporter.token,
        body: { targetUserId: target.uid, reason: 'harassment', chatId, messageId: `m${i}` }
      });
      assert.equal(filed.status, 201);
      assert.equal(filed.json.report.countsTowardBan, true, 'a report from inside the chat counts without asking anything else');
      assert.equal(filed.json.report.trustEvidence, 'CHAT');
    }
    assert.equal(srv.ledger.users.get(target.uid).status, 'BANNED', 'ten people it actually spoke to reach the threshold');
  } finally {
    await srv.close();
  }
});

test('a chat document alone is enough without a message reference', async () => {
  const srv = await boot();
  try {
    const target = await srv.account({ name: 'target' });
    const reporter = await srv.account({ name: 'chatpartner' });
    srv.addDoc(`private_chats/${chatIdFor(reporter.uid, target.uid)}`);
    const res = await srv.report({ token: reporter.token, body: { targetUserId: target.uid, reason: 'abuse' } });
    assert.equal(res.status, 201);
    assert.equal(res.json.report.countsTowardBan, true);
    assert.equal(res.json.report.trustEvidence, 'CHAT');
  } finally {
    await srv.close();
  }
});

test('a new account that really did share a call still does not count', async () => {
  const srv = await boot();
  try {
    const target = await srv.account({ name: 'target' });
    const reporter = await srv.account({ ageMs: 60_000, name: 'fresh' });
    srv.connectedCall(reporter.uid, target.uid);
    const res = await srv.report({ token: reporter.token, body: { targetUserId: target.uid, reason: 'abuse' } });
    assert.equal(res.status, 201);
    assert.equal(res.json.report.countsTowardBan, false, 'the relationship alone is not enough');
    assert.equal(res.json.report.trustEvidence, 'NEW_ACCOUNT');
  } finally {
    await srv.close();
  }
});

test('the account-age rule is a knob, and the relationship rule holds when it is off', async () => {
  const srv = await boot({ env: { REPORT_BAN_MIN_REPORTER_ACCOUNT_AGE_HOURS: '0' } });
  try {
    const target = await srv.account({ name: 'target' });
    const stranger = await srv.account({ ageMs: 60_000, name: 'stranger' });
    const unrelated = await srv.report({ token: stranger.token, body: { targetUserId: target.uid, reason: 'abuse' } });
    assert.equal(unrelated.status, 201);
    assert.equal(unrelated.json.report.countsTowardBan, false, 'with no age rule the relationship still decides');
    assert.equal(unrelated.json.report.trustEvidence, 'NO_RELATIONSHIP');

    const partner = await srv.account({ ageMs: 60_000, name: 'partner' });
    srv.connectedCall(partner.uid, target.uid);
    const related = await srv.report({ token: partner.token, body: { targetUserId: target.uid, reason: 'abuse' } });
    assert.equal(related.json.report.countsTowardBan, true, 'and a real partner counts immediately');
    assert.equal(related.json.report.trustEvidence, 'CALL');
  } finally {
    await srv.close();
  }
});

test('the store counts nothing a caller did not allow', async () => {
  const store = new MemoryLedgerStore({ env: {} });
  await store.init();
  const target = uid('target');
  await store.ensureUser({ uid: target, displayName: target });
  for (let i = 0; i < 10; i += 1) {
    // No countsTowardBan: the default is false, so a caller that has not established a relationship
    // cannot reach a ban by forgetting the argument.
    await store.createModerationReport({ reportType: 'USER_PROFILE', targetUserId: target, reporterUid: uid('r'), reason: 'abuse' });
  }
  assert.equal(store.users.get(target).status, 'ACTIVE', 'ten unqualified filings ban nobody');
  assert.equal(await store.countDistinctReportersAgainst({ targetUid: target, sinceMs: 0 }), 0);
});

test('the trust verdict covers the cases the route relies on', async () => {
  const ledger = new MemoryLedgerStore({ env: {} });
  await ledger.init();
  const old = uid('old');
  await ledger.ensureUser({ uid: old, displayName: old });
  ledger.users.get(old).createdAtMs = Date.now() - OLD;
  const fresh = uid('fresh');
  await ledger.ensureUser({ uid: fresh, displayName: fresh });

  assert.deepEqual(
    await evaluateReportTrust({ activeLedger: ledger, reporterUid: old, targetUid: '' }),
    { countsTowardBan: false, evidence: 'NO_TARGET' }
  );
  assert.deepEqual(
    await evaluateReportTrust({ activeLedger: ledger, reporterUid: old, targetUid: old }),
    { countsTowardBan: false, evidence: 'SELF_REPORT' }
  );
  assert.deepEqual(
    await evaluateReportTrust({ activeLedger: ledger, reporterUid: fresh, targetUid: uid('x') }),
    { countsTowardBan: false, evidence: 'NEW_ACCOUNT' }
  );
  assert.deepEqual(
    await evaluateReportTrust({ activeLedger: ledger, reporterUid: old, targetUid: uid('x'), probe: async () => ({ related: false }) }),
    { countsTowardBan: false, evidence: 'NO_RELATIONSHIP' }
  );
  assert.deepEqual(
    await evaluateReportTrust({ activeLedger: ledger, reporterUid: old, targetUid: uid('x'), messageVerified: true }),
    { countsTowardBan: true, evidence: 'CHAT' }
  );
  assert.deepEqual(
    await evaluateReportTrust({ activeLedger: ledger, reporterUid: old, targetUid: uid('x'), probe: async () => ({ related: true, evidence: 'CALL' }) }),
    { countsTowardBan: true, evidence: 'CALL' }
  );
  // A probe that throws is not evidence of a relationship.
  assert.deepEqual(
    await evaluateReportTrust({ activeLedger: ledger, reporterUid: old, targetUid: uid('x'), probe: async () => { throw new Error('bridge down'); } }),
    { countsTowardBan: false, evidence: 'NO_RELATIONSHIP' }
  );
});

test('the probe reads a chat document and a call the server saw both people in', async () => {
  const reporter = 'u_reporter';
  const target = 'u_target';
  const calls = new Map();
  const probe = createReportRelationshipProbe({
    adminBridge: { getDocument: async ({ path }) => ({ exists: path === `private_chats/${chatIdFor(reporter, target)}` }) },
    getCallEngine: () => ({ calls })
  });
  assert.deepEqual(await probe({ reporterUid: reporter, targetUid: target }), { related: true, evidence: 'CHAT' });
  assert.deepEqual(await probe({ reporterUid: reporter, targetUid: 'u_stranger' }), { related: false, evidence: null });
  assert.deepEqual(await probe({ reporterUid: reporter, targetUid: reporter }), { related: false, evidence: null });

  // No chat, a call that was dialled and never answered: not a meeting.
  const noChat = createReportRelationshipProbe({ adminBridge: { getDocument: async () => ({ exists: false }) }, getCallEngine: () => ({ calls }) });
  calls.set('c1', { callId: 'c1', callerId: reporter, calleeId: target, acceptedAt: Date.now(), firstObservedAtByUid: {} });
  assert.deepEqual(await noChat({ reporterUid: reporter, targetUid: target }), { related: false, evidence: null });

  // The same call once the server has seen both of them in the room.
  calls.get('c1').firstObservedAtByUid = { [reporter]: 1, [target]: 2 };
  assert.deepEqual(await noChat({ reporterUid: reporter, targetUid: target }), { related: true, evidence: 'CALL' });

  // A bridge that cannot answer does not invent a relationship.
  const broken = createReportRelationshipProbe({
    adminBridge: { getDocument: async () => { throw new Error('down'); } },
    getCallEngine: () => null
  });
  assert.deepEqual(await broken({ reporterUid: reporter, targetUid: target }), { related: false, evidence: null });
});

test('the policy reads the knob and clamps it', () => {
  assert.equal(resolveReportTrustPolicy({}).minReporterAccountAgeMs, DAY_MS);
  assert.equal(resolveReportTrustPolicy({ REPORT_BAN_MIN_REPORTER_ACCOUNT_AGE_HOURS: '0' }).minReporterAccountAgeMs, 0);
  assert.equal(resolveReportTrustPolicy({ REPORT_BAN_MIN_REPORTER_ACCOUNT_AGE_HOURS: '6' }).minReporterAccountAgeMs, 6 * 60 * 60 * 1000);
  assert.equal(resolveReportTrustPolicy({ REPORT_BAN_MIN_REPORTER_ACCOUNT_AGE_HOURS: 'nonsense' }).minReporterAccountAgeMs, DAY_MS);
  assert.equal(resolveReportTrustPolicy({ REPORT_BAN_MIN_REPORTER_ACCOUNT_AGE_HOURS: '99999' }).minReporterAccountAgeMs, 30 * DAY_MS);
});

// The Postgres half, at the level this machine can prove: the statements the store issues. No server
// is installed here, so the DB-level run is the gated suite in CI; what these hold is that the count
// filters on the stored verdict and that the insert writes it.
test('postgres: the insert carries the verdict and only a counting filing runs the threshold', async () => {
  const { PostgresLedgerStore } = await import('../src/ledger/postgresLedgerStore.js');
  const row = {
    id: 'rep_1', report_type: 'USER_PROFILE', target_user_id: 'target_1', stream_id: null, chat_id: null,
    message_id: null, reporter_uid: 'r1', reason: 'abuse', details: '', status: 'PENDING_REVIEW',
    priority: 'NORMAL', low_trust: false, counts_toward_ban: false, trust_evidence: 'NEW_ACCOUNT',
    created_at: new Date(), reviewed_at: null, action_taken: null, reviewer_uid: null
  };
  const seen = [];
  const pool = {
    query: async (sql, params) => {
      seen.push({ sql, params });
      if (/SELECT count\(DISTINCT reporter_uid\)/.test(sql)) return { rows: [{ n: 3 }] };
      // RETURNING * echoes what was inserted, which is what the store reads back.
      if (/INSERT INTO moderation_reports/.test(sql)) {
        return { rows: [{ ...row, counts_toward_ban: params[11], trust_evidence: params[12] }], rowCount: 1 };
      }
      return { rows: [row], rowCount: 1 };
    }
  };
  const store = new PostgresLedgerStore({ pool, env: {} });
  const filed = await store.createModerationReport({
    reportType: 'USER_PROFILE', targetUserId: 'target_1', reporterUid: 'r1', reason: 'abuse',
    countsTowardBan: false, trustEvidence: 'NEW_ACCOUNT'
  });
  assert.equal(filed.countsTowardBan, false);
  assert.equal(filed.trustEvidence, 'NEW_ACCOUNT');
  const insert = seen.find((entry) => /INSERT INTO moderation_reports/.test(entry.sql));
  assert.match(insert.sql, /counts_toward_ban, trust_evidence\)/);
  assert.equal(insert.params[11], false, 'the verdict is written with the row');
  assert.equal(insert.params[12], 'NEW_ACCOUNT');
  assert.equal(seen.some((entry) => /SELECT count\(DISTINCT reporter_uid\)/.test(entry.sql)), false,
    'a filing that cannot count does not even ask for the count');

  seen.length = 0;
  await store.createModerationReport({
    reportType: 'USER_PROFILE', targetUserId: 'target_1', reporterUid: 'r2', reason: 'abuse', countsTowardBan: true
  });
  const counting = seen.find((entry) => /SELECT count\(DISTINCT reporter_uid\)/.test(entry.sql));
  assert.ok(counting, 'a counting filing runs the threshold');
  assert.match(counting.sql, /counts_toward_ban = TRUE/);
  assert.equal(seen.find((entry) => /INSERT INTO moderation_reports/.test(entry.sql)).params[11], true);
});

test('postgres: the reporter account age comes from the row, and no row is a new account', async () => {
  const { PostgresLedgerStore } = await import('../src/ledger/postgresLedgerStore.js');
  const nowMs = 1_800_000_000_000;
  const pool = {
    query: async (sql, params) => {
      if (/SELECT created_at FROM users/.test(sql)) {
        return { rows: params[0] === 'known' ? [{ created_at: new Date(nowMs - 2 * DAY_MS) }] : [] };
      }
      return { rows: [], rowCount: 0 };
    }
  };
  const store = new PostgresLedgerStore({ pool, env: {}, nowProvider: () => nowMs });
  assert.equal(await store.getReporterAccountAgeMs({ uid: 'known' }), 2 * DAY_MS);
  assert.equal(await store.getReporterAccountAgeMs({ uid: 'nobody' }), 0, 'no row is a brand-new account');
});
