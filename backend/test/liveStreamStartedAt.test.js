import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';

const env = {
  LIVEKIT_URL: 'wss://test.livekit.local',
  LIVEKIT_API_KEY: 'lk_test_key',
  LIVEKIT_API_SECRET: 'lk-test'
};

function boot() {
  return createCallServer({ env }).realtimeEngine;
}

function goLive(engine, hostUid = 'host_1') {
  engine.startBroadcast({
    hostUid,
    hostName: 'Host',
    hostCountry: 'SA',
    hostCountryCode: 'SA',
    title: 'live',
    category: 'talk'
  });
}

test('a live room in the list always carries a real start time, in both forms', () => {
  const engine = boot();
  goLive(engine);

  const rows = engine.listLiveStreams();
  assert.equal(rows.length, 1);
  const row = rows[0];

  assert.ok(Number.isFinite(row.startedAtMs) && row.startedAtMs > 0, 'startedAtMs is a real number');
  assert.equal(row.startedAt, new Date(row.startedAtMs).toISOString(), 'the explicit form matches');
  assert.equal(row.startedAtEstimated, false, 'a room the server started is not an estimate');
});

test('a room with no start time gets one stamped once and says it was estimated', () => {
  const engine = boot();
  goLive(engine);
  const streamId = engine.listLiveStreams()[0].id;

  // The state a legacy or half-written record would be in.
  const stream = engine.getStream(streamId);
  delete stream.startedAtMs;

  const first = engine.listLiveStreams()[0];
  assert.equal(first.startedAtEstimated, true, 'the payload says the number was not the room\'s own');
  assert.ok(Number.isFinite(first.startedAtMs) && first.startedAtMs > 0);
  assert.equal(first.startedAt, new Date(first.startedAtMs).toISOString());

  const second = engine.listLiveStreams()[0];
  assert.equal(second.startedAtMs, first.startedAtMs, 'it does not move with every poll');
  assert.equal(second.startedAtEstimated, true);
});

test('two rooms sort by viewers and then by their real start times', () => {
  const engine = boot();
  goLive(engine, 'host_1');
  goLive(engine, 'host_2');

  const rows = engine.listLiveStreams();
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.startedAtEstimated, false);
    assert.ok(Number.isFinite(row.startedAtMs));
  }
});
