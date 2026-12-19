// The admin live-host picker (decided by Sam on 2026-12-08): the admin route lists the hosts who
// are live now with their viewer counts, most-watched first, and the admin opens one of those
// broadcasts. It is behind a flag that is off by default, so the endpoint answers 503 until it is
// turned on, and it takes the stream-action permission rather than the bare admin gate.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer, resolveFeatureFlags } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import {
  ADMIN_LIVE_HOSTS_DEFAULT_LIMIT,
  ADMIN_LIVE_HOSTS_MAX_LIMIT,
  adminLiveHostsLimit,
  listAdminLiveHosts
} from '../src/adminLiveHosts.js';

import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';
const BANK_KEY = 'b'.repeat(64);

function liveStream(overrides = {}) {
  return {
    id: 'stream_1',
    roomName: 'room_1',
    hostUid: 'host_1',
    hostName: 'Host One',
    hostCountry: 'Egypt',
    hostCountryCode: 'EG',
    title: 'Live now',
    category: 'Talk',
    viewersCount: 12,
    status: 'LIVE',
    startedAtMs: 1_780_000_000_000,
    startedAt: new Date(1_780_000_000_000).toISOString(),
    startedAtEstimated: false,
    ...overrides
  };
}

// The route needs listLiveStreams; the server also calls five setters once at boot, so the fake
// carries them as no-ops rather than making the test build a full LiveKit-backed engine.
function fakeRealtime(streams) {
  return {
    listLiveStreams: () => streams,
    setStreamAdmission() {},
    setStreamHostGrace() {},
    setStreamTokenRefresh() {},
    setStreamHeartbeat() {},
    setMatchQuality() {}
  };
}

