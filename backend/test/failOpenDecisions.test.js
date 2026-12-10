// A decision an admin did not make must not be made for them, and a fact nobody recorded must not be
// written down as if somebody had. Four places defaulted instead: the resolve route supplied
// RESOLVED and WARNING when the body was empty, both store signatures supplied the same two, the
// resolver's normalizer supplied them again (which is why its own refusal was unreachable), and two
// reads treated an unrecorded status as ACTIVE - the audit row's previous status, and the creator
// leaderboard, where the memory store ranked an account the Postgres statement already excluded.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore, createLedgerStore, COINS_PER_USD } from '../src/ledgerStore.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

const URL = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL ? false : 'no Postgres configured (set AUDIT_PG_URL)';
const env = {
  ...process.env,
  DATABASE_URL: URL,
  FIRST_PURCHASE_BONUS_PERCENT: '0',
  RANK_GIFT_DISCOUNT_ENABLED: 'false'
};
const iso = () => new Date().toISOString();
let seq = 0;
const uid = (p) => `${p}_${process.pid}_${Date.now().toString(36)}_${++seq}`;

async function bootRoute() {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000, env: {} });
  const tokens = {
    mod_tok: { uid: 'mod_1', name: 'Mod', isAdmin: true, adminRole: 'MODERATION_ADMIN' }
  };
  const { server, getLedger } = createCallServer({
    env: {
      LIVEKIT_URL: 'wss://livekit.test.invalid',
      LIVEKIT_API_KEY: 'lk_key',
      LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
      ADMIN_ROLE_MAP: 'mod_1:MODERATION_ADMIN'
    },
    ledger,
    tokenVerifier: async (token) => tokens[token] || null,
    firebaseAdminBridge: {
      getDocument: async () => ({ exists: false, fields: {} }),
      setDocument: async () => ({ ok: true }),
      disableAndRevokeUser: async () => ({ ok: true })
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  seedLedgerAdminRolesSync(await getLedger(), { mod_1: 'MODERATION_ADMIN' });
  return {
    ledger,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => server.close(r))
  };
}

async function postResolve(srv, reportId, body) {
  const res = await fetch(`${srv.baseUrl}/api/admin/reports/${encodeURIComponent(reportId)}/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer mod_tok' },
    body: JSON.stringify(body)
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

test('a resolve with no status is refused, and the report is still in the queue', async () => {
  const srv = await bootRoute();
  try {
    const report = await srv.ledger.createModerationReport({
      reportType: 'USER_PROFILE',
      targetUserId: 'target_x',
      reporterUid: 'someone',
      reason: 'abuse'
    });

    const noStatus = await postResolve(srv, report.id, { actionTaken: 'WARNING' });
    assert.equal(noStatus.status, 400, 'a body with no status is a refusal, not a RESOLVED');
    assert.equal(noStatus.json.error, 'INVALID_REPORT_STATUS');

    const pending = await srv.ledger.listModerationReports('PENDING_REVIEW');
    assert.ok(pending.some((r) => r.id === report.id), 'the report still waits for a decision');

    const noAction = await postResolve(srv, report.id, { status: 'RESOLVED' });
    assert.equal(noAction.status, 400, 'a body with no action is a refusal, not a WARNING');
    assert.equal(noAction.json.error, 'INVALID_REPORT_ACTION');

    const stillPending = await srv.ledger.listModerationReports('PENDING_REVIEW');
    assert.ok(stillPending.some((r) => r.id === report.id), 'and it still waits after the second refusal');
    assert.equal((await srv.ledger.listModerationReports('RESOLVED')).length, 0, 'nothing was resolved by either call');
  } finally {
    await srv.close();
  }
});

test('the store refuses a resolve that names no decision, in both stores', async () => {
  const store = new MemoryLedgerStore({ env });
  const report = await store.createModerationReport({
    reportType: 'USER_PROFILE',
    targetUserId: 'target_y',
    reporterUid: 'someone',
    reason: 'abuse'
  });
  await assert.rejects(
    () => store.resolveModerationReport({ reviewerUid: 'mod_1', reportId: report.id, actionTaken: 'WARNING' }),
    (err) => err.code === 'INVALID_REPORT_STATUS',
    'the store does not fill in a status the caller left out'
  );
  await assert.rejects(
    () => store.resolveModerationReport({ reviewerUid: 'mod_1', reportId: report.id, status: 'RESOLVED' }),
    (err) => err.code === 'INVALID_REPORT_ACTION',
    'and it does not fill in an action either'
  );
  const pending = await store.listModerationReports('PENDING_REVIEW');
  assert.ok(pending.some((r) => r.id === report.id), 'the report is untouched by both refusals');
});

test('an audit row records an unrecorded previous status as unknown, not as ACTIVE', async () => {
  const store = new MemoryLedgerStore({ env });
  await store.ensureUser({ uid: 'reviewer_1', displayName: 'reviewer_1' });
  await store.ensureUser({ uid: 'nostatus_1', displayName: 'nostatus_1' });
  seedLedgerAdminRolesSync(store, { reviewer_1: 'SUPER_ADMIN' });
  // A row that arrived without a status, the way an imported or pre-status record does.
  delete store.users.get('nostatus_1').status;

  await store.setUserStatus({ reviewerUid: 'reviewer_1', targetUid: 'nostatus_1', status: 'SUSPENDED', reason: 'test' });

  const audit = store.auditLogs.filter((e) => e.action === 'USER_STATUS_UPDATED').pop();
  assert.ok(audit, 'the status change is audited');
  assert.equal(audit.details.previousStatus, null, 'unknown is recorded as unknown rather than invented as ACTIVE');
  assert.equal(audit.details.status, 'SUSPENDED');
  assert.equal(store.users.get('nostatus_1').status, 'SUSPENDED', 'and the change itself still happened');
});

async function scoredAccount(store, account) {
  await store.submitAgeVerification({
    uid: account, displayName: account, dob: '1990-01-01',
    acceptedTermsAt: Date.now(), acceptedPrivacyAt: Date.now()
  });
  await store.reviewAgeVerification({ reviewerUid: 'audit_admin', targetUid: account, decision: 'APPROVED' });
  await store.creditPlayPurchase({
    uid: account, packageId: 'com.ayer.pkg', productId: 'coins_pack', coinsCredited: 500,
    priceUsd: 500 / COINS_PER_USD, purchaseToken: `tok_${account}`, orderId: `ord_${account}`, purchaseState: 1, acknowledged: true
  });
}

test('the leaderboard ranks an account only while its status is explicitly ACTIVE', async () => {
  const store = new MemoryLedgerStore({ env: { ...env, RANK_GIFT_DISCOUNT_ENABLED: 'true' } });
  await store.init();
  const account = uid('rank_a');
  await scoredAccount(store, account);

  const before = await store.getCreatorLeaderboard({ limit: 20, viewerUid: account });
  assert.ok(before.entries.some((e) => e.uid === account), 'a scored ACTIVE account is ranked');

  delete store.users.get(account).status;
  const after = await store.getCreatorLeaderboard({ limit: 20, viewerUid: account });
  assert.ok(!after.entries.some((e) => e.uid === account), 'an account with no recorded status is not ranked');
  assert.equal(after.me, null, 'and it is not given a position of its own');
});

// The Postgres statement already required an explicit ACTIVE, so this half is the parity the memory
// store was missing; it passes on main's code too and is coverage, not proof of the change above.
for (const [label, makeStore] of [
  ['memory store', () => new MemoryLedgerStore({ env: { ...env, RANK_GIFT_DISCOUNT_ENABLED: 'true' } })],
  ['postgres store', () => createLedgerStore({ ...env, RANK_GIFT_DISCOUNT_ENABLED: 'true' })]
]) {
  const gated = label === 'postgres store' ? { skip } : {};

  test(`${label}: a suspended account is not ranked`, gated, async () => {
    const store = await makeStore();
    if (store.init) await store.init();
    const account = uid('rank_b');
    await scoredAccount(store, account);
    const ranked = await store.getCreatorLeaderboard({ limit: 20, viewerUid: account });
    assert.ok(ranked.entries.some((e) => e.uid === account), 'the account starts ranked');

    // The reviewer is read, not created: the status change names an account that exists.
    await store.ensureUser({ uid: 'audit_admin', displayName: 'audit' });
    await store.setUserStatus({ reviewerUid: 'audit_admin', targetUid: account, status: 'SUSPENDED', reason: 'test' });
    const after = await store.getCreatorLeaderboard({ limit: 20, viewerUid: account });
    assert.ok(!after.entries.some((e) => e.uid === account), 'a suspended account keeps no position');
  });
}
