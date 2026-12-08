// The daily bonus and the mission reward count against a device ceiling, and every one of those
// checks is guarded by the device hash. A request that left x-device-id out produced no hash, so it
// skipped the ceiling entirely: one client could claim the free coins on account after account.
//
// The header is now required on both routes. The app sends a sha256 of the device id, 64 hex
// characters, so the check is presence plus a plausible shape - not a UUID check, and nothing that
// depends on where the client got the value.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const DEVICE = crypto.createHash('sha256').update('device-one').digest('hex');
const OTHER_DEVICE = crypto.createHash('sha256').update('device-two').digest('hex');

async function start() {
  const nowMsRef = { value: 1_750_000_000_000 };
  const ledger = new MemoryLedgerStore({ nowProvider: () => nowMsRef.value });
  const env = {
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    ANDROID_PACKAGE_NAME: 'com.aistudio.ayer.live',
    MISSION_REWARDS_ENABLED: 'true'
  };
  const tokenVerifier = async (token) => (token.startsWith('u:')
    ? { uid: token.slice(2), name: token.slice(2), email: `${token.slice(2)}@example.com`, isAdmin: false }
    : null);
  const { server } = createCallServer({ env, ledger, tokenVerifier });
  for (const uid of ['dev_a', 'dev_b']) {
    await ledger.submitAgeVerification({ uid, displayName: uid, email: `${uid}@example.com`, dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
    await ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: uid, decision: 'APPROVED' });
  }
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const api = async (path, token, body = null, headers = {}) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...headers },
      ...(body !== null ? { body: JSON.stringify(body) } : {})
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  return { api, ledger, nowMsRef, close: () => new Promise((r) => server.close(r)) };
}

test('the daily bonus refuses a request with no device id', async () => {
  const srv = await start();
  try {
    const refused = await srv.api('/api/wallet/daily-bonus', 'u:dev_a');
    assert.equal(refused.status, 400);
    assert.equal(refused.json.error, 'DEVICE_ID_REQUIRED');
    assert.equal((await srv.ledger.getWalletSummary('dev_a')).wallet.pointsBalance, 0, 'and nothing was credited');

    const wrongShape = await srv.api('/api/wallet/daily-bonus', 'u:dev_a', null, { 'X-Device-Id': 'device-A' });
    assert.equal(wrongShape.status, 400);
    assert.equal(wrongShape.json.error, 'DEVICE_ID_INVALID');

    const accepted = await srv.api('/api/wallet/daily-bonus', 'u:dev_a', null, { 'X-Device-Id': DEVICE });
    assert.equal(accepted.status, 200);
    assert.ok(accepted.json.creditedCoins > 0);
  } finally {
    await srv.close();
  }
});

test('the mission reward refuses a request with no device id, before it looks at the mission', async () => {
  const srv = await start();
  try {
    const refused = await srv.api('/api/wallet/mission-reward', 'u:dev_a', { missionId: 'mission_stream' });
    assert.equal(refused.status, 400);
    assert.equal(refused.json.error, 'DEVICE_ID_REQUIRED');

    await srv.ledger.recordServerActivity({ uid: 'dev_a', activityType: 'STREAM_WATCHED', count: 1 });
    const accepted = await srv.api('/api/wallet/mission-reward', 'u:dev_a', { missionId: 'mission_stream' }, { 'X-Device-Id': DEVICE });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
    assert.ok(accepted.json.creditedCoins > 0);
  } finally {
    await srv.close();
  }
});

test('with the header required, the device ceiling is reachable: a second account on one device is refused', async () => {
  const srv = await start();
  try {
    const first = await srv.api('/api/wallet/daily-bonus', 'u:dev_a', null, { 'X-Device-Id': DEVICE });
    assert.equal(first.status, 200);
    const sameDevice = await srv.api('/api/wallet/daily-bonus', 'u:dev_b', null, { 'X-Device-Id': DEVICE });
    assert.equal(sameDevice.status, 429, JSON.stringify(sameDevice.json));
    assert.equal(sameDevice.json.error, 'DAILY_BONUS_DEVICE_COOLDOWN');

    const otherDevice = await srv.api('/api/wallet/daily-bonus', 'u:dev_b', null, { 'X-Device-Id': OTHER_DEVICE });
    assert.equal(otherDevice.status, 200, 'another device is another claim');
  } finally {
    await srv.close();
  }
});
