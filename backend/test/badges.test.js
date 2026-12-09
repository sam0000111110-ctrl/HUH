import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import {
  MemoryLedgerStore,
  validateBadgeLevels,
  computeBadgeLevel,
  badgeProgress,
  DEFAULT_BADGE_LEVELS,
  MAX_BROADCAST_SESSION_SECONDS
} from '../src/ledgerStore.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

function startTestServer() {
  const env = {
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_' + '1'.repeat(20),
    ADMIN_UIDS: 'admin_1'
  };
  const tokenVerifier = async (token) => {
    if (token.startsWith('u:')) {
      const uid = token.slice(2);
      return { uid, name: uid, email: `${uid}@example.com`, isAdmin: uid === 'admin_1' };
    }
    return null;
  };
  const ledger = new MemoryLedgerStore({});
  seedLedgerAdminRolesSync(ledger, { admin_1: 'SUPER_ADMIN' });
  // The gate reads the admin role from the ledger; a token claim is only a mirror of it.
  seedLedgerAdminRolesSync(ledger, { admin_1: 'SUPER_ADMIN' });
  const { server, getLedger, realtimeEngine } = createCallServer({ env, ledger, tokenVerifier });
  // The room closer is a real LiveKit call and this env points at a host that does not exist, so
  // without a stub every end answers "the room may still be live" and the assertions here would be
  // measuring a dead fetch instead of the end.
  realtimeEngine.roomCloser = async () => ({ ok: true });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        getLedger,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

async function api(baseUrl, method, path, token, body = null) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

async function approveAdult(ledger, uid) {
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

test('badge helpers: level computation requires both thresholds', () => {
  const levels = [
    { level: 1, nameAr: 'أ', nameEn: 'A', minBroadcastSeconds: 100, minTotalViews: 10 },
    { level: 2, nameAr: 'ب', nameEn: 'B', minBroadcastSeconds: 200, minTotalViews: 20 }
  ];
  assert.equal(computeBadgeLevel({ totalBroadcastSeconds: 0, totalViews: 0 }, levels), 0);
  assert.equal(computeBadgeLevel({ totalBroadcastSeconds: 99, totalViews: 1000 }, levels), 0, 'hours not met');
  assert.equal(computeBadgeLevel({ totalBroadcastSeconds: 1000, totalViews: 9 }, levels), 0, 'views not met');
  assert.equal(computeBadgeLevel({ totalBroadcastSeconds: 100, totalViews: 10 }, levels), 1);
  assert.equal(computeBadgeLevel({ totalBroadcastSeconds: 500, totalViews: 50 }, levels), 2);
  const progress = badgeProgress({ totalBroadcastSeconds: 150, totalViews: 15 }, levels);
  assert.equal(progress.currentLevel, 1);
  assert.equal(progress.nextBadge.level, 2);
  assert.equal(badgeProgress({ totalBroadcastSeconds: 500, totalViews: 50 }, levels).nextBadge, null);
  assert.ok(DEFAULT_BADGE_LEVELS.length >= 5, 'sensible seeded defaults');
});

test('badge helpers: config validation rejects bad input', () => {
  assert.throws(() => validateBadgeLevels([]), (err) => err.code === 'INVALID_BADGE_LEVELS');
  assert.throws(() => validateBadgeLevels(null), (err) => err.code === 'INVALID_BADGE_LEVELS');
  assert.throws(
    () => validateBadgeLevels([
      { level: 1, nameAr: 'أ', minBroadcastSeconds: 0, minTotalViews: 0 },
      { level: 1, nameAr: 'ب', minBroadcastSeconds: 0, minTotalViews: 0 }
    ]),
    (err) => err.code === 'INVALID_BADGE_LEVELS',
    'duplicate levels'
  );
  assert.throws(
    () => validateBadgeLevels([
      { level: 1, nameAr: 'أ', minBroadcastSeconds: 100, minTotalViews: 10 },
      { level: 2, nameAr: 'ب', minBroadcastSeconds: 50, minTotalViews: 10 }
    ]),
    (err) => err.code === 'INVALID_BADGE_LEVELS',
    'decreasing thresholds'
  );
  assert.throws(
    () => validateBadgeLevels([{ level: 1, nameAr: '', minBroadcastSeconds: 0, minTotalViews: 0 }]),
    (err) => err.code === 'INVALID_BADGE_LEVELS',
    'empty name'
  );
  assert.throws(
    () => validateBadgeLevels([{ level: 1, nameAr: 'أ', minBroadcastSeconds: -5, minTotalViews: 0 }]),
    (err) => err.code === 'INVALID_BADGE_LEVELS',
    'negative threshold'
  );
  const ok = validateBadgeLevels([
    { level: 2, nameAr: 'ب', minBroadcastSeconds: 200, minTotalViews: 20 },
    { level: 1, nameAr: 'أ', minBroadcastSeconds: 100, minTotalViews: 10 }
  ]);
  assert.deepEqual(ok.map((l) => l.level), [1, 2], 'sorted by level');
});

test('memory store: session recording, accumulation, replay protection, clamps', async () => {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  await ledger.ensureUser({ uid: 'host_1' });

  const first = await ledger.recordBroadcastSession({
    streamId: 's1',
    hostUid: 'host_1',
    startedAtMs: 0,
    endedAtMs: 5 * 3600 * 1000 + 1000, // 5h + 1s
    totalJoins: 150,
    peakViewers: 40
  });
  assert.equal(first.duplicate, false);
  assert.equal(first.stats.totalViews, 150);
  assert.ok(first.stats.totalBroadcastSeconds >= 18000);
  assert.equal(first.stats.currentLevel, 1, 'crossed level 1 (5h, 100 views)');
  assert.deepEqual(first.levelUp, { fromLevel: 0, toLevel: 1 });

  const replay = await ledger.recordBroadcastSession({
    streamId: 's1',
    hostUid: 'host_1',
    startedAtMs: 0,
    endedAtMs: 5 * 3600 * 1000 + 1000,
    totalJoins: 150,
    peakViewers: 40
  });
  assert.equal(replay.duplicate, true, 'same streamId never double-counted');
  assert.equal(replay.stats.totalViews, 150, 'totals unchanged on replay');

  const capped = await ledger.recordBroadcastSession({
    streamId: 's2',
    hostUid: 'host_1',
    startedAtMs: 0,
    endedAtMs: 72 * 3600 * 1000, // 72h single session
    totalJoins: 0
  });
  assert.equal(
    capped.session.durationSeconds,
    MAX_BROADCAST_SESSION_SECONDS,
    'single session duration capped at 12h'
  );

  const backwards = await ledger.recordBroadcastSession({
    streamId: 's3',
    hostUid: 'host_1',
    startedAtMs: 5000,
    endedAtMs: 1000,
    totalJoins: -50
  });
  assert.equal(backwards.session.durationSeconds, 0, 'negative duration clamped to 0');
  assert.equal(backwards.session.totalJoins, 0, 'negative joins clamped to 0');
});

test('http: badge config public, me progress, admin users phone filter, permissions', async () => {
  const srv = await startTestServer();
  try {
    const ledger = await srv.getLedger();
    await ledger.ensureUser({ uid: 'host_1', displayName: 'Host' });
    await ledger.ensureUser({ uid: 'viewer_1' });
    await approveAdult(ledger, 'host_1');
    await approveAdult(ledger, 'viewer_1');

    // public config
    const cfg = await api(srv.baseUrl, 'GET', '/api/badges/config', 'u:viewer_1');
    assert.equal(cfg.status, 200);
    assert.ok(cfg.json.levels.length >= 5);

    // me: zero state
    const me0 = await api(srv.baseUrl, 'GET', '/api/badges/me', 'u:host_1');
    assert.equal(me0.status, 200);
    assert.equal(me0.json.currentLevel, 0);
    assert.equal(me0.json.nextBadge.level, 1);

    // phone sync via auth/sync
    const sync = await api(srv.baseUrl, 'POST', '/api/auth/sync', 'u:host_1', {
      displayName: 'Host',
      email: 'h@huh.app',
      phoneNumber: '+20 100-555-0134'
    });
    assert.equal(sync.status, 200);

    // non-admin blocked from admin endpoints (phone PII protection)
    const forbiddenUsers = await api(srv.baseUrl, 'GET', '/api/admin/badges/users', 'u:viewer_1');
    assert.equal(forbiddenUsers.status, 403);
    const forbiddenPut = await api(srv.baseUrl, 'PUT', '/api/admin/badges/levels', 'u:viewer_1', { levels: [] });
    assert.equal(forbiddenPut.status, 403);

    // admin sees only phone-registered users
    const users = await api(srv.baseUrl, 'GET', '/api/admin/badges/users', 'u:admin_1');
    assert.equal(users.status, 200);
    assert.equal(users.json.users.length, 1, 'only the phone-registered host is listed');
    assert.equal(users.json.users[0].uid, 'host_1');
    assert.equal(users.json.users[0].phoneNumber, '+201005550134', 'phone sanitized to digits/+');

    // invalid config rejected
    const badPut = await api(srv.baseUrl, 'PUT', '/api/admin/badges/levels', 'u:admin_1', {
      levels: [
        { level: 1, nameAr: 'أ', minBroadcastSeconds: 100, minTotalViews: 10 },
        { level: 2, nameAr: 'ب', minBroadcastSeconds: 50, minTotalViews: 10 }
      ]
    });
    assert.equal(badPut.status, 400);

    // valid config: level 1 reachable with 0 hours and 2 views
    const goodPut = await api(srv.baseUrl, 'PUT', '/api/admin/badges/levels', 'u:admin_1', {
      levels: [
        { level: 1, nameAr: 'بداية', nameEn: 'Start', minBroadcastSeconds: 0, minTotalViews: 2 },
        { level: 2, nameAr: 'متقدم', nameEn: 'Next', minBroadcastSeconds: 3600, minTotalViews: 10 }
      ]
    });
    assert.equal(goodPut.status, 200);
    assert.equal(goodPut.json.levels.length, 2);

    // broadcast lifecycle: 2 viewers join, host ends -> stats + level 1
    const created = await api(srv.baseUrl, 'POST', '/api/streams', 'u:host_1', { title: 'test' });
    assert.equal(created.status, 201);
    const streamId = created.json.stream.id;
    const join1 = await api(srv.baseUrl, 'POST', `/api/streams/${streamId}/join`, 'u:viewer_1');
    assert.equal(join1.status, 200);
    const ended = await api(srv.baseUrl, 'POST', `/api/streams/${streamId}/end`, 'u:host_1');
    assert.equal(ended.status, 200);

    const me1 = await api(srv.baseUrl, 'GET', '/api/badges/me', 'u:host_1');
    assert.equal(me1.status, 200);
    assert.equal(me1.json.stats.totalViews, 1, 'one non-host join counted');
    assert.equal(me1.json.currentLevel, 0, 'needs 2 views for level 1');

    // second broadcast pushes to 2 views -> level 1
    const created2 = await api(srv.baseUrl, 'POST', '/api/streams', 'u:host_1', { title: 'test2' });
    const streamId2 = created2.json.stream.id;
    await api(srv.baseUrl, 'POST', `/api/streams/${streamId2}/join`, 'u:viewer_1');
    await api(srv.baseUrl, 'POST', `/api/streams/${streamId2}/end`, 'u:host_1');
    const me2 = await api(srv.baseUrl, 'GET', '/api/badges/me', 'u:host_1');
    assert.equal(me2.json.stats.totalViews, 2);
    assert.equal(me2.json.currentLevel, 1, 'level awarded from live broadcast');
    assert.equal(me2.json.currentBadge.nameAr, 'بداية');

    // double end never double counts (replay protection at engine level)
    await api(srv.baseUrl, 'POST', `/api/streams/${streamId2}/end`, 'u:host_1');
    const me3 = await api(srv.baseUrl, 'GET', '/api/badges/me', 'u:host_1');
    assert.equal(me3.json.stats.totalViews, 2, 're-ending an ended stream records nothing');

    // audit log captured the level up
    const audits = await api(srv.baseUrl, 'GET', '/api/admin/audit-logs?action=BADGE_LEVEL_UP', 'u:admin_1');
    assert.equal(audits.status, 200);
    assert.ok((audits.json.logs || []).length >= 1, 'BADGE_LEVEL_UP audited');
  } finally {
    await srv.close();
  }
});
