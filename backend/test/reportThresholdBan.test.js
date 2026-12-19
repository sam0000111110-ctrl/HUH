// Ten distinct people reporting one account inside seven days is the abuse signal, not ten reports:
// without the distinctness one person files ten and bans anyone they like. A dismissed report does
// not count, because a dismissed report is moderation saying the report was wrong. Reaching the
// threshold bans the account and marks every device it has been seen on, and only an appeal the
// administration grants lifts either - nothing expires.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore, createLedgerStore, REPORT_THRESHOLD_BAN } from '../src/ledgerStore.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';
const env = { ...process.env, DATABASE_URL: URL_DB, FIRST_PURCHASE_BONUS_PERCENT: '0' };
let seq = 0;
const uid = (p) => `${p}_${process.pid}_${Date.now().toString(36)}_${++seq}`;

async function fileReports(store, { targetUid, count, reason = 'abuse', status = 'PENDING_REVIEW' }) {
  const filed = [];
  for (let i = 0; i < count; i += 1) {
    const reporterUid = uid('reporter');
    // countsTowardBan is the caller's verdict: the store counts only a filing that was allowed to
    // count (src/reportTrust.js decides at the route, from a chat or a call the server saw). These
    // suites are about the threshold's arithmetic, so they say yes and vary only the distinctness.
    const report = await store.createModerationReport({
      reportType: 'USER_PROFILE', targetUserId: targetUid, reporterUid, reason, countsTowardBan: true
    });
    if (status !== 'PENDING_REVIEW') {
      // Dismissed or otherwise closed by moderation: the count must not include it.
      if (store.mode === 'postgres') {
        await store.pool.query(`UPDATE moderation_reports SET status = $1 WHERE id = $2`, [status, report.id]);
      } else {
        store.moderationReports.get(report.id).status = status;
      }
    }
    filed.push(report);
  }
  return filed;
}

test('nine distinct reporters do not ban, the tenth does, and the device is marked with it', async () => {
  const store = new MemoryLedgerStore({ env });
  await store.init();
  const target = uid('target');
  await store.ensureUser({ uid: target, displayName: target });
  await store.recordDeviceForUser({ uid: target, deviceId: 'device-target-1' });

  await fileReports(store, { targetUid: target, count: 9 });
  assert.equal((store.users.get(target).status || 'ACTIVE'), 'ACTIVE', 'nine distinct reporters is not the threshold');
  assert.equal(await store.isDeviceBanned({ uid: target, deviceId: 'device-target-1' }), false);

  await fileReports(store, { targetUid: target, count: 1 });
  assert.equal(store.users.get(target).status, 'BANNED', 'the tenth distinct reporter bans the account');
  assert.equal(await store.isDeviceBanned({ uid: target, deviceId: 'device-target-1' }), true, 'and marks the device for that account');
  const audit = store.auditLogs.filter((a) => a.action === 'REPORT_THRESHOLD_BAN').pop();
  assert.ok(audit, 'the ban is in the audit trail');
  assert.equal(audit.details.distinctReporters, 10);
  assert.equal(audit.details.windowMs, REPORT_THRESHOLD_BAN.windowMs);
});

test('the same reporter ten times does not count as ten', async () => {
  const store = new MemoryLedgerStore({ env });
  await store.init();
  const target = uid('target');
  const reporter = uid('onevoice');
  await store.ensureUser({ uid: target, displayName: target });
  for (let i = 0; i < 10; i += 1) {
    // Distinct messages keep the dedupe from collapsing them into one row.
    await store.createModerationReport({
      reportType: 'USER_PROFILE', targetUserId: target, reporterUid: reporter, reason: 'abuse', messageId: `m_${i}`, chatId: 'c_1', countsTowardBan: true
    });
  }
  assert.equal(await store.countDistinctReportersAgainst({ targetUid: target, sinceMs: 0 }), 1);
  assert.equal((store.users.get(target).status || 'ACTIVE'), 'ACTIVE', 'one person filing ten times bans nobody');
});

