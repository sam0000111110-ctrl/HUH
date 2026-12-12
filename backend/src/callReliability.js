/**
 * Call-reliability configuration: every threshold the call stack uses, resolved from the
 * environment once at boot and served to the app.
 *
 * Two rules from the reliability plan live here:
 *  - the server owns every threshold, and the app clamps what it receives;
 *  - every behaviour change is a flag, and every flag defaults to OFF, so a build with no
 *    environment set behaves exactly like today's build.
 *
 * Values are clamped to a safe range: a typo in the environment can make a call worse, but
 * it can never make a grace period negative or a sampling loop spin.
 */

function parseBoolFlag(value, defaultValue = false) {
  if (value === undefined || value === null || String(value).trim() === '') return defaultValue;
  const raw = String(value).trim().toLowerCase();
  if (raw === 'true' || raw === '1' || raw === 'yes' || raw === 'on') return true;
  if (raw === 'false' || raw === '0' || raw === 'no' || raw === 'off') return false;
  return defaultValue;
}

function clampInt(value, [min, max], fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  const rounded = Math.round(parsed);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

function envInt(env, name, bounds, fallback) {
  return clampInt(env?.[name], bounds, fallback);
}

/** Every flag is OFF unless the environment turns it on. */
export const CALL_RELIABILITY_FLAGS = Object.freeze({
  graceHangup: false,
  incomingCallUi: false,
  telemetry: false,
  stateMachine: false,
  signalingReliability: false,
  fastDeathDetection: false,
  recoveryLadder: false,
  networkChangeTrigger: false,
  // Billing reads server-observed presence. On: a client's CONNECTED/RECONNECTING claim can
  // neither start, stop nor pause a charge, and the free part of a reconnect is only the time after
  // the last heartbeat or provider webhook the server itself saw. Off is the old lenient mode, for
  // harnesses and local work. This one is on by default because it is a billing rule, not a feature.
  honestConnected: true,
  startupSpeed: false,
  osSurvival: false,
  interruptions: false,
  degradationLadder: false,
  causeAttribution: false,
  audioPriority: false,
  dataSaver: false,
  // Refuse NEW calls when the server is at CALL_MAX_CONCURRENT_CALLS. Calls in progress are never touched.
  admissionControl: false,
  // A host who leaves a live broadcast is not necessarily gone: a full reconnection looks like a
  // leave followed by a join. On: the leave is recorded and the stream ends only if the host does
  // not come back inside `grace.streamHostGraceMs`. Off: the leave ends the broadcast on the spot,
  // which is today's behaviour.
  streamHostGrace: false,
  // A fresh LiveKit token for someone already in a live room. Tokens live one hour; a broadcast
  // does not, and a participant whose connection dropped can only come back with a token that has
  // not expired. Off: the endpoint does not exist and answers 404, as today.
  streamTokenRefresh: false,
  // The app's side of the same problem: a live room whose connection dropped is rejoined with a
  // fresh token instead of leaving the viewer on the connecting screen and the host unaware. Off:
  // the app does exactly what it did before (no rejoin, no notice).
  streamClientRecovery: false,
  // The host's own broadcast in a foreground service, so the camera and the microphone are not
  // stopped when the host leaves the app or the screen goes off. Off: no service is started and
  // the host path does exactly what it did before.
  streamForeground: false,
  // A host who stops publishing while the room still looks live: their own screen keeps showing a
  // broadcast that is not reaching anyone. On, the host's app says every few seconds that it is
  // still publishing, and a stream whose host goes quiet past `grace.streamHostSilenceMs` is ended
  // with a reason the app can show. Off: nothing beats and nothing is swept, which is today.
  streamHeartbeat: false
});

/**
 * Stable cohort: FNV-1a of the uid modulo 100, the same function the app uses
 * (`CallRollout` in CallReliabilityConfig.kt). A user never flips between treated and
 * control. percent 100 means everyone (today's meaning of a flag).
 */
export function rolloutBucket(uid) {
  let hash = 0x811c9dc5;
  for (const byte of Buffer.from(String(uid ?? ''), 'utf8')) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % 100;
}

export function isInRolloutCohort(uid, percent) {
  if (percent >= 100) return true;
  if (percent <= 0 || !uid) return false;
  return rolloutBucket(uid) < percent;
}

/** Environment variable per flag: CALL_RELIABILITY_GRACE_HANGUP, CALL_RELIABILITY_TELEMETRY, ... */
export function flagEnvName(flag) {
  return `CALL_RELIABILITY_${flag.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`;
}

/** Safety bounds, shared with the app so both sides clamp identically. */
export const CALL_RELIABILITY_BOUNDS = Object.freeze({
  peerLeaveGraceMs: [0, 15000],
  roomDisconnectGraceMs: [0, 20000],
  webhookLeaveGraceMs: [0, 30000],
  // The same window as the call webhook grace, on purpose: a leave means the same thing in both
  // places, and two different defaults for it is how the two drift apart.
  streamHostGraceMs: [0, 30000],
  // P4-1, the abandoned-call sweep. These are not flags: the stop on a call nobody is on any more
  // must not depend on an operator turning something on. The numbers are the configurable part.
  // quietMs: how long the server may have no evidence of a participant before it asks the provider.
  abandonedQuietMs: [60000, 3600000],
  abandonedProbeIntervalMs: [15000, 1800000],
  abandonedEmptyProbes: [1, 10],
  abandonedMaxProbesPerSweep: [1, 500],
  // How long a host may go without a beat before the broadcast is treated as not publishing. 30 s is
  // ten beats at the app's 3 s interval: enough for a stalled frame, short enough that a dead
  // broadcast is not left looking live for minutes.
  streamHostSilenceMs: [10000, 120000],
  localSampleMs: [1000, 30000],
  serverSampleMs: [2000, 60000],
  retentionDays: [1, 90],
  mosHysteresisMs: [0, 30000],
  oneWayAudioWindowMs: [2000, 30000],
  rejoinWindowMs: [0, 120000],
  zombieTimeoutMs: [10000, 300000],
  // How long one participant may go without a heartbeat before that side is treated as gone.
  // 120 s is 24 beats at the default 5 s interval: enough headroom for a slow handover, small
  // enough that nobody is charged for a call they are not on.
  participantSilenceMs: [60000, 900000],
  heartbeatMs: [500, 5000],
  firstWaitMs: [0, 10000],
  iceRestartTimeoutMs: [2000, 20000],
  relayTimeoutMs: [2000, 30000],
  rebuildTimeoutMs: [2000, 30000],
  maxAttempts: [1, 5],
  circuitBreakerFailures: [1, 5],
  packetStallMs: [1000, 15000],
  credentialTtlSeconds: [600, 86400],
  forceRelayAfterFailures: [1, 5],
  downswitchSamples: [1, 10],
  upswitchStableMs: [2000, 60000],
  cooldownMs: [1000, 60000],
  videoBitrateMobileKbps: [100, 4000],
  videoBitrateTurnKbps: [100, 4000],
  audioBitrateKbps: [8, 128],
  pushRetryCount: [0, 10],
  pushRetryIntervalMs: [1000, 15000],
  notificationTimeoutMs: [5000, 120000],
  degradationScoreThreshold: [1, 5],
  recoveryScoreThreshold: [1, 5],
  // 0 means "no limit set": admission control then admits everything. The number is Sam's
  // capacity decision, measured with the load scripts, so it has no default.
  maxConcurrentCalls: [0, 100000],
  // How many calls one account may have outgoing at the same time. 1 is the product default:
  // tapping call twice, or ringing two people at once, should not tie up two calls.
  maxOutgoingPerUser: [1, 5],
  rolloutPercent: [0, 100]
});

/**
 * The full configuration. Defaults are what the plan calls "bundled defaults": they are the
 * values used when the environment says nothing, and the values the app falls back to when it
 * has never reached the server.
 */
export function defaultCallReliabilityConfig() {
  return {
    version: 1,
    flags: { ...CALL_RELIABILITY_FLAGS },
    grace: {
      peerLeaveGraceMs: 5000,
      roomDisconnectGraceMs: 8000,
      webhookLeaveGraceMs: 10000,
      streamHostGraceMs: 10000,
      streamHostSilenceMs: 30000
    },
    telemetry: {
      localSampleMs: 2000,
      serverSampleMs: 5000,
      retentionDays: 30,
      mosHysteresisMs: 4000,
      oneWayAudioWindowMs: 6000
    },
    stateMachine: {
      rejoinWindowMs: 30000,
      zombieTimeoutMs: 60000,
      heartbeatMs: 5000,
      participantSilenceMs: 120000
    },
    recovery: {
      firstWaitMs: 2000,
      iceRestartTimeoutMs: 5000,
      relayTimeoutMs: 8000,
      rebuildTimeoutMs: 10000,
      maxAttempts: 3,
      circuitBreakerFailures: 2
    },
    death: {
      heartbeatMs: 1000,
      packetStallMs: 3000
    },
    // `credentialTtlSeconds` is read by the prewarm path (callPrewarm.js). There is no
    // `turnConfig` flag: the app takes TURN from LiveKit's join response, so a server-issued
    // ICE/TURN config does not exist to switch on. `forceRelayAfterFailures` has no reader yet.
    turn: {
      credentialTtlSeconds: 3600,
      forceRelayAfterFailures: 2
    },
    degrade: {
      downswitchSamples: 3,
      upswitchStableMs: 15000,
      cooldownMs: 10000,
      videoBitrateMobileKbps: 600,
      videoBitrateTurnKbps: 400,
      audioBitrateKbps: 32,
      degradationScoreThreshold: 3,
      recoveryScoreThreshold: 4
    },
    admission: {
      maxConcurrentCalls: 0,
      maxOutgoingPerUser: 1
    },
    rollout: {
      percent: 100
    },
    incoming: {
      pushRetryCount: 4,
      pushRetryIntervalMs: 5000,
      notificationTimeoutMs: 45000
    },
    // P4-1. Two minutes without a heartbeat or a webhook is long past the point where a live call
    // should still be silent, and short enough that a dead call bills a minute or two rather than a
    // balance. Two consecutive empty answers one probe interval apart, so a room that briefly empties
    // during a full reconnection is not mistaken for an abandoned call.
    abandonment: {
      quietMs: 120000,
      probeIntervalMs: 60000,
      emptyProbes: 2,
      maxProbesPerSweep: 20
    }
  };
}

/**
 * Resolves the configuration from the environment. Anything missing or malformed keeps its
 * default; anything out of range is clamped into [CALL_RELIABILITY_BOUNDS].
 */
export function resolveCallReliabilityConfig(env = process.env) {
  const base = defaultCallReliabilityConfig();

  const flags = { ...CALL_RELIABILITY_FLAGS };
  for (const flag of Object.keys(CALL_RELIABILITY_FLAGS)) {
    // The declared default is the fallback, not a blanket false: a flag that must be on for a rule
    // to hold cannot depend on an operator remembering to set it.
    flags[flag] = parseBoolFlag(env?.[flagEnvName(flag)], CALL_RELIABILITY_FLAGS[flag]);
  }
  // A production boot bills from server evidence with nobody setting a flag, and the environment
  // cannot turn that off: a charge a client can pause is not a charge.
  if (String(env?.NODE_ENV || '') === 'production') flags.honestConnected = true;

  const bounded = (section, key) => {
    const bounds = CALL_RELIABILITY_BOUNDS[key];
    const fallback = base[section][key];
    const envName = `CALL_${key.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`;
    return envInt(env, envName, bounds, fallback);
  };

  return {
    version: base.version,
    flags,
    grace: {
      peerLeaveGraceMs: bounded('grace', 'peerLeaveGraceMs'),
      roomDisconnectGraceMs: bounded('grace', 'roomDisconnectGraceMs'),
      webhookLeaveGraceMs: bounded('grace', 'webhookLeaveGraceMs'),
      streamHostGraceMs: bounded('grace', 'streamHostGraceMs'),
      streamHostSilenceMs: bounded('grace', 'streamHostSilenceMs')
    },
    telemetry: {
      localSampleMs: bounded('telemetry', 'localSampleMs'),
      serverSampleMs: bounded('telemetry', 'serverSampleMs'),
      retentionDays: bounded('telemetry', 'retentionDays'),
      mosHysteresisMs: bounded('telemetry', 'mosHysteresisMs'),
      oneWayAudioWindowMs: bounded('telemetry', 'oneWayAudioWindowMs')
    },
    stateMachine: {
      rejoinWindowMs: bounded('stateMachine', 'rejoinWindowMs'),
      zombieTimeoutMs: bounded('stateMachine', 'zombieTimeoutMs'),
      heartbeatMs: bounded('stateMachine', 'heartbeatMs'),
      participantSilenceMs: bounded('stateMachine', 'participantSilenceMs')
    },
    recovery: {
      firstWaitMs: bounded('recovery', 'firstWaitMs'),
      iceRestartTimeoutMs: bounded('recovery', 'iceRestartTimeoutMs'),
      relayTimeoutMs: bounded('recovery', 'relayTimeoutMs'),
      rebuildTimeoutMs: bounded('recovery', 'rebuildTimeoutMs'),
      maxAttempts: bounded('recovery', 'maxAttempts'),
      circuitBreakerFailures: bounded('recovery', 'circuitBreakerFailures')
    },
    death: {
      heartbeatMs: bounded('death', 'heartbeatMs'),
      packetStallMs: bounded('death', 'packetStallMs')
    },
    turn: {
      credentialTtlSeconds: bounded('turn', 'credentialTtlSeconds'),
      forceRelayAfterFailures: bounded('turn', 'forceRelayAfterFailures')
    },
    degrade: {
      downswitchSamples: bounded('degrade', 'downswitchSamples'),
      upswitchStableMs: bounded('degrade', 'upswitchStableMs'),
      cooldownMs: bounded('degrade', 'cooldownMs'),
      videoBitrateMobileKbps: bounded('degrade', 'videoBitrateMobileKbps'),
      videoBitrateTurnKbps: bounded('degrade', 'videoBitrateTurnKbps'),
      audioBitrateKbps: bounded('degrade', 'audioBitrateKbps'),
      degradationScoreThreshold: bounded('degrade', 'degradationScoreThreshold'),
      recoveryScoreThreshold: bounded('degrade', 'recoveryScoreThreshold')
    },
    admission: {
      maxConcurrentCalls: bounded('admission', 'maxConcurrentCalls'),
      maxOutgoingPerUser: bounded('admission', 'maxOutgoingPerUser')
    },
    rollout: {
      percent: envInt(env, 'CALL_ROLLOUT_PERCENT', CALL_RELIABILITY_BOUNDS.rolloutPercent, base.rollout.percent)
    },
    incoming: {
      pushRetryCount: bounded('incoming', 'pushRetryCount'),
      pushRetryIntervalMs: bounded('incoming', 'pushRetryIntervalMs'),
      notificationTimeoutMs: bounded('incoming', 'notificationTimeoutMs')
    },
    // Named in full rather than through bounded(): the env name is built from the key, and
    // CALL_QUIET_MS / CALL_PROBE_INTERVAL_MS would be names no operator could tell apart from the
    // stream and reconnect timers next to them.
    abandonment: {
      quietMs: envInt(env, 'CALL_ABANDONED_QUIET_MS', CALL_RELIABILITY_BOUNDS.abandonedQuietMs, base.abandonment.quietMs),
      probeIntervalMs: envInt(env, 'CALL_ABANDONED_PROBE_INTERVAL_MS', CALL_RELIABILITY_BOUNDS.abandonedProbeIntervalMs, base.abandonment.probeIntervalMs),
      emptyProbes: envInt(env, 'CALL_ABANDONED_EMPTY_PROBES', CALL_RELIABILITY_BOUNDS.abandonedEmptyProbes, base.abandonment.emptyProbes),
      maxProbesPerSweep: envInt(env, 'CALL_ABANDONED_MAX_PROBES_PER_SWEEP', CALL_RELIABILITY_BOUNDS.abandonedMaxProbesPerSweep, base.abandonment.maxProbesPerSweep)
    }
  };
}

/** True when [flag] is enabled in a resolved config. Unknown flags are off. */
export function isCallReliabilityFlagOn(config, flag) {
  return Boolean(config?.flags?.[flag]);
}
