import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

const env = {
  LIVEKIT_URL: 'wss://test.livekit.local',
  LIVEKIT_API_KEY: 'lk_test_key',
  LIVEKIT_API_SECRET: 'lk-test'
};

function boot() {
  return createCallServer({ env }).realtimeEngine;
}

function goLive(engine, hostUid = 'host_1') {
  const started = engine.startBroadcast({
    hostUid,
    hostName: 'Host',
    hostCountry: 'SA',
    hostCountryCode: 'SA',
    title: 'live',
    category: 'talk'
  });
  return started.stream.id;
}

test('a room that never sends a frame is reported as unsampled, once', () => {
  const engine = boot();
  const streamId = goLive(engine);

  // grace 0 means "any silence counts", which is what a room that has sent nothing is in.
  const first = engine.sweepUnsampledStreams({ graceMs: 0 });
  assert.equal(first.length, 1, 'the unsampled room is reported');
  assert.equal(first[0].streamId, streamId);
  assert.equal(first[0].hostUid, 'host_1');
  assert.equal(first[0].sampleCount, 0);
  assert.equal(first[0].lastSampleAtMs, null, 'no sample was ever received');

  const second = engine.sweepUnsampledStreams({ graceMs: 0 });
  assert.deepEqual(second, [], 'the same room is not reported again on the next tick');
});

test('a room that is sending frames is not reported while they keep arriving', () => {
  const engine = boot();
  const streamId = goLive(engine);

  assert.equal(engine.noteModerationSample(streamId), true);
  assert.deepEqual(
    engine.sweepUnsampledStreams({ graceMs: 60_000 }),
    [],
    'a room inside the grace window is checked, not degraded'
  );
});

test('a room whose samples stop is reported, and sampling again clears the flag', () => {
  const engine = boot();
  const streamId = goLive(engine);
  engine.noteModerationSample(streamId);

  const degraded = engine.sweepUnsampledStreams({ graceMs: 0 });
  assert.equal(degraded.length, 1, 'silence after a sample is still silence');
  assert.equal(degraded[0].sampleCount, 1);
  assert.ok(Number.isFinite(degraded[0].lastSampleAtMs), 'the last sample time is carried');

  const snapshot = engine.getModerationWatchSnapshot();
  assert.equal(snapshot[0].degraded, true);

  assert.equal(engine.noteModerationSample(streamId), true);
  assert.equal(engine.getModerationWatchSnapshot()[0].degraded, false, 'resumed sampling clears it');
  assert.equal(engine.getModerationWatchSnapshot()[0].sampleCount, 2);
});

test('a room that has ended is not watched', async () => {
  const engine = boot();
  const streamId = goLive(engine);
  await engine.endBroadcast({ streamId, actorUid: 'host_1', reason: 'HOST_ENDED' });

  assert.deepEqual(engine.sweepUnsampledStreams({ graceMs: 0 }), []);
  assert.deepEqual(engine.getModerationWatchSnapshot(), []);
  assert.equal(engine.noteModerationSample(streamId), false, 'a sample for a finished room is not counted');
});

test('the operator snapshot sorts the longest-unchecked room first and counts its samples', () => {
  const engine = boot();
  const quiet = goLive(engine, 'host_quiet');
  const checked = goLive(engine, 'host_checked');
  engine.noteModerationSample(checked);

  const rows = engine.getModerationWatchSnapshot();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].streamId, quiet, 'the room with no samples at all is the worst case');
  assert.equal(rows[0].sampled, false);
  assert.equal(rows[1].streamId, checked);
  assert.equal(rows[1].sampled, true);
  assert.equal(rows[1].sampleCount, 1);
  assert.ok(rows[0].msSinceLastSample >= rows[1].msSinceLastSample);
});

test('the operator route reports coverage to a moderation admin and refuses anyone else', async () => {
  const env2 = {
    LIVEKIT_URL: 'wss://test.livekit.local',
    LIVEKIT_API_KEY: 'lk_test_key',
    LIVEKIT_API_SECRET: 'lk-test',
    ADMIN_UIDS: 'super_admin_1',
    ADMIN_ROLE_MAP: 'mod_admin:MODERATION_ADMIN'
  };
  const tokenVerifier = async (token) => {
    if (!token.startsWith('u:')) return null;
    const uid = token.slice(2);
    return { uid, name: uid, isAdmin: uid === 'super_admin_1' };
  };
  const { server, realtimeEngine, getLedger } = createCallServer({ env: env2, tokenVerifier });
  // The gate reads the admin role from the ledger; the env map only names who may adopt one.
  seedLedgerAdminRolesSync(await getLedger(), { mod_admin: 'MODERATION_ADMIN', super_admin_1: 'SUPER_ADMIN' });
  const streamId = goLive(realtimeEngine);
  const addr = await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address()));
  });
  const base = `http://127.0.0.1:${addr.port}`;
  const get = async (token) => {
    const res = await fetch(`${base}/api/admin/streams/moderation`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  try {
    const asMod = await get('u:mod_admin');
    assert.equal(asMod.status, 200, 'a moderation admin may read moderation coverage');
    assert.equal(asMod.json.streams.length, 1);
    assert.equal(asMod.json.streams[0].streamId, streamId);
    assert.equal(asMod.json.streams[0].sampled, false, 'the room has sent nothing, and the route says so');

    const asUser = await get('u:plain_user');
    assert.equal(asUser.status, 403, 'a normal account may not read it');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