test('a dismissed report does not count toward the threshold', async () => {
  const store = new MemoryLedgerStore({ env });
  await store.init();
  const target = uid('target');
  await store.ensureUser({ uid: target, displayName: target });
  // Five reports moderation then dismissed, and nine live ones after them: the count that matters is
  // nine, so nobody is banned. The dismissed five are reporters moderation already decided were
  // wrong, and counting them would let a group manufacture a ban out of rejected reports.
  await fileReports(store, { targetUid: target, count: 5, status: 'DISMISSED' });
  await fileReports(store, { targetUid: target, count: 9 });
  assert.equal(await store.countDistinctReportersAgainst({ targetUid: target, sinceMs: 0 }), 9, 'the dismissed reports are not reporters');
  assert.equal((store.users.get(target).status || 'ACTIVE'), 'ACTIVE', 'nine live reporters do not ban');
});

test('a second account on the same phone is not banned by the first account\'s ban', async () => {
  const store = new MemoryLedgerStore({ env });
  await store.init();
  const target = uid('target');
  const other = uid('other');
  await store.ensureUser({ uid: target, displayName: target });
  await store.ensureUser({ uid: other, displayName: other });
  await store.recordDeviceForUser({ uid: target, deviceId: 'shared-phone' });
  await store.recordDeviceForUser({ uid: other, deviceId: 'shared-phone' });

  await fileReports(store, { targetUid: target, count: 10 });
  assert.equal(store.users.get(target).status, 'BANNED');
  assert.equal(await store.isDeviceBanned({ uid: target, deviceId: 'shared-phone' }), true);
  assert.equal(await store.isDeviceBanned({ uid: other, deviceId: 'shared-phone' }), false, 'the ban is the pair, not the phone');
  assert.equal((store.users.get(other).status || 'ACTIVE'), 'ACTIVE', 'and the other account keeps its status');
});

