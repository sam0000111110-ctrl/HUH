// The cost meter: participant-minutes and estimated bandwidth, sampled from room state once a
// minute.
//
// The reason it exists is the number in docs/VETERAN_PRACTICES_AUDIT.md row 32: about USD 100 for an
// hour at full peak, and nothing in the repo could see it happen. A budget alert needs a metric, and
// the metric has to be driven by the thing the vendor bills - people in rooms and how long they are
// there - not by a guess at the bill.
//
// What is verified here is the arithmetic and the sampling rules, on fake engines and a fake clock.
// What is not verified: any number against a live LiveKit project. The bytes are an estimate from a
// bitrate assumption and the dollars are that estimate at published prices; the metric names say so.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMetrics } from '../src/observability.js';
import { COST_KINDS, createLiveKitCostMeter, roomSnapshot } from '../src/livekitCostMeter.js';
import { resolveLiveKitCostConfig } from '../src/livekitCost.js';

function fakeEngines({ calls = [], matches = [], streams = [] } = {}) {
  return {
    callEngine: { calls: new Map(calls.map((call) => [call.callId, call])) },
    realtimeEngine: {
      activeMatches: new Map(matches.map((match) => [match.matchId, match])),
      streams: new Map(streams.map((stream) => [stream.id, stream]))
    }
  };
}

const activeCall = (id) => ({ callId: id, status: 'ACTIVE' });
const liveStream = (id, viewers) => ({ id, status: 'LIVE', viewerUids: new Set(viewers) });

test('the snapshot counts who the vendor bills, by kind', () => {
  const snapshot = roomSnapshot(fakeEngines({
    calls: [activeCall('c1'), { callId: 'c2', status: 'RECONNECTING' }, { callId: 'c3', status: 'DIALING' }],
    matches: [
      { matchId: 'm1', status: 'ACTIVE', chatType: 'VIDEO', participantIds: ['a', 'b'] },
      // A text match never gets a LiveKit token, so it has no room and no cost.
      { matchId: 'm2', status: 'ACTIVE', chatType: 'TEXT', participantIds: ['c', 'd'] },
      { matchId: 'm3', status: 'ENDED', chatType: 'VIDEO', participantIds: ['e', 'f'] }
    ],
    streams: [liveStream('s1', ['host', 'v1', 'v2']), { id: 's2', status: 'ENDED', viewerUids: new Set(['h']) }]
  }));

  // A dialing call has nobody in a room yet; a reconnecting one has one side.
  assert.equal(snapshot.call.rooms, 2);
  assert.equal(snapshot.call.participants, 3);
  assert.equal(snapshot.match.rooms, 1);
  assert.equal(snapshot.match.participants, 2);
  assert.equal(snapshot.stream.rooms, 1);
  assert.equal(snapshot.stream.participants, 3);
  // The host uploads its own stream and does not download it.
  assert.equal(snapshot.stream.downstreamParticipants, 2);
});

test('the first sample attributes nothing, and the next one attributes the elapsed minute', () => {
  const metrics = createMetrics();
  const { callEngine, realtimeEngine } = fakeEngines({
    calls: [activeCall('c1')],
    streams: [liveStream('s1', ['host', 'v1'])]
  });
  const meter = createLiveKitCostMeter({
    callEngine,
    realtimeEngine,
    metrics,
    config: resolveLiveKitCostConfig({})
  });

  const first = meter.tick(1_000_000);
  assert.equal(first.participantSeconds, 0, 'nothing has been observed yet');

  const second = meter.tick(1_060_000);
  // 2 in the call + 2 in the stream, for 60 seconds.
  assert.equal(second.participantSeconds, 240);
  assert.ok(second.downstreamBytes > 0);
  assert.ok(second.costUsd > 0);

  const rendered = metrics.render();
  assert.match(rendered, /livekit_participant_seconds_total\{kind="call"\} 120/);
  assert.match(rendered, /livekit_participant_seconds_total\{kind="stream"\} 120/);
  assert.match(rendered, /livekit_rooms_open\{kind="call"\} 1/);
  assert.match(rendered, /livekit_connected_participants\{kind="stream"\} 2/);
  assert.match(rendered, /livekit_estimated_cost_usd_total\{kind="call"\}/);
});

test('an empty system costs nothing, and the counters are still exposed at zero rooms', () => {
  const metrics = createMetrics();
  const meter = createLiveKitCostMeter({ ...fakeEngines(), metrics, config: resolveLiveKitCostConfig({}) });
  meter.tick(5_000);
  const ticked = meter.tick(65_000);
  assert.equal(ticked.participantSeconds, 0);
  assert.equal(ticked.costUsd, 0);
  const rendered = metrics.render();
  for (const kind of COST_KINDS) {
    assert.match(rendered, new RegExp(`livekit_rooms_open\\{kind="${kind}"\\} 0`));
  }
});

test('a frozen process is charged one sample, not the hour it was asleep', () => {
  const metrics = createMetrics();
  const { callEngine, realtimeEngine } = fakeEngines({ calls: [activeCall('c1')] });
  const meter = createLiveKitCostMeter({
    callEngine,
    realtimeEngine,
    metrics,
    config: resolveLiveKitCostConfig({})
  });
  meter.tick(0);
  // An hour later: the honest answer is "we were not sampling", not an hour of invented cost.
  const after = meter.tick(60 * 60 * 1000);
  assert.equal(after.elapsedMs, 60_000);
  assert.equal(after.participantSeconds, 120);
});

test('a clock that goes backwards adds nothing instead of subtracting', () => {
  const metrics = createMetrics();
  const { callEngine, realtimeEngine } = fakeEngines({ calls: [activeCall('c1')] });
  const meter = createLiveKitCostMeter({
    callEngine,
    realtimeEngine,
    metrics,
    config: resolveLiveKitCostConfig({})
  });
  meter.tick(1_000_000);
  const backwards = meter.tick(900_000);
  assert.equal(backwards.participantSeconds, 0);
  assert.equal(backwards.costUsd, 0);
});

test('the caps change the estimate: the same rooms cost less with the 540p cap on', () => {
  const { callEngine, realtimeEngine } = fakeEngines({ calls: [activeCall('c1')] });
  const sample = (config) => {
    const metrics = createMetrics();
    const meter = createLiveKitCostMeter({ callEngine, realtimeEngine, metrics, config });
    meter.tick(0);
    return meter.tick(60_000);
  };
  const withoutCap = sample(resolveLiveKitCostConfig({}));
  const withCap = sample(resolveLiveKitCostConfig({ LIVEKIT_COST_CAPS_ENABLED: 'true' }));

  // Participant minutes are identical: the cap does not change who is connected.
  assert.equal(withoutCap.participantSeconds, withCap.participantSeconds);
  // Downstream is where the cap pays: 1.0 Mbps modelled per receiver against a 0.9 Mbps cap.
  assert.ok(withCap.downstreamBytes < withoutCap.downstreamBytes);
  assert.ok(withCap.costUsd < withoutCap.costUsd);
});

test('the meter without a metrics registry is still a meter', () => {
  const { callEngine, realtimeEngine } = fakeEngines({ calls: [activeCall('c1')] });
  const meter = createLiveKitCostMeter({ callEngine, realtimeEngine, metrics: null, config: resolveLiveKitCostConfig({}) });
  meter.tick(0);
  const ticked = meter.tick(60_000);
  assert.equal(ticked.participantSeconds, 0);
  assert.equal(meter.lastTickAtMs(), 60_000);
  assert.equal(meter.snapshot().call.participants, 2);
});
