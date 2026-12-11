/**
 * Call telemetry: why a call ended, how long each stage took, and what the media
 * looked like while it ran.
 *
 * The whole module is behind CALL_RELIABILITY_TELEMETRY. With the flag off the
 * store still answers `enabled === false`, records nothing, and every method is a
 * cheap no-op, so the call path behaves exactly as it did before.
 *
 * Two rules from the plan are enforced here:
 *  - telemetry can never break a call: every public method swallows its own errors;
 *  - the server keeps bounded memory: a capped number of calls, a capped number of
 *    samples per call, and a retention window from the server config.
 */

import { defaultCallReliabilityConfig } from './callReliability.js';

/** Every way a call can end, as one closed set so the app and the admin summary agree. */
export const CALL_END_REASON = Object.freeze({
  NORMAL: 'NORMAL',
  CALLER_CANCELLED: 'CALLER_CANCELLED',
  CALLEE_DECLINED: 'CALLEE_DECLINED',
  CALLEE_TIMEOUT: 'CALLEE_TIMEOUT',
  PEER_LEFT: 'PEER_LEFT',
  ROOM_DISCONNECT: 'ROOM_DISCONNECT',
  NETWORK_LOSS: 'NETWORK_LOSS',
  AUTH_FAILED: 'AUTH_FAILED',
  SERVER_ERROR: 'SERVER_ERROR',
  ZOMBIE_CLEANUP: 'ZOMBIE_CLEANUP',
  REJOIN_TIMEOUT: 'REJOIN_TIMEOUT',
  BUDGET_BLOCKED: 'BUDGET_BLOCKED',
  // Reasons the app reports or the server decides. Kept in one fixed list so a dashboard
  // never sees a free-text reason.
  BUSY: 'BUSY',
  UNREACHABLE_NO_PUSH: 'UNREACHABLE_NO_PUSH',
  MIC_PERMISSION_DENIED: 'MIC_PERMISSION_DENIED',
  CAMERA_PERMISSION_DENIED: 'CAMERA_PERMISSION_DENIED',
  MIC_IN_USE: 'MIC_IN_USE',
  ICE_FAILED: 'ICE_FAILED',
  DTLS_FAILED: 'DTLS_FAILED',
  SIGNALING_LOST: 'SIGNALING_LOST',
  OS_KILLED_APP: 'OS_KILLED_APP',
  INCOMPATIBLE_VERSION: 'INCOMPATIBLE_VERSION',
  SERVER_OVERLOAD: 'SERVER_OVERLOAD',
  UNKNOWN: 'UNKNOWN'
});

export const TIMELINE_EVENTS = Object.freeze([
  'ring_sent',
  'ring_acked',
  'accepted',
  'joined',
  'first_media',
  'ended'
]);

const MOS_GOOD = 4.0;
const MOS_FAIR = 3.0;

/** Map a MOS score onto a band. Missing or nonsense values are 'unknown', never 'poor'. */
export function mosBand(mos) {
  const value = Number(mos);
  if (!Number.isFinite(value) || value <= 0) return 'unknown';
  if (value >= MOS_GOOD) return 'good';
  if (value >= MOS_FAIR) return 'fair';
  return 'poor';
}

/**
 * Turn a finished call record into one reason code. The call engine already records the
 * status and the actor who ended it, so this is a pure mapping over those fields; nothing
 * here guesses at network conditions the record does not hold.
 */
export function classifyEndReason(call = {}) {
  const status = String(call.status || '').toUpperCase();
  const reason = String(call.endReason || call.reason || '').toUpperCase();
  if (reason && CALL_END_REASON[reason]) return CALL_END_REASON[reason];
  switch (status) {
    case 'CANCELLED':
      return CALL_END_REASON.CALLER_CANCELLED;
    case 'REJECTED':
      return CALL_END_REASON.CALLEE_DECLINED;
    case 'MISSED':
      return CALL_END_REASON.CALLEE_TIMEOUT;
    case 'BLOCKED_BUDGET':
      return CALL_END_REASON.BUDGET_BLOCKED;
    case 'FAILED':
      return CALL_END_REASON.SERVER_ERROR;
    case 'ENDED':
      if (call.peerLeft && call.endedByPeer) return CALL_END_REASON.PEER_LEFT;
      return CALL_END_REASON.NORMAL;
    default:
      return CALL_END_REASON.UNKNOWN;
  }
}

/**
 * Look at the samples inside one window and say whether media was flowing in both
 * directions. A call where the microphone sends bytes but nothing ever arrives is the
 * classic "one-way audio" report, and it looks identical to "I can't hear them".
 */