function startServer({ env = {}, realtimeEngine = null } = {}) {
  const ledger = new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: BANK_KEY } });
  // The gate reads the admin role from the ledger, so the fixture puts it there: a claim on a
  // token is a mirror of this, not the source of it.
  seedLedgerAdminRolesSync(ledger, {
    super_1: 'SUPER_ADMIN',
    mod_1: 'MODERATION_ADMIN',
    agency_1: 'AGENCY_MANAGER'
  });
  const tokens = {
    'session:super': { uid: 'super_1', name: 'Super', email: 'super@huh.app', isAdmin: true, adminRole: 'SUPER_ADMIN' },
    'session:mod': { uid: 'mod_1', name: 'Mod', email: 'mod@huh.app', isAdmin: true, adminRole: 'MODERATION_ADMIN' },
    'session:agency': { uid: 'agency_1', name: 'Agency', email: 'agency@huh.app', isAdmin: true, adminRole: 'AGENCY_MANAGER' },
    'session:user': { uid: 'user_1', name: 'User', email: 'user@huh.app', isAdmin: false, adminRole: 'NONE' }
  };
  const tokenVerifier = async (token) => tokens[token] || null;
  const { server } = createCallServer({
    env: {
      NODE_ENV: 'test',
      LIVEKIT_URL: 'wss://livekit.test.invalid',
      LIVEKIT_API_KEY: 'lk_key',
      LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
      BANK_ENCRYPTION_KEY: BANK_KEY,
      ...env
    },
    ledger,
    tokenVerifier,
    realtimeEngine
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` })));
}

async function getLiveHosts(url, token, query = '') {
  const res = await fetch(`${url}/api/admin/live-hosts${query}`, { headers: { Authorization: `Bearer ${token}` } });
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('the flag is off by default, and off is what the environment gets unless it asks', () => {
  assert.equal(resolveFeatureFlags({}).adminLiveHostPickerEnabled, false);
  assert.equal(resolveFeatureFlags({ ADMIN_LIVE_HOST_PICKER_ENABLED: 'false' }).adminLiveHostPickerEnabled, false);
  assert.equal(resolveFeatureFlags({ ADMIN_LIVE_HOST_PICKER_ENABLED: 'true' }).adminLiveHostPickerEnabled, true);
});

test('the list keeps the server order, most-watched first, and carries what the client needs to open a stream', () => {
  const streams = [
    liveStream({ id: 'stream_top', roomName: 'room_top', hostUid: 'host_top', hostName: 'Top', viewersCount: 900 }),
    liveStream({ id: 'stream_mid', hostUid: 'host_mid', hostName: 'Mid', viewersCount: 40 }),
    liveStream({ id: 'stream_low', hostUid: 'host_low', hostName: 'Low', viewersCount: 1 })
  ];
  const { count, hosts } = listAdminLiveHosts(fakeRealtime(streams));

  assert.equal(count, 3);
  assert.deepEqual(hosts.map((h) => h.viewersCount), [900, 40, 1], 'the order is the server list order');
  assert.deepEqual(hosts[0], {
    uid: 'host_top',
    name: 'Top',
    country: 'Egypt',
    countryCode: 'EG',
    streamId: 'stream_top',
    roomName: 'room_top',
    title: 'Live now',
    category: 'Talk',
    viewersCount: 900,
    startedAt: new Date(1_780_000_000_000).toISOString(),
    startedAtMs: 1_780_000_000_000,
    startedAtEstimated: false
  });
});

test('a stream whose start time the server had to guess is flagged, not presented as real', () => {
  const { hosts } = listAdminLiveHosts(fakeRealtime([liveStream({ startedAtEstimated: true })]));
  assert.equal(hosts[0].startedAtEstimated, true);
});

test('the limit is clamped, so one screen cannot ask for the whole registry', () => {
  assert.equal(adminLiveHostsLimit(undefined), ADMIN_LIVE_HOSTS_DEFAULT_LIMIT);
  assert.equal(adminLiveHostsLimit('0'), ADMIN_LIVE_HOSTS_DEFAULT_LIMIT);
  assert.equal(adminLiveHostsLimit('-5'), ADMIN_LIVE_HOSTS_DEFAULT_LIMIT);
  assert.equal(adminLiveHostsLimit('abc'), ADMIN_LIVE_HOSTS_DEFAULT_LIMIT);
  assert.equal(adminLiveHostsLimit('7'), 7);
  assert.equal(adminLiveHostsLimit('100000'), ADMIN_LIVE_HOSTS_MAX_LIMIT);

  const many = Array.from({ length: 5 }, (_, i) => liveStream({ id: `s_${i}`, hostUid: `h_${i}`, viewersCount: i }));
  assert.equal(listAdminLiveHosts(fakeRealtime(many), { limit: 2 }).count, 2);
});

test('with the flag off the route refuses even a super admin, and says the feature is off', async () => {
  const realtime = fakeRealtime([liveStream()]);
  const { server, url } = await startServer({ realtimeEngine: realtime });
  try {
    const res = await getLiveHosts(url, 'session:super');
    assert.equal(res.status, 503);
    assert.equal(res.json.error, 'FEATURE_DISABLED');
    assert.match(res.json.message, /ADMIN_LIVE_HOST_PICKER_ENABLED/, 'the refusal names the flag to turn on');
  } finally {
    server.close();
  }
});

test('with the flag on, a non-admin is refused', async () => {
  const { server, url } = await startServer({ env: { ADMIN_LIVE_HOST_PICKER_ENABLED: 'true' }, realtimeEngine: fakeRealtime([liveStream()]) });
  try {
    const res = await getLiveHosts(url, 'session:user');
    assert.equal(res.status, 403);
  } finally {
    server.close();
  }
});

test('with the flag on, an agency manager is refused: viewership is not a customer-side number', async () => {
  const { server, url } = await startServer({ env: { ADMIN_LIVE_HOST_PICKER_ENABLED: 'true' }, realtimeEngine: fakeRealtime([liveStream()]) });
  try {
    const res = await getLiveHosts(url, 'session:agency');
    assert.equal(res.status, 403);
    assert.equal(res.json.error, 'FORBIDDEN_ROLE_SCOPE');
  } finally {
    server.close();
  }
});

test('with the flag on, a moderation admin gets the live hosts most-watched first', async () => {
  const realtime = fakeRealtime([
    liveStream({ id: 'stream_a', hostUid: 'host_a', hostName: 'A', viewersCount: 300 }),
    liveStream({ id: 'stream_b', hostUid: 'host_b', hostName: 'B', viewersCount: 20 })
  ]);
  const { server, url } = await startServer({ env: { ADMIN_LIVE_HOST_PICKER_ENABLED: 'true' }, realtimeEngine: realtime });
  try {
    const res = await getLiveHosts(url, 'session:mod', '?limit=10');
    assert.equal(res.status, 200);
    assert.equal(res.json.count, 2);
    assert.deepEqual(res.json.hosts.map((h) => h.streamId), ['stream_a', 'stream_b']);
    assert.deepEqual(res.json.hosts.map((h) => h.viewersCount), [300, 20]);
  } finally {
    server.close();
  }
});

test('with the flag on and nobody live, the list is empty rather than an error', async () => {
  const { server, url } = await startServer({ env: { ADMIN_LIVE_HOST_PICKER_ENABLED: 'true' }, realtimeEngine: fakeRealtime([]) });
  try {
    const res = await getLiveHosts(url, 'session:super');
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { count: 0, hosts: [] });
  } finally {
    server.close();
  }
});