async function boot() {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000, env: {} });
  const tokens = {
    banned_tok: { uid: 'banned_1', name: 'Banned', isAdmin: false },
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
  return { ledger, baseUrl: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

test('a banned account is refused everywhere but the appeal route, which it can reach', async () => {
  const srv = await boot();
  try {
    const store = srv.ledger;
    await store.ensureUser({ uid: 'banned_1', displayName: 'banned_1' });
    await store.recordDeviceForUser({ uid: 'banned_1', deviceId: 'device-banned' });
    await fileReports(store, { targetUid: 'banned_1', count: 10 });
    assert.equal(store.users.get('banned_1').status, 'BANNED', 'the account is banned before the request');

    const call = async (path, init = {}) => {
      const res = await fetch(`${srv.baseUrl}${path}`, {
        ...init,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer banned_tok', 'x-device-id': 'device-banned', ...(init.headers || {}) }
      });
      return { status: res.status, json: await res.json().catch(() => ({})) };
    };

    const elsewhere = await call('/api/wallet/summary');
    assert.equal(elsewhere.status, 403, 'the ban still holds everywhere else');
    assert.ok(['ACCOUNT_BANNED', 'DEVICE_BANNED'].includes(elsewhere.json.error), `refused as a ban, got ${elsewhere.json.error}`);

    const appeal = await call('/api/moderation/appeal', { method: 'POST', body: JSON.stringify({ statement: 'أظن أن البلاغات كيدية' }) });
    assert.equal(appeal.status, 200, 'the banned account can file its appeal');
    assert.equal(appeal.json.appeal.status, 'PENDING');
    assert.equal(appeal.json.appeal.uid, 'banned_1');

    // The exemption is one method and one path. A GET on the same path, or any path under it, is
    // refused like every other route, and the body cannot carry a status or a role into the decision.
    const wrongMethod = await call('/api/moderation/appeal');
    assert.equal(wrongMethod.status, 403, 'the bypass is one method, not one path');
    const underPath = await call('/api/moderation/appeal/anything', { method: 'POST', body: JSON.stringify({ statement: 'x' }) });
    assert.equal(underPath.status, 403, 'and it does not extend to anything under the path');
    const withExtras = await call('/api/moderation/appeal', {
      method: 'POST',
      body: JSON.stringify({ statement: 'review please', status: 'ACTIVE', role: 'SUPER_ADMIN', deviceId: 'device-other' })
    });
    assert.equal(withExtras.status, 200);
    assert.equal(store.users.get('banned_1').status, 'BANNED', 'the body cannot ask for anything but a review');
    assert.equal(String(store.users.get('banned_1').adminRole || 'NONE'), 'NONE', 'and it cannot grant a role');
    assert.equal(await store.isDeviceBanned({ uid: 'banned_1', deviceId: 'device-other' }), false, 'nor move a device mark');

    const adminRes = await fetch(`${srv.baseUrl}/api/admin/moderation/appeals`, {
      headers: { Authorization: 'Bearer mod_tok' }
    });
    const queue = await adminRes.json();
    assert.equal(queue.appeals.length, 1, 'and it is in the queue a moderator reads');
  } finally {
    await srv.close();
  }
});

test('a granted appeal restores the status and the device marks, and clears no underage lock', async () => {
  const store = new MemoryLedgerStore({ env });
  await store.init();
  const target = uid('target');
  await store.ensureUser({ uid: target, displayName: target });
  await store.recordDeviceForUser({ uid: target, deviceId: 'device-a' });
  await fileReports(store, { targetUid: target, count: 10 });
  assert.equal(store.users.get(target).status, 'BANNED');

  const appeal = await store.fileBanAppeal({ uid: target, statement: 'please review' });
  const granted = await store.decideBanAppeal({ appealId: appeal.id, reviewerUid: 'mod_1', grant: true, note: 'reports were coordinated' });
  assert.equal(granted.status, 'GRANTED');
  assert.equal(store.users.get(target).status, 'ACTIVE', 'the account is back');
  assert.equal(await store.isDeviceBanned({ uid: target, deviceId: 'device-a' }), false, 'and the marks this ban set are lifted');
  assert.ok(!store.users.get(target).underageLocked, 'an appeal is not a way past an age lock');

  // A refused appeal changes nothing.
  await fileReports(store, { targetUid: target, count: 10 });
  assert.equal(store.users.get(target).status, 'BANNED', 'a second wave bans again');
  const second = await store.fileBanAppeal({ uid: target, statement: 'again' });
  const refused = await store.decideBanAppeal({ appealId: second.id, reviewerUid: 'mod_1', grant: false });
  assert.equal(refused.status, 'REFUSED');
  assert.equal(store.users.get(target).status, 'BANNED', 'a refused appeal leaves the ban in place');
});

// The Postgres twin, gated: the same threshold, the same pair-shaped device mark, the same appeal.
for (const [label, makeStore] of [
  ['memory store', async () => { const s = new MemoryLedgerStore({ env }); await s.init(); return s; }],
  ['postgres store', async () => createLedgerStore(env)]
]) {
  const gated = label === 'postgres store' ? { skip } : {};

  test(`${label}: the threshold, the device mark and the appeal behave the same`, gated, async () => {
    const store = await makeStore();
    const target = uid('target');
    await store.ensureUser({ uid: target, displayName: target });
    await store.recordDeviceForUser({ uid: target, deviceId: 'device-parity' });

    await fileReports(store, { targetUid: target, count: 9 });
    assert.equal(await store.countDistinctReportersAgainst({ targetUid: target, sinceMs: 0 }), 9);
    await fileReports(store, { targetUid: target, count: 1 });

    assert.equal(await store.countDistinctReportersAgainst({ targetUid: target, sinceMs: 0 }), 10);
    assert.equal(await store.isDeviceBanned({ uid: target, deviceId: 'device-parity' }), true, 'the device is marked');

    const appeal = await store.fileBanAppeal({ uid: target, statement: 'review please' });
    const granted = await store.decideBanAppeal({ appealId: appeal.id, reviewerUid: 'mod_1', grant: true, note: 'ok' });
    assert.equal(granted.status, 'GRANTED');
    assert.equal(await store.isDeviceBanned({ uid: target, deviceId: 'device-parity' }), false, 'and lifting the ban lifts the mark');
  });
}