export function detectOneWayAudio(samples = [], windowMs = 6000) {
  if (!Array.isArray(samples) || samples.length < 2) return { kind: 'unknown', windowMs };
  const at = (sample) => Number(sample.atMs) || 0;
  const last = samples[samples.length - 1];
  const endAt = at(last);
  const cutoff = endAt - windowMs;
  // The baseline is the newest sample at or before the window start, so the measured span
  // is at least one full window even though the window itself only holds recent samples.
  let baseline = null;
  for (let i = samples.length - 1; i >= 0; i -= 1) {
    if (at(samples[i]) <= cutoff) {
      baseline = samples[i];
      break;
    }
  }
  if (!baseline) return { kind: 'unknown', windowMs };
  const outBytes = Math.max(0, (Number(last.audioOutBytes) || 0) - (Number(baseline.audioOutBytes) || 0));
  const inBytes = Math.max(0, (Number(last.audioInBytes) || 0) - (Number(baseline.audioInBytes) || 0));
  const spanMs = Math.max(0, endAt - at(baseline));
  if (outBytes === 0 && inBytes === 0) {
    // No byte counters (the client reports audio levels instead): judge on the loudest
    // level each direction reached inside the window.
    const levels = samples.slice(samples.indexOf(baseline));
    const hasLevels = levels.some((s) => s.audioInLevel != null || s.audioOutLevel != null);
    if (hasLevels) {
      const outLevel = Math.max(0, ...levels.map((s) => Number(s.audioOutLevel) || 0));
      const inLevel = Math.max(0, ...levels.map((s) => Number(s.audioInLevel) || 0));
      const floor = 0.02;
      if (outLevel <= floor && inLevel <= floor) return { kind: 'no-media', windowMs, spanMs };
      if (inLevel <= floor) return { kind: 'no-inbound', windowMs, spanMs };
      if (outLevel <= floor) return { kind: 'no-outbound', windowMs, spanMs };
      return { kind: 'two-way', windowMs, spanMs };
    }
    return { kind: 'no-media', windowMs, spanMs };
  }
  if (inBytes === 0) return { kind: 'no-inbound', windowMs, spanMs };
  if (outBytes === 0) return { kind: 'no-outbound', windowMs, spanMs };
  return { kind: 'two-way', windowMs, spanMs };
}

/** Median of a numeric list, or null when the list is empty. */
export function median(values = []) {
  const nums = values.map(Number).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[mid] : Math.round((nums[mid - 1] + nums[mid]) / 2);
}

/** Setup durations the plan tracks: ring to answer, answer to join, join to first media. */
export function computeSetupDurations(timeline = {}) {
  const at = (name) => {
    const value = Number(timeline?.[name]);
    return Number.isFinite(value) ? value : null;
  };
  const ring = at('ring_sent');
  const acked = at('ring_acked');
  const accepted = at('accepted');
  const joined = at('joined');
  const media = at('first_media');
  const diff = (a, b) => (a !== null && b !== null && b >= a ? b - a : null);
  return {
    ringToAckMs: diff(ring, acked),
    ringToAnswerMs: diff(ring, accepted),
    answerToJoinMs: diff(accepted, joined),
    joinToFirstMediaMs: diff(joined, media)
  };
}

export class CallTelemetryStore {
  constructor({
    config = defaultCallReliabilityConfig(),
    now = () => Date.now(),
    maxCalls = 2000,
    maxSamplesPerCall = 120,
    maxEventsPerCall = 32
  } = {}) {
    this.config = config;
    this.now = now;
    this.maxCalls = maxCalls;
    this.maxSamplesPerCall = maxSamplesPerCall;
    this.maxEventsPerCall = maxEventsPerCall;
    this.calls = new Map();
  }

  get enabled() {
    return Boolean(this.config?.flags?.telemetry);
  }

  telemetryConfig() {
    return this.config?.telemetry || defaultCallReliabilityConfig().telemetry;
  }

  /** Create the per-call record when the call is initiated. */
  startCall({ callId, callerId, calleeId, callType, atMs } = {}) {
    if (!this.enabled || !callId) return null;
    try {
      const record = {
        callId: String(callId),
        callerId: callerId ? String(callerId) : null,
        calleeId: calleeId ? String(calleeId) : null,
        callType: callType ? String(callType) : null,
        startedAtMs: Number(atMs) || this.now(),
        endedAtMs: null,
        status: null,
        reason: CALL_END_REASON.UNKNOWN,
        timeline: {},
        samples: [],
        mosBand: 'unknown',
        mosCandidateBand: null,
        mosCandidateSinceMs: null,
        oneWay: { kind: 'unknown' }
      };
      this.calls.set(record.callId, record);
      this.evictIfNeeded();
      return record;
    } catch {
      return null;
    }
  }

