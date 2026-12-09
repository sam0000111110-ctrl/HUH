// The daily report cap exists to stop one account burying the moderation queue. It must never reach
// the paths that are not one person choosing to file: the emergency stream stop (a viewer who has
// filed twenty reports still has to be able to stop a broadcast), the automated moderation block
// (the record of what the platform itself saw, written inside a catch that swallows failures), and a
// child-safety report (the sixth one is the one that must still be heard).
//
// So the cap lives in the report route and nowhere else. The store keeps the dedupe, which is about
// the same report twice, not about how many a person may file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { decodeAdminCursor, nextAdminCursor } from '../src/adminPaging.js';

// Pinned as a value rather than imported, so this file tests the rule's behaviour and not a mirror
// of the constant.
const REPORTS_PER_DAY = 20;

const mk = () => new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000, env: {} });

const file = (ledger, extra = {}) => ledger.createModerationReport({
  reportType: 'USER_PROFILE',
  reporterUid: 'reporter_1',
  reason: 'abuse',
  ...extra
});

test('the same report twice returns the first one instead of a second queue entry', async () => {
  const ledger = mk();
  const first = await file(ledger, { targetUserId: 'target_1', chatId: 'c1', messageId: 'm1' });
  const again = await file(ledger, { targetUserId: 'target_1', chatId: 'c1', messageId: 'm1' });
  assert.equal(again.id, first.id);
  assert.equal(again.duplicate, true);
  assert.equal(ledger.moderationReports.size, 1, 'one row, not two');
});

test('a different message is a different report', async () => {
  const ledger = mk();
  const first = await file(ledger, { targetUserId: 'target_1', chatId: 'c1', messageId: 'm1' });
  const second = await file(ledger, { targetUserId: 'target_1', chatId: 'c1', messageId: 'm2' });
  assert.notEqual(second.id, first.id);
  assert.equal(ledger.moderationReports.size, 2);
});

test('the store files the 21st ordinary report of the day; the cap belongs to the route', async () => {
  const ledger = mk();
  for (let i = 0; i < REPORTS_PER_DAY + 1; i += 1) {
    const report = await file(ledger, { targetUserId: `target_${i}` });
    assert.ok(report.id, `report ${i + 1} was filed`);
  }
  const counts = await ledger.countReporterReportsToday({ reporterUid: 'reporter_1' });
  assert.equal(counts.normal, REPORTS_PER_DAY + 1, 'the count the route reads');
  assert.equal(counts.urgent, 0);
});

test('an automated moderation report is never capped', async () => {
  const ledger = mk();
  // The platform's own reports: volume tracks what was seen in the room, not what a person chose.
  for (let i = 0; i < 25; i += 1) {
    const report = await ledger.createModerationReport({
      reportType: 'AUTO_MODERATION_BLOCK',
      targetUserId: `target_${i}`,
      streamId: `s${i}`,
      reporterUid: 'system_moderation',
      reason: 'رصد آلي لمخالفة (VIOLENCE)',
      details: `sampleId=smp${i}`
    });
    assert.ok(report.id, `automated report ${i + 1} was recorded`);
  }
});

test('an emergency stream stop is never blocked by the spam cap', async () => {
  const ledger = mk();
  for (let i = 0; i < REPORTS_PER_DAY; i += 1) {
    await file(ledger, { targetUserId: `target_${i}` });
  }
  // The same viewer who just hit the cap hits the stop: the report insert must not throw here,
  // because the handler aborts and the broadcast is never ended.
  const stop = await ledger.createModerationReport({
    reportType: 'EMERGENCY_STREAM_STOP',
    targetUserId: 'host_1',
    streamId: 's_live',
    reporterUid: 'reporter_1',
    reason: 'إيقاف طارئ لحماية السلامة (+18)',
    details: 'EMERGENCY_STOP_TRIGGERED'
  });
  assert.ok(stop.id);
  assert.equal(stop.status, 'PENDING_REVIEW');
});

test('urgent reports are never capped', async () => {
  const ledger = mk();
  for (let i = 0; i < REPORTS_PER_DAY; i += 1) {
    await file(ledger, { targetUserId: `target_${i}` });
  }
  for (let i = 0; i < 8; i += 1) {
    const urgent = await file(ledger, {
      reportType: 'CHILD_SAFETY',
      reason: 'CHILD_SAFETY',
      targetUserId: `urgent_${i}`
    });
    assert.equal(urgent.priority, 'URGENT', `urgent report ${i + 1} was filed`);
  }
  const counts = await ledger.countReporterReportsToday({ reporterUid: 'reporter_1' });
  assert.equal(counts.urgent, 8, 'urgent reports are counted separately for triage');
  assert.equal(counts.normal, REPORTS_PER_DAY, 'and they do not eat the ordinary allowance');
});

