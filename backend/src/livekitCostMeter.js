/**
 * The cost meter: how many people are in LiveKit rooms, for how long, and what that is worth.
 *
 * The driver of the bill is participant-minutes and downstream bandwidth, and neither was visible
 * anywhere: the only thing the repo could say about a call was what it charged a user. This samples
 * the in-memory room state once a minute and turns it into counters an operator can alert on.
 *
 * **What is measured and what is estimated.** Participant-seconds are counted from this server's
 * own room state - a call it believes is active, a broadcast it believes is live - which is the
 * same state the billing and the sweeps already trust, sampled once a minute rather than at every
 * join and leave, so a room that opens and closes inside one sample is missed. The bytes are
 * *estimated* from a bitrate assumption (`livekitCost.js`), not read from the provider, and the
 * dollars are that estimate at published rates. The metric names say `estimated` for that reason.
 *
 * Nothing here talks to LiveKit: the meter reads maps this process already holds, so it costs one
 * pass over a handful of entries a minute and cannot fail in a way that affects a request.
 */

import {
  COST_SAMPLE_INTERVAL_MS,
  downstreamBpsFor,
  estimateCostUsd,
  resolveLiveKitCostConfig
} from './livekitCost.js';

/** Room kinds, in the vocabulary the metrics use. */
export const COST_KINDS = Object.freeze(['call', 'match', 'stream']);

// A call that is reconnecting has one side in the room, not two: the other one is the reason the
// status changed. Counting it as two would overstate a flaky connection, and counting it as zero
// would hide the minute it is still being billed for.
const CALL_PARTICIPANTS = Object.freeze({ ACTIVE: 2, RECONNECTING: 1 });

// A random-chat match only costs anything when it has media: a text-only match is never given a
// LiveKit token (`realtimeEngine.joinMatchQueue` mints an empty one), so it has no room to bill.
const MEDIA_MATCH_TYPES = new Set(['VOICE', 'VIDEO']);

/**
 * What is in the rooms right now, by kind.
 *
 * `participants` is who the vendor bills participant-minutes for. `downstreamParticipants` is who
 * is downloading something: a broadcast host uploads and does not receive its own stream, so it is
 * one fewer than the people in the room.
 */
export function roomSnapshot({ callEngine, realtimeEngine } = {}) {
  const out = {};
  for (const kind of COST_KINDS) out[kind] = { rooms: 0, participants: 0, downstreamParticipants: 0 };

  for (const call of callEngine?.calls?.values?.() || []) {
    const participants = CALL_PARTICIPANTS[call?.status] || 0;
    if (participants === 0) continue;
    out.call.rooms += 1;
    out.call.participants += participants;
    out.call.downstreamParticipants += participants;
  }

  for (const match of realtimeEngine?.activeMatches?.values?.() || []) {
    if (match?.status !== 'ACTIVE') continue;
    if (!MEDIA_MATCH_TYPES.has(String(match?.chatType || '').toUpperCase())) continue;
    const participants = Array.isArray(match?.participantIds) ? match.participantIds.length : 0;
    if (participants === 0) continue;
    out.match.rooms += 1;
    out.match.participants += participants;
    out.match.downstreamParticipants += participants;
  }

  for (const stream of realtimeEngine?.streams?.values?.() || []) {
    if (stream?.status !== 'LIVE') continue;
    const inRoom = stream?.viewerUids instanceof Set ? stream.viewerUids.size : 0;
    if (inRoom === 0) continue;
    out.stream.rooms += 1;
    out.stream.participants += inRoom;
    out.stream.downstreamParticipants += Math.max(0, inRoom - 1);
  }

  return out;
}

/**
 * The meter. `tick()` is called from one interval in `server.js`; every other method exists so a
 * test can drive it with a fake clock instead of waiting a minute.
 *
 * The first tick has no elapsed time to attribute - nothing has been observed yet - so it records
 * the gauges and returns zero. A clock that jumps backwards, or a process that was frozen for an
 * hour, is clamped to one sample interval: attributing an hour of rooms to the second the process
 * woke up would invent a cost spike, and the honest answer to "we were not sampling" is one
 * interval, not a guess.
 */
export function createLiveKitCostMeter({
  callEngine = null,
  realtimeEngine = null,
  metrics = null,
  config = resolveLiveKitCostConfig({}),
  now = () => Date.now(),
  maxGapMs = COST_SAMPLE_INTERVAL_MS
} = {}) {
  let lastAtMs = null;

  function record(kind, elapsedSeconds, participants, downstreamParticipants) {
    if (!metrics) return { participantSeconds: 0, downstreamBytes: 0, costUsd: 0 };
    const participantSeconds = participants * elapsedSeconds;
    const bytesPerSecond = downstreamBpsFor(kind, config) / 8;
    const downstreamBytes = downstreamParticipants * elapsedSeconds * bytesPerSecond;
    const costUsd = estimateCostUsd({ participantSeconds, downstreamBytes, prices: config.prices });
    if (participantSeconds > 0) {
      metrics.inc('livekit_participant_seconds_total', { kind }, participantSeconds);
    }
    if (downstreamBytes > 0) {
      metrics.inc('livekit_estimated_downstream_bytes_total', { kind }, downstreamBytes);
    }
    if (costUsd > 0) {
      metrics.inc('livekit_estimated_cost_usd_total', { kind }, costUsd);
    }
    return { participantSeconds, downstreamBytes, costUsd };
  }

  function tick(atMs = now()) {
    const snapshot = roomSnapshot({ callEngine, realtimeEngine });
    const elapsedMs = lastAtMs === null ? 0 : Math.min(Math.max(0, Number(atMs) - lastAtMs), maxGapMs);
    const elapsedSeconds = elapsedMs / 1000;
    lastAtMs = Number(atMs);

    const totals = { participantSeconds: 0, downstreamBytes: 0, costUsd: 0 };
    for (const kind of COST_KINDS) {
      const entry = snapshot[kind];
      if (metrics) {
        metrics.gauge('livekit_rooms_open', entry.rooms, { kind });
        metrics.gauge('livekit_connected_participants', entry.participants, { kind });
      }
      if (elapsedSeconds <= 0) continue;
      const charged = record(kind, elapsedSeconds, entry.participants, entry.downstreamParticipants);
      totals.participantSeconds += charged.participantSeconds;
      totals.downstreamBytes += charged.downstreamBytes;
      totals.costUsd += charged.costUsd;
    }
    return { ...totals, elapsedMs, snapshot };
  }

  return {
    tick,
    snapshot: () => roomSnapshot({ callEngine, realtimeEngine }),
    lastTickAtMs: () => lastAtMs
  };
}