  /** Record one timeline event; the first occurrence wins, so a resend never rewrites it. */
  markEvent(callId, event, atMs) {
    if (!this.enabled || !callId) return false;
    try {
      if (!TIMELINE_EVENTS.includes(event)) return false;
      const record = this.calls.get(String(callId));
      if (!record) return false;
      if (record.timeline[event] != null) return false;
      record.timeline[event] = Number(atMs) || this.now();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Whether this process holds a record for the call. The initiate route asks before it opens one:
   * `startCall` replaces a record rather than adding to it, so a repeat must open one only where a
   * request died before it could, and the row's existence is not the same fact as the record's.
   */
  hasRecord(callId) {
    if (!callId) return false;
    return this.calls.has(String(callId));
  }

  /**
   * Add one quality sample. MOS moves between bands only after the new band has held for
   * `mosHysteresisMs`, so a single bad sample cannot flap the reported quality.
   */
  addSample(callId, sample = {}) {
    if (!this.enabled || !callId) return null;
    try {
      const record = this.calls.get(String(callId));
      if (!record) return null;
      const atMs = Number(sample.atMs) || this.now();
      const entry = {
        atMs,
        mos: Number.isFinite(Number(sample.mos)) ? Number(sample.mos) : null,
        jitterMs: Number.isFinite(Number(sample.jitterMs)) ? Number(sample.jitterMs) : null,
        lossPct: Number.isFinite(Number(sample.lossPct)) ? Number(sample.lossPct) : null,
        rttMs: Number.isFinite(Number(sample.rttMs)) ? Number(sample.rttMs) : null,
        audioInBytes: Number.isFinite(Number(sample.audioInBytes)) ? Number(sample.audioInBytes) : 0,
        audioOutBytes: Number.isFinite(Number(sample.audioOutBytes)) ? Number(sample.audioOutBytes) : 0,
        audioInLevel: Number.isFinite(Number(sample.audioInLevel)) ? Number(sample.audioInLevel) : null,
        audioOutLevel: Number.isFinite(Number(sample.audioOutLevel)) ? Number(sample.audioOutLevel) : null
      };
      record.samples.push(entry);
      if (record.samples.length > this.maxSamplesPerCall) record.samples.shift();
      this.applyMosHysteresis(record, entry);
      const windowMs = Number(this.telemetryConfig().oneWayAudioWindowMs) || 6000;
      record.oneWay = detectOneWayAudio(record.samples, windowMs);
      return { mosBand: record.mosBand, oneWay: record.oneWay };
    } catch {
      return null;
    }
  }

  applyMosHysteresis(record, entry) {
    if (entry.mos === null) return;
    const band = mosBand(entry.mos);
    const hysteresisMs = Number(this.telemetryConfig().mosHysteresisMs) || 0;
    if (record.mosBand === 'unknown') {
      record.mosBand = band;
      record.mosCandidateBand = null;
      record.mosCandidateSinceMs = null;
      return;
    }
    if (band === record.mosBand) {
      record.mosCandidateBand = null;
      record.mosCandidateSinceMs = null;
      return;
    }
    if (record.mosCandidateBand !== band) {
      record.mosCandidateBand = band;
      record.mosCandidateSinceMs = entry.atMs;
      return;
    }
    if (entry.atMs - (record.mosCandidateSinceMs || 0) >= hysteresisMs) {
      record.mosBand = band;
      record.mosCandidateBand = null;
      record.mosCandidateSinceMs = null;
    }
  }

  /** Close the record with the reason code the caller derived from the call itself. */
  finishCall(callId, { status, reason, endedAtMs } = {}) {
    if (!this.enabled || !callId) return null;
    try {
      const record = this.calls.get(String(callId));
      if (!record) return null;
      record.endedAtMs = Number(endedAtMs) || this.now();
      record.status = status ? String(status) : record.status;
      record.reason = reason && CALL_END_REASON[reason] ? CALL_END_REASON[reason] : classifyEndReason({ status, endReason: reason });
      record.timeline.ended = record.timeline.ended ?? record.endedAtMs;
      return this.snapshot(record.callId);
    } catch {
      return null;
    }
  }

  /** One call as the app and the admin summary see it. */
  snapshot(callId) {
    try {
      const record = this.calls.get(String(callId));
      if (!record) return null;
      return {
        callId: record.callId,
        callType: record.callType,
        startedAtMs: record.startedAtMs,
        endedAtMs: record.endedAtMs,
        durationMs: record.endedAtMs ? Math.max(0, record.endedAtMs - record.startedAtMs) : null,
        status: record.status,
        reason: record.reason,
        timeline: { ...record.timeline },
        setup: computeSetupDurations(record.timeline),
        mosBand: record.mosBand,
        oneWay: { ...record.oneWay },
        sampleCount: record.samples.length
      };
    } catch {
      return null;
    }
  }

  /** Drop records older than the retention window. Cheap enough to call on a timer. */
  prune(atMs = this.now()) {
    if (!this.enabled) return 0;
    try {
      const days = Number(this.telemetryConfig().retentionDays) || 30;
      const cutoff = atMs - days * 24 * 60 * 60 * 1000;
      let removed = 0;
      for (const [callId, record] of this.calls) {
        if ((record.endedAtMs || record.startedAtMs) < cutoff) {
          this.calls.delete(callId);
          removed += 1;
        }
      }
      return removed;
    } catch {
      return 0;
    }
  }

  evictIfNeeded() {
    while (this.calls.size > this.maxCalls) {
      const oldest = this.calls.keys().next().value;
      if (oldest === undefined) return;
      this.calls.delete(oldest);
    }
  }

  /**
   * The admin view: how many calls ended for each reason, how fast setup was, and how much
   * of the media was bad. Alerts are produced here rather than in the app so one rule
   * decides when someone should look.
   */
  summary({ hours = 24, atMs = this.now() } = {}) {
    const windowHours = Math.max(1, Math.min(24 * 30, Number(hours) || 24));
    const since = atMs - windowHours * 60 * 60 * 1000;
    const inWindow = [...this.calls.values()].filter((record) => (record.endedAtMs || record.startedAtMs) >= since);
    const byReason = {};
    const ringToAnswer = [];
    const answerToJoin = [];
    const mosValues = [];
    let poorSamples = 0;
    let oneWayCalls = 0;
    let endedCalls = 0;
    for (const record of inWindow) {
      if (record.endedAtMs) {
        endedCalls += 1;
        byReason[record.reason] = (byReason[record.reason] || 0) + 1;
      }
      const setup = computeSetupDurations(record.timeline);
      if (setup.ringToAnswerMs !== null) ringToAnswer.push(setup.ringToAnswerMs);
      if (setup.answerToJoinMs !== null) answerToJoin.push(setup.answerToJoinMs);
      for (const sample of record.samples) {
        if (sample.mos !== null) {
          mosValues.push(sample.mos);
          if (mosBand(sample.mos) === 'poor') poorSamples += 1;
        }
      }
      if (record.oneWay.kind === 'no-inbound' || record.oneWay.kind === 'no-media') oneWayCalls += 1;
    }
    const sampleCount = mosValues.length;
    const poorRate = sampleCount ? poorSamples / sampleCount : 0;
    const avgMos = sampleCount ? mosValues.reduce((a, b) => a + b, 0) / sampleCount : null;
    const alerts = [];
    if (sampleCount >= 20 && poorRate >= 0.25) {
      alerts.push({
        code: 'CALL_QUALITY_POOR_RATE',
        severity: 'warning',
        message: `نسبة عينات جودة المكالمات السيئة ${Math.round(poorRate * 100)}% في آخر ${windowHours} ساعة`,
        value: Number(poorRate.toFixed(3))
      });
    }
    if (oneWayCalls >= 3) {
      alerts.push({
        code: 'CALL_ONE_WAY_AUDIO',
        severity: 'warning',
        message: `${oneWayCalls} مكالمة باتجاه صوت واحد في آخر ${windowHours} ساعة`,
        value: oneWayCalls
      });
    }
    return {
      enabled: this.enabled,
      windowHours,
      generatedAtMs: atMs,
      calls: inWindow.length,
      endedCalls,
      byReason,
      setup: {
        ringToAnswerMs: median(ringToAnswer),
        answerToJoinMs: median(answerToJoin)
      },
      quality: {
        samples: sampleCount,
        poorSampleRate: Number(poorRate.toFixed(3)),
        averageMos: avgMos === null ? null : Number(avgMos.toFixed(2)),
        oneWayAudioCalls: oneWayCalls
      },
      alerts
    };
  }
}