async function startTestServer(env = {}, { documents = null } = {}) {
  const tokens = { 'u:reporter_1': { uid: 'reporter_1', name: 'Reporter', email: 'r@huh.app', isAdmin: false } };
  const firebaseAdminBridge = documents
    ? {
        getDocument: async ({ path }) => (documents[path]
          ? { configured: true, exists: true, fields: documents[path] }
          : { configured: true, exists: false, fields: {} }),
        setDocument: async () => ({ configured: true, ok: true })
      }
    : undefined;
  const { server, getLedger } = createCallServer({
    env,
    firebaseAdminBridge,
    tokenVerifier: async (token) => tokens[token] || null
  });
  const baseUrl = await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
  });
  return { baseUrl, getLedger, close: () => new Promise((r) => server.close(r)) };
}

async function post(baseUrl, token, body) {
  const res = await fetch(`${baseUrl}/api/reports`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body)
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

test('the report route refuses the 21st ordinary report of the day, and says when it resets', async () => {
  const srv = await startTestServer({ RATE_LIMIT_REPORTS_PER_MINUTE: '500' });
  try {
    for (let i = 0; i < REPORTS_PER_DAY; i += 1) {
      const res = await post(srv.baseUrl, 'u:reporter_1', { reportType: 'USER_PROFILE', targetUserId: `target_${i}`, reason: 'abuse' });
      assert.equal(res.status, 201, `report ${i + 1} accepted`);
    }
    const over = await post(srv.baseUrl, 'u:reporter_1', { reportType: 'USER_PROFILE', targetUserId: 'one_too_many', reason: 'abuse' });
    assert.equal(over.status, 429);
    assert.equal(over.json.error, 'REPORT_DAILY_CAP');
    assert.equal(typeof over.json.details.nextAvailableAtMs, 'number');
  } finally {
    await srv.close();
  }
});

test('a child-safety report is filed after the ordinary cap is spent, and marked low-trust', async () => {
  const srv = await startTestServer({ RATE_LIMIT_REPORTS_PER_MINUTE: '500' });
  try {
    for (let i = 0; i < REPORTS_PER_DAY; i += 1) {
      await post(srv.baseUrl, 'u:reporter_1', { reportType: 'USER_PROFILE', targetUserId: `target_${i}`, reason: 'abuse' });
    }
    for (let i = 0; i < 6; i += 1) {
      const urgent = await post(srv.baseUrl, 'u:reporter_1', { reportType: 'CHILD_SAFETY', targetUserId: `urgent_${i}`, reason: 'CHILD_SAFETY' });
      // Filed either way. From the sixth distinct urgent target in an hour the route answers 202
      // (queued) instead of 201, which is still a filing, never a refusal.
      assert.ok([201, 202].includes(urgent.status), `child-safety report ${i + 1} accepted, got ${urgent.status}`);
      assert.equal(urgent.json.report.priority, 'URGENT');
      assert.equal(urgent.json.report.lowTrust, true, 'filed, and ordered below a first report');
    }
    // The allowance is spent, so an ordinary report is still refused: the urgent lane did not
    // reset it, and the count did include the urgent filings.
    const over = await post(srv.baseUrl, 'u:reporter_1', { reportType: 'USER_PROFILE', targetUserId: 'again', reason: 'abuse' });
    assert.equal(over.status, 429);
    assert.equal(over.json.error, 'REPORT_DAILY_CAP');
  } finally {
    await srv.close();
  }
});

test('a type and a reason that disagree are filed as urgent and marked low-trust, never refused', async () => {
  const srv = await startTestServer({ RATE_LIMIT_REPORTS_PER_MINUTE: '500' });
  try {
    for (let i = 0; i < REPORTS_PER_DAY; i += 1) {
      await post(srv.baseUrl, 'u:reporter_1', { reportType: 'USER_PROFILE', targetUserId: `target_${i}`, reason: 'abuse' });
    }
    // The client controls both strings, so it cannot buy an uncounted lane with one of them.
    const claiming = await post(srv.baseUrl, 'u:reporter_1', { reportType: 'CHILD_SAFETY', targetUserId: 'x1', reason: 'spam' });
    assert.equal(claiming.status, 201);
    assert.equal(claiming.json.report.priority, 'URGENT', 'urgent for filing');
    assert.equal(claiming.json.report.lowTrust, true, 'low-trust for ordering');
    // The other way round: the reason says safety, the type says profile. Same treatment.
    const reasonOnly = await post(srv.baseUrl, 'u:reporter_1', { reportType: 'USER_PROFILE', targetUserId: 'x2', reason: 'CHILD_SAFETY' });
    assert.equal(reasonOnly.status, 201);
    assert.equal(reasonOnly.json.report.lowTrust, true);
  } finally {
    await srv.close();
  }
});

test('a flood of reports hits the per-minute limit, whatever the type', async () => {
  const srv = await startTestServer({ RATE_LIMIT_REPORTS_PER_MINUTE: '3' });
  try {
    for (let i = 0; i < 3; i += 1) {
      const ok = await post(srv.baseUrl, 'u:reporter_1', { reportType: 'CHILD_SAFETY', targetUserId: `flood_${i}`, reason: 'CHILD_SAFETY' });
      assert.equal(ok.status, 201, `report ${i + 1} inside the per-minute limit`);
    }
    const flood = await post(srv.baseUrl, 'u:reporter_1', { reportType: 'CHILD_SAFETY', targetUserId: 'flood_over', reason: 'CHILD_SAFETY' });
    assert.equal(flood.status, 429);
    assert.equal(flood.json.error, 'REPORT_RATE_LIMITED');
  } finally {
    await srv.close();
  }
});

test('the queue lists low-trust reports first, and paging across that band keeps every row once', async () => {
  let now = 1_760_000_000_000;
  const ledger = new MemoryLedgerStore({ nowProvider: () => now, env: {} });
  const oldest = await file(ledger, { targetUserId: 't_a' });
  now += 1000;
  // A safety report filed by an account that had spent its allowance: still filed, ordered first.
  const lowTrust = await ledger.createModerationReport({
    reportType: 'CHILD_SAFETY', reporterUid: 'reporter_1', reason: 'CHILD_SAFETY',
    targetUserId: 't_b', lowTrust: true
  });
  now += 1000;
  const newest = await file(ledger, { targetUserId: 't_c' });

  const seen = [];
  let cursor = null;
  for (let i = 0; i < 6; i += 1) {
    const page = await ledger.listModerationReports('PENDING_REVIEW', { limit: 1, cursor });
    if (!page.length) break;
    seen.push(...page.map((r) => r.id));
    const encoded = nextAdminCursor(page, {
      limit: 1, tsOf: (r) => r.createdAtMs, idOf: (r) => r.id, tierOf: (r) => (r.lowTrust ? 0 : 1)
    });
    // The route decodes the cursor before the store sees it, and the decoded cursor carries the band.
    cursor = encoded ? decodeAdminCursor(encoded) : null;
    if (!cursor) break;
  }
  assert.deepEqual(seen, [lowTrust.id, newest.id, oldest.id], 'low-trust first, then newest first');
  assert.equal(new Set(seen).size, 3, 'each report appears exactly once across the pages');
});

test('an urgent report about a sixth different person in an hour is filed and queued, not refused', async () => {
  const srv = await startTestServer({ RATE_LIMIT_REPORTS_PER_MINUTE: '500' });
  try {
    for (let i = 0; i < 5; i += 1) {
      const filed = await post(srv.baseUrl, 'u:reporter_1', { reportType: 'CHILD_SAFETY', targetUserId: `urgent_${i}`, reason: 'CHILD_SAFETY' });
      assert.equal(filed.status, 201, `urgent report ${i + 1} filed`);
      assert.equal(filed.json.queued, undefined);
    }
    const sixth = await post(srv.baseUrl, 'u:reporter_1', { reportType: 'CHILD_SAFETY', targetUserId: 'urgent_six', reason: 'CHILD_SAFETY' });
    // Filed, not refused: the urgent lane never refuses. Queued, so a moderator sees the shape of it.
    assert.equal(sixth.status, 202);
    assert.equal(sixth.json.queued, true);
    assert.equal(sixth.json.reason, 'URGENT_REPORT_QUEUED');
    assert.ok(sixth.json.report.id, 'the report is still on the queue');
    assert.equal(sixth.json.report.priority, 'URGENT');
    assert.equal(sixth.json.report.lowTrust, true);
  } finally {
    await srv.close();
  }
});

test('a report cannot be minted from invented ids', async () => {
  const srv = await startTestServer({ RATE_LIMIT_REPORTS_PER_MINUTE: '500' }, {
    documents: { 'private_chats/reporter_1_target_1/messages/m_real': { senderId: 'target_1', text: 'hi' } }
  });
  try {
    // A message id that is not in the chat: without this check, every invented pair was a new row
    // the dedupe could not collapse.
    const invented = await post(srv.baseUrl, 'u:reporter_1', {
      reportType: 'USER_PROFILE', targetUserId: 'target_1',
      chatId: 'reporter_1_target_1', messageId: 'm_invented', reason: 'abuse'
    });
    assert.equal(invented.status, 404);
    assert.equal(invented.json.error, 'REPORT_MESSAGE_NOT_FOUND');

    // A chat id that is not this reporter and this target: refused before any lookup.
    const someoneElse = await post(srv.baseUrl, 'u:reporter_1', {
      reportType: 'USER_PROFILE', targetUserId: 'target_1',
      chatId: 'reporter_1_someone_else', messageId: 'm_real', reason: 'abuse'
    });
    assert.equal(someoneElse.status, 400);
    assert.equal(someoneElse.json.error, 'REPORT_REFERENCE_INVALID');

    // The real reference still goes through.
    const real = await post(srv.baseUrl, 'u:reporter_1', {
      reportType: 'USER_PROFILE', targetUserId: 'target_1',
      chatId: 'reporter_1_target_1', messageId: 'm_real', reason: 'abuse'
    });
    assert.equal(real.status, 201);
  } finally {
    await srv.close();
  }});
