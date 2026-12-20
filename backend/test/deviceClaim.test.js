// x-device-id is the client's word: a script sends any value it likes, and a fresh random value per
// account makes one phone look like a farm of separate phones. So the value is not proof of anything,
// and the two things it is still good for are held here:
//   1. its absence is a refusal on the routes where it is load-bearing, not a pass. Every check that
//      read it used to sit inside `if (deviceId)`, so leaving the header off skipped the check.
//   2. the ledger's own ceiling refuses a missing id too, so a caller other than the route cannot
//      reach the ceiling's arithmetic without one.
// The last test pins the limit of the mechanism honestly: with the claim unverified, a client that
// invents an id per account is still served, and the only thing that changes that is Play Integrity
// (APP_CHECK_MONEY_MODE=enforce, docs/PLAY_INTEGRITY.md), which is off and is Sam's switch.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { checkDeviceId, isDeviceSensitiveRoute, DEVICE_SENSITIVE_ROUTES } from '../src/deviceTrust.js';

const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');

async function start() {
  const nowMsRef = { value: 1_750_000_000_000 };
  const ledger = new MemoryLedgerStore({ nowProvider: () => nowMsRef.value });
  const tokens = new Map();
  const env = {
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    MISSION_REWARDS_ENABLED: 'true'
  };
  const { server } = createCallServer({
    env,
    ledger,
    tokenVerifier: async (token) => tokens.get(token) || null,
    firebaseAdminBridge: {
      getDocument: async () => ({ exists: false, fields: {} }),
      setDocument: async () => ({ ok: true }),
      disableAndRevokeUser: async () => ({ ok: true })
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const account = (uid) => {
    const token = `tok_${uid}`;
    tokens.set(token, { uid, name: uid, isAdmin: false });
    return token;
  };
  const post = async (path, token, headers = {}, body = null) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...headers },
      ...(body !== null ? { body: JSON.stringify(body) } : {})
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  return { ledger, account, post, close: () => new Promise((r) => server.close(r)) };
}

test('the device check refuses nothing, the wrong shape and accepts the shape the app sends', () => {
  assert.deepEqual(checkDeviceId(''), { ok: false, code: 'DEVICE_ID_REQUIRED', message: checkDeviceId('').message });
  assert.equal(checkDeviceId('   ').code, 'DEVICE_ID_REQUIRED');
  assert.equal(checkDeviceId(null).code, 'DEVICE_ID_REQUIRED');
  assert.equal(checkDeviceId('device-A').code, 'DEVICE_ID_INVALID');
  assert.equal(checkDeviceId('z'.repeat(64)).code, 'DEVICE_ID_INVALID');
  assert.equal(checkDeviceId(sha('one')).ok, true);
  assert.equal(checkDeviceId(sha('one')).deviceId, sha('one'));
});

test('the required set is the two routes that mint free coins and nothing else', () => {
  assert.deepEqual([...DEVICE_SENSITIVE_ROUTES.keys()].sort(), [
    'POST /api/wallet/daily-bonus',
    'POST /api/wallet/mission-reward'
  ]);
  assert.equal(isDeviceSensitiveRoute('POST', '/api/wallet/daily-bonus'), true);
  assert.equal(isDeviceSensitiveRoute('post', '/api/wallet/mission-reward'), true);
  // Not these: the shipped client does not send the header on them, so requiring it would refuse
  // every request from the app that is on Play today. See src/deviceTrust.js.
  assert.equal(isDeviceSensitiveRoute('POST', '/api/match/join'), false);
  assert.equal(isDeviceSensitiveRoute('GET', '/api/wallet/summary'), false);
  assert.equal(isDeviceSensitiveRoute('GET', '/api/wallet/daily-bonus'), false);
});

test('a free-coin claim with no device id is refused before the handler runs', async () => {
  const srv = await start();
  try {
    const token = srv.account('dev_no_header');
    let handlerCalls = 0;
    const original = srv.ledger.claimDailyBonus.bind(srv.ledger);
    srv.ledger.claimDailyBonus = async (args) => {
      handlerCalls += 1;
      return original(args);
    };
    const refused = await srv.post('/api/wallet/daily-bonus', token);
    assert.equal(refused.status, 400);
    assert.equal(refused.json.error, 'DEVICE_ID_REQUIRED');
    assert.equal(handlerCalls, 0, 'the pipeline refused it; the handler never ran');
    assert.equal((await srv.ledger.getWalletSummary('dev_no_header')).wallet.pointsBalance, 0, 'and nothing was credited');

    const wrongShape = await srv.post('/api/wallet/daily-bonus', token, { 'X-Device-Id': 'device-A' });
    assert.equal(wrongShape.status, 400);
    assert.equal(wrongShape.json.error, 'DEVICE_ID_INVALID');
    assert.equal(handlerCalls, 0);

    const accepted = await srv.post('/api/wallet/daily-bonus', token, { 'X-Device-Id': sha('phone-1') });
    assert.equal(accepted.status, 200, 'with a device id the claim goes through as before');
    assert.equal(handlerCalls, 1);
  } finally {
    await srv.close();
  }
});

test('the mission reward refuses a missing device id at the route and in the store', async () => {
  const srv = await start();
  try {
    const token = srv.account('dev_mission');
    const refused = await srv.post('/api/wallet/mission-reward', token, {}, { missionId: 'mission_matches' });
    assert.equal(refused.status, 400);
    assert.equal(refused.json.error, 'DEVICE_ID_REQUIRED');
    assert.equal((await srv.ledger.getWalletSummary('dev_mission')).wallet.pointsBalance, 0);
  } finally {
    await srv.close();
  }

  // The store is the authority, not the route: a caller that forgets the id is refused the same way
  // the daily bonus already refuses it, instead of skipping the per-device ceiling.
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  ledger._ensureUserSync({ uid: 'direct_caller' });
  // The mission has to be genuinely earned first, or the store refuses for that reason instead.
  await ledger.recordServerActivity({ uid: 'direct_caller', activityType: 'MATCH_COMPLETED', count: 1 });
  await assert.rejects(
    () => ledger.claimMissionReward({ uid: 'direct_caller', missionId: 'mission_matches' }),
    (err) => err.code === 'DEVICE_ID_REQUIRED' && err.statusCode === 400
  );
  // And with an id it pays, so the refusal above is the id and nothing else.
  const paid = await ledger.claimMissionReward({ uid: 'direct_caller', missionId: 'mission_matches', deviceId: sha('direct-phone') });
  assert.equal(paid.creditedCoins > 0, true);
});

test('one device id is one ceiling, and a device-banned pair is refused on the same route', async () => {
  const srv = await start();
  try {
    const first = srv.account('dev_first');
    const second = srv.account('dev_second');
    const phone = sha('one-phone');
    assert.equal((await srv.post('/api/wallet/daily-bonus', first, { 'X-Device-Id': phone })).status, 200);
    const shared = await srv.post('/api/wallet/daily-bonus', second, { 'X-Device-Id': phone });
    assert.equal(shared.status, 429, 'a second account on the same claimed device hits the device cooldown');
    assert.equal(shared.json.error, 'DAILY_BONUS_DEVICE_COOLDOWN');

    // The ban is the pair (device, account), and a request that carries the pair is refused. The store
    // hashes whatever the client sends, so the fixture marks the hash of the exact header value.
    const bannedClaim = 'ab'.repeat(32);
    await srv.ledger.recordDeviceForUser({ uid: 'dev_third', deviceId: bannedClaim });
    await srv.ledger.deviceBans.set(`${sha(bannedClaim)}:dev_third`, {
      deviceHash: sha(bannedClaim), uid: 'dev_third', reason: 'AUTO_REPORT_THRESHOLD', bannedAtMs: Date.now()
    });
    const third = srv.account('dev_third');
    const banned = await srv.post('/api/wallet/daily-bonus', third, { 'X-Device-Id': bannedClaim });
    assert.equal(banned.status, 403);
    assert.equal(banned.json.error, 'DEVICE_BANNED');
  } finally {
    await srv.close();
  }
});

test('a client that invents an id per account is still served, which is what attestation is for', async () => {
  const srv = await start();
  try {
    // The mechanism, stated as a test so nobody reads the ceiling as stronger than it is: two accounts
    // on one phone that each claim a different id are two devices to the server, and each collects.
    const first = srv.account('farm_a');
    const second = srv.account('farm_b');
    assert.equal((await srv.post('/api/wallet/daily-bonus', first, { 'X-Device-Id': sha('random-1') })).status, 200);
    assert.equal((await srv.post('/api/wallet/daily-bonus', second, { 'X-Device-Id': sha('random-2') })).status, 200);
    // The per-account ceiling is the part that still holds without attestation.
    assert.equal((await srv.post('/api/wallet/daily-bonus', second, { 'X-Device-Id': sha('random-3') })).status, 429);
  } finally {
    await srv.close();
  }
});

test('a double-tapped mission claim with a device id pays once and refuses the rest', async () => {
  // The same scenario the Postgres money suite runs, on the store this machine can execute: the
  // ceiling now needs the id, so the double tap has to send one, and the id must not change what the
  // double tap does - one payment, and MISSION_ALREADY_CLAIMED for the rest.
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  ledger._ensureUserSync({ uid: 'mission_racer' });
  await ledger.recordServerActivity({ uid: 'mission_racer', activityType: 'STREAM_WATCHED', count: 5 });
  const results = await Promise.allSettled(Array.from({ length: 6 }, () => ledger.claimMissionReward({
    uid: 'mission_racer', missionId: 'mission_stream', deviceId: sha('race-phone')
  })));
  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1, 'exactly one claim pays');
  assert.ok(rejected.every((r) => r.reason?.code === 'MISSION_ALREADY_CLAIMED'), `unexpected: ${rejected.map((r) => r.reason?.code).join(',')}`);
});
