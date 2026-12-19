import crypto from 'node:crypto';
import { createParticipantToken } from './livekitJwt.js';

export const CALL_TYPES = Object.freeze({
  AUDIO: 'AUDIO',
  VIDEO: 'VIDEO'
});

export const CALL_STATUS = Object.freeze({
  DIALING: 'DIALING',
  ACTIVE: 'ACTIVE',
  RECONNECTING: 'RECONNECTING',
  ENDED: 'ENDED',
  REJECTED: 'REJECTED',
  MISSED: 'MISSED',
  CANCELLED: 'CANCELLED',
  FAILED: 'FAILED',
  BLOCKED_BUDGET: 'BLOCKED_BUDGET'
});

export const TERMINAL_STATUSES = new Set([
  CALL_STATUS.ENDED,
  CALL_STATUS.REJECTED,
  CALL_STATUS.MISSED,
  CALL_STATUS.CANCELLED,
  CALL_STATUS.FAILED,
  CALL_STATUS.BLOCKED_BUDGET
]);
/**
 * The statuses a participant may name when it ends its own call.
 *
 * Everything else in CALL_STATUS is either non-terminal (DIALING, ACTIVE, RECONNECTING), the
 * server's own budget verdict (BLOCKED_BUDGET), or a status this route has no business writing.
 * POST /api/calls/:id/end used to copy `body.finalStatus` straight onto the call, so a client could
 * file any string it liked as the outcome, and that string is what the call log, the telemetry and
 * any later report read.
 */
export const CLIENT_END_STATUSES = new Set([
  CALL_STATUS.ENDED,
  CALL_STATUS.CANCELLED,
  CALL_STATUS.MISSED,
  CALL_STATUS.REJECTED,
  CALL_STATUS.FAILED
]);

export const DEFAULT_GOVERNANCE_CONFIG = Object.freeze({
  monthlyBudgetAmount: 1000.0,
  currencyCode: 'EGP',
  alertThreshold1Percent: 50,
  alertThreshold2Percent: 80,
  hardStopAt100Percent: true,
  maxCallDurationMinutes: 30,
  perUserDailyCallLimitMinutes: 60,
  perUserDailyVideoLimitMinutes: 30,
  monthlyVideoLimitMinutes: 2000,
  disableVideoKeepAudioOnly: false,
  audioCostPerParticipantMinute: 0.02,
  videoCostPerParticipantMinute: 0.08,
  rateLimitCallsPerMinute: 5,
  alertFailureRatePercent: 30,
  alertMaxConcurrentCalls: 25,
  alertSingleUserDailyMinutes: 120,
  exemptUserIds: [],
  blockedUserIds: []
});

/**
 * What `maxCallDurationMinutes: 0` means.
 *
 * The owner decided on 2026-12-08 that 0 means no cap: an operator who sets 0 gets an uncapped
 * call length, and that is the reading used by default. The other reading - 0 falls back to the
 * 30-minute default cap - stays reachable with CALL_DURATION_ZERO_MEANS=default, so this can be
 * turned back by configuration rather than by reverting the change.
 */
export const CALL_DURATION_ZERO_MEANS_UNLIMITED = 'unlimited';
export const CALL_DURATION_ZERO_MEANS_DEFAULT_CAP = 'default';

/**
 * How long an uncapped call's participant token may live. This is a token lifetime, not a call
 * cap: before this, an uncapped call got the 120-second floor of the capped formula and the
 * token expired two minutes in, which is a cap of two minutes dressed as "no cap".
 */
export const UNCAPPED_TOKEN_TTL_SECONDS = 6 * 60 * 60;

export function callDurationZeroMeans(env = process.env) {
  const raw = String(env?.CALL_DURATION_ZERO_MEANS || '').trim().toLowerCase();
  return raw === CALL_DURATION_ZERO_MEANS_DEFAULT_CAP
    ? CALL_DURATION_ZERO_MEANS_DEFAULT_CAP
    : CALL_DURATION_ZERO_MEANS_UNLIMITED;
}

/**
 * One resolution of the duration cap, so the charge, the sweep, the token and the number the app
 * shows can never disagree about whether a cap exists. `enabled: false` means no cap at all.
 */
export function resolveCallDurationLimit(
  minutes,
  {
    zeroMeans = callDurationZeroMeans(),
    defaultMinutes = DEFAULT_GOVERNANCE_CONFIG.maxCallDurationMinutes
  } = {}
) {
  const raw = Number(minutes);
  if (raw === 0 && zeroMeans !== CALL_DURATION_ZERO_MEANS_DEFAULT_CAP) {
    return { enabled: false, minutes: 0, ms: null };
  }
  const asked = raw === 0 ? Number(defaultMinutes) : raw;
  // A negative or unparseable setting is not "unlimited": it falls back to the default cap,
  // because a bad number must never be the thing that removes the bound.
  const usable = Number.isFinite(asked) && asked > 0 ? asked : Number(defaultMinutes);
  const enabled = Number.isFinite(usable) && usable > 0;
  return {
    enabled,
    minutes: enabled ? usable : 0,
    ms: enabled ? usable * 60 * 1000 : null
  };
}

export class CallEngineError extends Error {
  constructor(code, message, statusCode = 400, details = {}) {
    super(message);
    this.name = 'CallEngineError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

function getDayKey(tsMs) {
  return new Date(tsMs).toISOString().slice(0, 10);
}

function getMonthKey(tsMs) {
  return new Date(tsMs).toISOString().slice(0, 7);
}

export class AuthoritativeCallEngine {
  constructor({
    livekitUrl = 'wss://livekit.example.invalid',
    apiKey = 'dev_key',
    apiSecret = 'dev_secret_change_me',
    roomCloser = async () => ({ ok: true }),
    // The provider's own answer to "who is in this room right now". Used by the abandoned-call
    // sweep below, which is the only end-of-call decision that cannot wait for a client heartbeat
    // or a webhook: those are exactly the two things that are missing when both parties vanish.
    roomPresence = null,
    nowProvider = () => Date.now(),
    coinsPerMinute = 5,
    initialState = null,
    zeroDurationMeans = null,
    honestConnected = true,
    rejoinWindowMs = 30000,
    zombieTimeoutMs = 60000
  } = {}) {
    this.livekitUrl = livekitUrl;
    this.apiKey = apiKey;
    this.apiSecret = apiSecret;
    // Coins charged per started connected minute, billed by the server from the
    // authoritative acceptedAt clock. Caller pays; the callee is never charged.
    this.coinsPerMinute = Number.isFinite(Number(coinsPerMinute)) ? Math.max(0, Math.trunc(Number(coinsPerMinute))) : 5;
    this.roomCloser = roomCloser;
    this.roomPresence = typeof roomPresence === 'function' ? roomPresence : null;
    // Always on, and deliberately not a reliability flag. The flags in callReliability.js are
    // behaviour changes an operator turns on; this one is the stop on a call that nobody is on any
    // more, and a switch that ships off is the same as no stop at all. Its numbers are the only
    // configurable part.
    this.abandonment = {
      quietMs: 120_000,
      probeIntervalMs: 60_000,
      emptyProbes: 2,
      maxProbesPerSweep: 20
    };
    // Per call: when the provider was last asked, and how many consecutive answers said the room
    // was empty. A call's entry is dropped the moment the provider says someone is there.
    this.abandonmentProbes = new Map();
    this.now = nowProvider;
    // Server-observed presence decides what is billed. On (the production default) a client's own
    // CONNECTED/RECONNECTING claim can neither start, stop nor pause a charge: the free part of a
    // reconnect is only the time after the last moment the server itself saw a participant, from a
    // heartbeat it authenticated or a provider webhook. Off is the old lenient behaviour, kept for
    // harnesses and local work.
    this.honestConnected = honestConnected !== false;
    this.reconnectWindows = {
      rejoinWindowMs: Number.isFinite(Number(rejoinWindowMs)) && Number(rejoinWindowMs) >= 0 ? Number(rejoinWindowMs) : 30000,
      zombieTimeoutMs: Number.isFinite(Number(zombieTimeoutMs)) && Number(zombieTimeoutMs) > 0 ? Number(zombieTimeoutMs) : 60000
    };
    // What `maxCallDurationMinutes: 0` means for this engine. An explicit value wins, so tests
    // and a future admin setting can pin it; otherwise it comes from CALL_DURATION_ZERO_MEANS.
    this.zeroDurationMeans = zeroDurationMeans === CALL_DURATION_ZERO_MEANS_DEFAULT_CAP
      ? CALL_DURATION_ZERO_MEANS_DEFAULT_CAP
      : zeroDurationMeans === CALL_DURATION_ZERO_MEANS_UNLIMITED
        ? CALL_DURATION_ZERO_MEANS_UNLIMITED
        : callDurationZeroMeans();

    this.config = {
      ...DEFAULT_GOVERNANCE_CONFIG,
      ...(initialState?.config || {}),
      exemptUserIds: [...(initialState?.config?.exemptUserIds || [])],
      blockedUserIds: [...(initialState?.config?.blockedUserIds || [])]
    };
    this.calls = new Map();
    // The rest of the current month, reduced to the fields the caps read (see PostgresCallStore
    // loadState). They are not calls the engine acts on - they are already finished - they exist so
    // the monthly budget and the per-user caps still count a whole month without a whole month of
    // payloads being held in memory.
    this.usageRows = [];
    this.alerts = [];
    this.callLogs = [];
    this.rateLimits = new Map(); // userId -> number[] timestamps
    this.admission = { enabled: false, maxConcurrentCalls: 0 };
    // The server's publish cap for a call, or null (see setPublishCap).
    this.publishCap = null;
    this.providerErrors = []; // timestamps of provider issues
    this._pendingAlerts = [];
    this._pendingLogs = [];

    if (initialState) {
      this.hydrateState(initialState);
    }
  }

  /**
   * Admission control. Off by default. When on and a cap is set, a NEW call is refused fast
   * with a clear answer once that many calls are in progress. Calls already running are
   * never touched: this only runs inside initiateCall.
   */
  /**
   * The reconnect policy, set once at boot from the call-reliability config. `honestConnected`
   * is the switch: on, billing reads server evidence; off, it believes the client.
   */
  /**
   * The abandoned-call thresholds. Set once at boot; every value is clamped, because a typo in an
   * environment must not be able to make the platform end live calls in a tight loop.
   */
  setAbandonmentPolicy({ quietMs = null, probeIntervalMs = null, emptyProbes = null, maxProbesPerSweep = null } = {}) {
    const num = (value, min, max, fallback) => {
      const parsed = Number(value);
      if (!Number.isFinite(parsed)) return fallback;
      return Math.min(max, Math.max(min, Math.round(parsed)));
    };
    this.abandonment = {
      quietMs: num(quietMs, 60_000, 3_600_000, this.abandonment.quietMs),
      probeIntervalMs: num(probeIntervalMs, 15_000, 1_800_000, this.abandonment.probeIntervalMs),
      emptyProbes: num(emptyProbes, 1, 10, this.abandonment.emptyProbes),
      maxProbesPerSweep: num(maxProbesPerSweep, 1, 500, this.abandonment.maxProbesPerSweep)
    };
    return this.abandonment;
  }

  setReconnectPolicy({ honestConnected = null, rejoinWindowMs = null, zombieTimeoutMs = null } = {}) {
    if (honestConnected != null) this.honestConnected = Boolean(honestConnected);
    if (Number.isFinite(Number(rejoinWindowMs)) && Number(rejoinWindowMs) >= 0) {
      this.reconnectWindows.rejoinWindowMs = Number(rejoinWindowMs);
    }
    if (Number.isFinite(Number(zombieTimeoutMs)) && Number(zombieTimeoutMs) > 0) {
      this.reconnectWindows.zombieTimeoutMs = Number(zombieTimeoutMs);
    }
  }

  /**
   * A participant was seen by the server itself: an authenticated heartbeat, or a provider webhook
   * with its own event time. This is the only thing a reconnect may be free for, so it is recorded
   * on the call the moment it arrives rather than being asked for later.
   */
  noteServerObservation({ callId, uid = null, atMs = null, source = 'heartbeat' } = {}) {
    const call = this.calls.get(callId);
    if (!call) return null;
    const observedAt = Number.isFinite(Number(atMs)) && Number(atMs) > 0 ? Number(atMs) : this.now();
    if (call.lastServerObservationAt == null || observedAt > call.lastServerObservationAt) {
      call.lastServerObservationAt = observedAt;
      call.lastServerObservationSource = String(source);
    }
    if (uid != null && String(uid)) {
      const key = String(uid);
      const previous = Number((call.observedAtByUid || {})[key] || 0);
      call.observedAtByUid = { ...(call.observedAtByUid || {}), [key]: Math.max(previous, observedAt) };
      // The first sighting of each participant, kept separately: the meter starts when the room is
      // real, which is when both of them have been seen in it.
      if (!Number((call.firstObservedAtByUid || {})[key] || 0)) {
        call.firstObservedAtByUid = { ...(call.firstObservedAtByUid || {}), [key]: observedAt };
      }
    }
    return { ...call };
  }

  /**
   * When the meter starts. A call is not billable because a callee tapped accept: it is billable
   * because two people were in a room. So the clock starts at the first moment the server has seen
   * both participants, and a callee who accepts and never joins costs the caller nothing.
   *
   * Two fallbacks, both in the direction of billing rather than gifting, so a restart or a missed
   * webhook can overcharge by minutes but can never hand out a free call: no observation at all
   * bills from `acceptedAt`, and the lenient clock bills from `acceptedAt` always.
   */
  _billableStartMs(call) {
    const acceptedAt = Number(call.acceptedAt || 0);
    if (!this.honestConnected) return acceptedAt;
    const byUid = call.firstObservedAtByUid || {};
    const callerFirst = Number(byUid[String(call.callerId)] || 0);
    const calleeFirst = Number(byUid[String(call.calleeId)] || 0);
    if (callerFirst > 0 && calleeFirst > 0) return Math.max(acceptedAt, callerFirst, calleeFirst);
    // Nobody has been seen: no evidence either way, so bill as before rather than give the call away.
    if (!callerFirst && !calleeFirst) return acceptedAt;
    // The callee has been seen, so the room is real even when the payer's own heartbeat never
    // arrives. That heartbeat is the client's own timer, and a client that simply never posts it
    // would otherwise be invisible to the meter - which made more server evidence mean a smaller
    // bill. The payer's clock starts at the moment the callee was first seen.
    if (calleeFirst > 0) return Math.max(acceptedAt, calleeFirst);
    // A caller seen with no callee is still an empty room: nobody joined, and that is not a call.
    return null;
  }

  /**
   * Where the billable clock stops while a reconnect is open: the last moment the server itself saw
   * a participant. Everything after that is free, because the server has no evidence anyone was
   * there - and it is free only until the state expires, so it cannot run for a whole call.
   */
  _reconnectGapEnd(call, nowMs) {
    const observed = Number(call.lastServerObservationAt || 0);
    if (observed > 0) return Math.min(nowMs, observed);
    // No observation at all is not evidence of anything, so it buys no free time: a caller that
    // claims RECONNECTING at the moment it is accepted and never beats would otherwise be free end
    // to end. With no evidence the clock stops now, which bills the window instead of gifting it.
    return nowMs;
  }

  /**
   * Where a call that ended during a reconnect is recorded as ending. Never before the minutes
   * already charged, so the log cannot say 2 minutes for a call that billed 20.
   */
  _reconnectEndAt(call, nowMs) {
    const gapEnd = this._reconnectGapEnd(call, nowMs);
    const chargedUntil = Number(call.acceptedAt || 0) + Number(call.billedMinutes || 0) * 60000;
    return Math.max(Number(call.acceptedAt || 0), Math.min(nowMs, Math.max(gapEnd, chargedUntil)));
  }

  setAdmission({ enabled = false, maxConcurrentCalls = 0 } = {}) {
    const cap = Math.floor(Number(maxConcurrentCalls));
    this.admission = { enabled: Boolean(enabled), maxConcurrentCalls: Number.isFinite(cap) && cap > 0 ? cap : 0 };
  }

  /**
   * How many calls one account may have outgoing at the same time. Set once at boot from
   * CALL_MAX_OUTGOING_PER_USER (default 1). Calls already running are never touched: this only
   * refuses a NEW one.
   */
  setOutgoingLimit({ maxOutgoingPerUser = 1 } = {}) {
    const cap = Math.floor(Number(maxOutgoingPerUser));
    this.outgoingLimit = { maxOutgoingPerUser: Number.isFinite(cap) && cap > 0 ? cap : 1 };
  }

  /**
   * The publish cap this engine puts in every call token, or null.
   *
   * Set once at boot from `livekitCost.js`, which resolves it from `LIVEKIT_COST_CAPS_ENABLED`. Null
   * is the flag-off path and mints the token this engine minted before the cap existed: the cap is
   * not a second code path in the call, it is one more field in the metadata the token already
   * carries.
   */
  setPublishCap(cap = null) {
    this.publishCap = cap && Number(cap.maxWidth) > 0 && Number(cap.maxHeight) > 0
      ? {
          maxWidth: Number(cap.maxWidth),
          maxHeight: Number(cap.maxHeight),
          maxBitrateBps: Math.max(0, Number(cap.maxBitrateBps) || 0),
          maxFramerate: Math.max(0, Number(cap.maxFramerate) || 0)
        }
      : null;
  }

  _outgoingCallCount(uid) {
    let n = 0;
    for (const call of this.calls.values()) {
      if (call.callerId !== String(uid)) continue;
      if (call.status === CALL_STATUS.DIALING || call.status === CALL_STATUS.ACTIVE || call.status === CALL_STATUS.RECONNECTING) n++;
    }
    return n;
  }

  /** The caller's own DIALING call to this callee, when a repeat is of the call that is ringing. */
  _dialingCallTo(callerId, calleeId) {
    for (const call of this.calls.values()) {
      if (call.status !== CALL_STATUS.DIALING) continue;
      if (String(call.callerId) !== String(callerId)) continue;
      if (String(call.calleeId) !== String(calleeId)) continue;
      return call;
    }
    return null;
  }

  _inProgressCallCount() {
    let n = 0;
    for (const call of this.calls.values()) {
      if (call.status === CALL_STATUS.DIALING || call.status === CALL_STATUS.ACTIVE || call.status === CALL_STATUS.RECONNECTING) n++;
    }
    return n;
  }

  hydrateState(initialState) {
    if (!initialState || typeof initialState !== 'object') return;
    if (initialState.config) {
      this.config = {
        ...DEFAULT_GOVERNANCE_CONFIG,
        ...initialState.config,
        exemptUserIds: [...(initialState.config.exemptUserIds || [])],
        blockedUserIds: [...(initialState.config.blockedUserIds || [])]
      };
    }
    if (Array.isArray(initialState.calls)) {
      this.calls.clear();
      for (const c of initialState.calls) {
        if (c?.callId) this.calls.set(c.callId, { ...c });
      }
    }
    if (Array.isArray(initialState.usageRows)) {
      // A row that is also a loaded call would be counted twice by the caps.
      this.usageRows = initialState.usageRows
        .filter((row) => row?.callId && !this.calls.has(row.callId))
        .map((row) => ({ ...row }));
    }
    if (Array.isArray(initialState.alerts)) {
      this.alerts = initialState.alerts.map((a) => ({ ...a }));
    }
    if (Array.isArray(initialState.callLogs)) {
      this.callLogs = initialState.callLogs.map((l) => ({ ...l }));
    }
  }

  drainPendingAlerts() {
    if (this._pendingAlerts.length === 0) return [];
    const items = [...this._pendingAlerts];
    this._pendingAlerts.length = 0;
    return items;
  }

  drainPendingLogs() {
    if (this._pendingLogs.length === 0) return [];
    const items = [...this._pendingLogs];
    this._pendingLogs.length = 0;
    return items;
  }

  exportState() {
    return {
      config: this.getConfig(),
      calls: Array.from(this.calls.values()),
      callLogs: [...this.callLogs],
      alerts: [...this.alerts]
    };
  }

  getConfig() {
    return {
      ...this.config,
      exemptUserIds: [...this.config.exemptUserIds],
      blockedUserIds: [...this.config.blockedUserIds]
    };
  }

  updateConfig(patch) {
    if (!patch || typeof patch !== 'object') {
      throw new CallEngineError('INVALID_CONFIG', 'إعدادات غير صالحة', 400);
    }
    const next = { ...this.config };
    const numFields = [
      'monthlyBudgetAmount',
      'alertThreshold1Percent',
      'alertThreshold2Percent',
      'maxCallDurationMinutes',
      'perUserDailyCallLimitMinutes',
      'perUserDailyVideoLimitMinutes',
      'monthlyVideoLimitMinutes',
      'audioCostPerParticipantMinute',
      'videoCostPerParticipantMinute',
      'rateLimitCallsPerMinute',
      'alertFailureRatePercent',
      'alertMaxConcurrentCalls',
      'alertSingleUserDailyMinutes'
    ];
    for (const key of numFields) {
      if (patch[key] !== undefined) {
        const val = Number(patch[key]);
        if (!Number.isFinite(val) || val < 0) {
          throw new CallEngineError('INVALID_CONFIG', `قيمة غير صالحة للحقل ${key}`, 400);
        }
        next[key] = val;
      }
    }
    if (next.alertThreshold1Percent > next.alertThreshold2Percent) {
      throw new CallEngineError('INVALID_CONFIG', 'العتبة الأولى يجب أن تكون أقل من أو تساوي العتبة الثانية', 400);
    }
    if (patch.currencyCode !== undefined) {
      next.currencyCode = String(patch.currencyCode).trim().slice(0, 8) || 'EGP';
    }
    if (patch.hardStopAt100Percent !== undefined) {
      next.hardStopAt100Percent = Boolean(patch.hardStopAt100Percent);
    }
    if (patch.disableVideoKeepAudioOnly !== undefined) {
      next.disableVideoKeepAudioOnly = Boolean(patch.disableVideoKeepAudioOnly);
    }
    if (Array.isArray(patch.exemptUserIds)) {
      next.exemptUserIds = Array.from(new Set(patch.exemptUserIds.map(String).filter(Boolean)));
    }
    if (Array.isArray(patch.blockedUserIds)) {
      next.blockedUserIds = Array.from(new Set(patch.blockedUserIds.map(String).filter(Boolean)));
    }
    this.config = next;
    return this.getConfig();
  }

  /**
   * The one place the call duration cap is resolved. `enabled: false` means no cap at all, which
   * is what `maxCallDurationMinutes: 0` means unless CALL_DURATION_ZERO_MEANS=default.
   */
  callDurationLimit() {
    return resolveCallDurationLimit(this.config.maxCallDurationMinutes, {
      zeroMeans: this.zeroDurationMeans
    });
  }

  /** Participant token lifetime. An uncapped call gets a ceiling, never the 120-second floor. */
  _tokenTtlSeconds() {
    const limit = this.callDurationLimit();
    return limit.enabled ? Math.max(120, limit.minutes * 60 + 60) : UNCAPPED_TOKEN_TTL_SECONDS;
  }

  /** What the room's duration limit is: 0 means no limit, which is how the app already reads it. */
  _maxDurationSeconds() {
    const limit = this.callDurationLimit();
    return limit.enabled ? Math.round(limit.minutes * 60) : 0;
  }

  _checkAndRecordRateLimit(userId, nowMs) {
    const windowMs = 60_000;
    const recent = (this.rateLimits.get(userId) || []).filter((t) => nowMs - t < windowMs);
    if (recent.length >= this.config.rateLimitCallsPerMinute) {
      this._emitAlert({
        code: 'ABNORMAL_USAGE_SPIKE',
        severity: 'WARNING',
        title: 'تجاوز حد طلبات إنشاء المكالمات',
        message: `المستخدم ${userId} حاول إنشاء أكثر من ${this.config.rateLimitCallsPerMinute} مكالمات خلال دقيقة واحدة.`,
        dedupKey: `rate_${userId}_${Math.floor(nowMs / 300_000)}`,
        nowMs
      });
      throw new CallEngineError(
        'RATE_LIMITED',
        'تم تجاوز الحد المسموح لمحاولات الاتصال في الدقيقة. يرجى الانتظار قليلاً.',
        429
      );
    }
    recent.push(nowMs);
    this.rateLimits.set(userId, recent);
  }

  /** What a call is costing so far, using the same rate the end-of-call estimate uses. */
  _estimatedCostFor(call, minutes) {
    const rate = call.callType === CALL_TYPES.VIDEO
      ? this.config.videoCostPerParticipantMinute
      : this.config.audioCostPerParticipantMinute;
    return Number(((Number(minutes) || 0) * 2 * rate).toFixed(4));
  }

  _computeUsageStats(nowMs) {
    const todayKey = getDayKey(nowMs);
    const todayStartMs = Date.parse(`${todayKey}T00:00:00.000Z`);
    const monthKey = getMonthKey(nowMs);
    // The month is a window, not a label: minutes are counted by when they were used, the same rule
    // the daily cap follows below. Keying a call on the month it was accepted in gave away every
    // minute a call used after midnight on the last day of the month, and the store loads rows by
    // updated_at, so the row was there to count - the engine was the half that ignored it.
    //
    // The boundary is UTC and it is the server's, not an offset carried on the session: an offset
    // a client can set would let a user move their own day and month boundaries inside a money
    // control, and every other money window in this codebase is keyed on UTC.
    const monthStartMs = Date.parse(`${monthKey}-01T00:00:00.000Z`);
    const monthEndMs = Date.UTC(Number(monthKey.slice(0, 4)), Number(monthKey.slice(5, 7)), 1);

    let monthlyCost = 0;
    let dailyCost = 0;
    let monthlyVideoMinutes = 0;
    let todayTotalMinutes = 0;
    let monthlyTotalMinutes = 0;
    let totalAudioMinutes = 0;
    let totalVideoMinutes = 0;
    let activeCallsCount = 0;

    const userDailyMinutes = new Map();
    const userDailyVideoMinutes = new Map();
    const userMonthlyStats = new Map();

    // The loaded calls first, then the compact month rows the store could not keep as payloads. The
    // same loop, the same arithmetic: a finished call contributes exactly what it would have
    // contributed as a full row.
    const usageSource = this.usageRows.length > 0
      ? [...this.calls.values(), ...this.usageRows]
      : this.calls.values();
    for (const call of usageSource) {
      const refTs = call.acceptedAt || call.initiatedAt;
      const live = call.status === CALL_STATUS.ACTIVE || call.status === CALL_STATUS.RECONNECTING;
      // A call in progress counts while it runs, not only when it ends. Summing the finished
      // duration meant a live call read as nothing against the daily limit and the monthly budget
      // it was spending, so both governors were blind exactly where the money was going.
      const durMin = live ? this._connectedMs(call, nowMs) / 60000 : (call.connectedDurationSeconds || 0) / 60;
      const callCost = live ? this._estimatedCostFor(call, durMin) : (call.estimatedCost || 0);

      if (live) {
        activeCallsCount++;
      }

      // Where the call's minutes ended, so the month and the day can each take their share of a
      // call that spans a boundary instead of one of them claiming all of it.
      const windowEndMs = live ? nowMs : refTs + (call.connectedDurationSeconds || 0) * 1000;
      const monthOverlapMs = Math.max(0, Math.min(windowEndMs, monthEndMs) - Math.max(refTs, monthStartMs));
      const monthMin = durMin > 0 ? Math.min(durMin, monthOverlapMs / 60000) : 0;
      if (monthMin > 0) {
        const monthCost = durMin > 0 ? callCost * (monthMin / durMin) : 0;
        monthlyCost += monthCost;
        monthlyTotalMinutes += monthMin;
        if (call.callType === CALL_TYPES.VIDEO) {
          monthlyVideoMinutes += monthMin;
        }
        for (const [uid, uname] of [[call.callerId, call.callerName], [call.calleeId, call.calleeName]]) {
          const prev = userMonthlyStats.get(uid) || { userId: uid, userName: uname, totalMinutes: 0, estimatedCost: 0, callCount: 0 };
          prev.totalMinutes += monthMin;
          prev.estimatedCost += monthCost / 2;
          if (call.status === CALL_STATUS.ENDED || call.status === CALL_STATUS.ACTIVE) {
            prev.callCount += 1;
          }
          userMonthlyStats.set(uid, prev);
        }
      }

      // Minutes belong to the day they were used, not to the day the call was accepted. A call
      // accepted at 23:50 and still running at 00:30 used 10 minutes yesterday and 30 today; keying
      // on the acceptance day put all 40 in yesterday, so the daily limit and the video limit both
      // read zero just after midnight while the call kept billing. Every governor reads these maps,
      // so the overlap is computed once, here.
      const overlapMs = Math.max(0, Math.min(windowEndMs, todayStartMs + 86400000) - Math.max(refTs, todayStartMs));
      const todayMin = durMin > 0 ? Math.min(durMin, overlapMs / 60000) : 0;
      if (todayMin > 0) {
        dailyCost += durMin > 0 ? callCost * (todayMin / durMin) : 0;
        todayTotalMinutes += todayMin;
        for (const uid of [call.callerId, call.calleeId]) {
          userDailyMinutes.set(uid, (userDailyMinutes.get(uid) || 0) + todayMin);
          if (call.callType === CALL_TYPES.VIDEO) {
            userDailyVideoMinutes.set(uid, (userDailyVideoMinutes.get(uid) || 0) + todayMin);
          }
        }
      }

      if (call.callType === CALL_TYPES.AUDIO) {
        totalAudioMinutes += durMin;
      } else {
        totalVideoMinutes += durMin;
      }
    }

    return {
      todayKey,
      monthKey,
      monthlyCost,
      dailyCost,
      monthlyVideoMinutes,
      todayTotalMinutes,
      monthlyTotalMinutes,
      totalAudioMinutes,
      totalVideoMinutes,
      activeCallsCount,
      userDailyMinutes,
      userDailyVideoMinutes,
      userMonthlyStats
    };
  }

  _emitAlert({ code, severity, title, message, dedupKey, nowMs }) {
    if (dedupKey && this.alerts.some((a) => a.dedupKey === dedupKey)) {
      return;
    }
    const alert = {
      id: `alert_${crypto.randomUUID()}`,
      code,
      severity,
      title,
      message,
      dedupKey,
      createdAt: nowMs,
      acknowledged: false
    };
    this.alerts.unshift(alert);
    this._pendingAlerts.push({ ...alert });
    if (this.alerts.length > 200) {
      this.alerts.length = 200;
    }
  }

  _evaluateAlerts(nowMs) {
    const stats = this._computeUsageStats(nowMs);
    const budget = this.config.monthlyBudgetAmount;
    if (budget > 0) {
      const pct = (stats.monthlyCost / budget) * 100;
      if (pct >= 100) {
        this._emitAlert({
          code: 'BUDGET_100_STOP',
          severity: 'CRITICAL',
          title: 'تم استهلاك 100% من ميزانية المكالمات الشهرية',
          message: `وصلت التكلفة الشهرية إلى ${stats.monthlyCost.toFixed(2)} ${this.config.currencyCode} من أصل ${budget.toFixed(2)}.`,
          dedupKey: `b100_${stats.monthKey}`,
          nowMs
        });
      } else if (pct >= this.config.alertThreshold2Percent) {
        this._emitAlert({
          code: 'BUDGET_THRESHOLD_2',
          severity: 'HIGH',
          title: `تنبيه ميزانية: الوصول إلى ${this.config.alertThreshold2Percent}%`,
          message: `استهلاك الشهر الحالي بلغ ${pct.toFixed(1)}% (${stats.monthlyCost.toFixed(2)} ${this.config.currencyCode}).`,
          dedupKey: `b2_${stats.monthKey}_${this.config.alertThreshold2Percent}`,
          nowMs
        });
      } else if (pct >= this.config.alertThreshold1Percent) {
        this._emitAlert({
          code: 'BUDGET_THRESHOLD_1',
          severity: 'WARNING',
          title: `تنبيه ميزانية: الوصول إلى ${this.config.alertThreshold1Percent}%`,
          message: `استهلاك الشهر الحالي بلغ ${pct.toFixed(1)}% (${stats.monthlyCost.toFixed(2)} ${this.config.currencyCode}).`,
          dedupKey: `b1_${stats.monthKey}_${this.config.alertThreshold1Percent}`,
          nowMs
        });
      }
    }

    if (this.config.monthlyVideoLimitMinutes > 0 &&
      stats.monthlyVideoMinutes >= this.config.monthlyVideoLimitMinutes * 0.85) {
      this._emitAlert({
        code: 'APPROACHING_VIDEO_LIMIT',
        severity: 'WARNING',
        title: 'اقتراب الحد الشهري لمكالمات الفيديو',
        message: `تم استهلاك ${stats.monthlyVideoMinutes.toFixed(1)} دقيقة فيديو من الحد الشهري ${this.config.monthlyVideoLimitMinutes}.`,
        dedupKey: `vlim_${stats.monthKey}`,
        nowMs
      });
    }

    if (stats.activeCallsCount >= this.config.alertMaxConcurrentCalls) {
      this._emitAlert({
        code: 'HIGH_CONCURRENCY',
        severity: 'HIGH',
        title: 'ارتفاع غير معتاد في المكالمات المتزامنة',
        message: `عدد المكالمات النشطة حالياً وصل إلى ${stats.activeCallsCount}.`,
        dedupKey: `conc_${stats.todayKey}_${Math.floor(nowMs / 600_000)}`,
        nowMs
      });
    }

    for (const [uid, mins] of stats.userDailyMinutes.entries()) {
      if (mins >= this.config.alertSingleUserDailyMinutes) {
        this._emitAlert({
          code: 'USER_EXCESSIVE_CONSUMPTION',
          severity: 'WARNING',
          title: 'استهلاك غير طبيعي من مستخدم',
          message: `المستخدم ${uid} استهلك ${mins.toFixed(1)} دقيقة اليوم.`,
          dedupKey: `usr_${uid}_${stats.todayKey}`,
          nowMs
        });
      }
    }

    const recentCalls = Array.from(this.calls.values()).filter((c) => nowMs - c.initiatedAt <= 3_600_000);
    if (recentCalls.length >= 5) {
      const failedCount = recentCalls.filter((c) => c.status === CALL_STATUS.FAILED).length;
      const failPct = (failedCount / recentCalls.length) * 100;
      if (failPct >= this.config.alertFailureRatePercent) {
        this._emitAlert({
          code: 'HIGH_FAILURE_RATE',
          severity: 'CRITICAL',
          title: 'ارتفاع نسبة فشل المكالمات',
          message: `نسبة فشل المكالمات خلال الساعة الأخيرة بلغت ${failPct.toFixed(0)}%.`,
          dedupKey: `fail_${Math.floor(nowMs / 900_000)}`,
          nowMs
        });
      }
    }
  }

  _checkCallAllowance(callerId, calleeId, requestedType, nowMs) {
    if (this.config.blockedUserIds.includes(callerId)) {
      throw new CallEngineError('USER_CALLS_DISABLED', 'تم إيقاف صلاحية إجراء المكالمات لهذا الحساب.', 403);
    }
    if (this.config.blockedUserIds.includes(calleeId)) {
      throw new CallEngineError('CALLEE_CALLS_DISABLED', 'الطرف الآخر غير متاح لاستقبال المكالمات حالياً.', 403);
    }

    const isExempt = this.config.exemptUserIds.includes(callerId);
    const stats = this._computeUsageStats(nowMs);

    if (!isExempt && this.config.hardStopAt100Percent && this.config.monthlyBudgetAmount > 0 &&
      stats.monthlyCost >= this.config.monthlyBudgetAmount) {
      this._evaluateAlerts(nowMs);
      throw new CallEngineError(
        'BUDGET_EXCEEDED',
        'تم إيقاف إنشاء المكالمات مؤقتاً لاستهلاك 100% من الميزانية الشهرية.',
        402,
        { monthlyCost: stats.monthlyCost, monthlyBudgetAmount: this.config.monthlyBudgetAmount }
      );
    }

    let effectiveCallType = requestedType;
    let downgradedToAudio = false;

    if (requestedType === CALL_TYPES.VIDEO && this.config.disableVideoKeepAudioOnly && !isExempt) {
      effectiveCallType = CALL_TYPES.AUDIO;
      downgradedToAudio = true;
    }

    if (!isExempt && this.config.perUserDailyCallLimitMinutes > 0) {
      const usedToday = stats.userDailyMinutes.get(callerId) || 0;
      if (usedToday >= this.config.perUserDailyCallLimitMinutes) {
        throw new CallEngineError(
          'USER_DAILY_LIMIT',
          `وصلت إلى الحد اليومي للمكالمات (${this.config.perUserDailyCallLimitMinutes} دقيقة).`,
          429
        );
      }
    }

    if (effectiveCallType === CALL_TYPES.VIDEO && !isExempt) {
      const userVideoToday = stats.userDailyVideoMinutes.get(callerId) || 0;
      if (this.config.perUserDailyVideoLimitMinutes > 0 && userVideoToday >= this.config.perUserDailyVideoLimitMinutes) {
        if (this.config.disableVideoKeepAudioOnly) {
          effectiveCallType = CALL_TYPES.AUDIO;
          downgradedToAudio = true;
        } else {
          throw new CallEngineError(
            'USER_VIDEO_DAILY_LIMIT',
            `وصلت إلى الحد اليومي لمكالمات الفيديو (${this.config.perUserDailyVideoLimitMinutes} دقيقة).`,
            429
          );
        }
      }
      if (this.config.monthlyVideoLimitMinutes > 0 && stats.monthlyVideoMinutes >= this.config.monthlyVideoLimitMinutes) {
        effectiveCallType = CALL_TYPES.AUDIO;
        downgradedToAudio = true;
      }
    }

    return { effectiveCallType, downgradedToAudio };
  }

  /**
   * Creates a 1-on-1 call session in DIALING state (duration=0, cost=0).
   * Billing NEVER starts during dialing/ringing.
   */
  initiateCall({ callerId, callerName, calleeId, calleeName, callType = CALL_TYPES.AUDIO }) {
    const nowMs = this.now();
    if (!callerId || !calleeId) {
      throw new CallEngineError('INVALID_PARTICIPANTS', 'معرّف المتصل والمستقبل مطلوبان', 400);
    }
    if (callerId === calleeId) {
      throw new CallEngineError('SELF_CALL_FORBIDDEN', 'لا يمكن الاتصال بنفس الحساب', 400);
    }
    if (callType !== CALL_TYPES.AUDIO && callType !== CALL_TYPES.VIDEO) {
      throw new CallEngineError('INVALID_CALL_TYPE', 'نوع مكالمة غير مدعوم', 400);
    }

    if (this.admission.enabled && this.admission.maxConcurrentCalls > 0 &&
        this._inProgressCallCount() >= this.admission.maxConcurrentCalls) {
      throw new CallEngineError(
        'SERVER_OVERLOAD',
        'الخدمة مزدحمة الآن. حاول مرة تانية بعد قليل، مكالمتك لم تبدأ ولم يُخصم منك شيء.',
        503,
        { retryAfterSeconds: 15 }
      );
    }
    // One outgoing call at a time per account: a double tap or a second ring would otherwise tie
    // up two calls, bill two minutes and leave one of them ringing nobody.
    const outgoingLimit = this.outgoingLimit?.maxOutgoingPerUser || 1;
    if (this._outgoingCallCount(callerId) >= outgoingLimit) {
      // A repeat of an initiate that landed is the call that is already ringing: one tap is one
      // call, and a client whose connection dropped after the server committed would otherwise read
      // CALL_ALREADY_IN_PROGRESS as "your call did not start". A different callee, or a call already
      // answered, is still the refusal below.
      const repeat = this._dialingCallTo(callerId, calleeId);
      if (repeat) return this._repeatInitiateResult(repeat);
      throw new CallEngineError(
        'CALL_ALREADY_IN_PROGRESS',
        'عندك مكالمة شغّالة بالفعل. اقفلها الأول وبعدين ابدأ مكالمة جديدة، مفيش حاجة اتخصمت.',
        409
      );
    }
    this._checkAndRecordRateLimit(callerId, nowMs);
    const { effectiveCallType, downgradedToAudio } = this._checkCallAllowance(callerId, calleeId, callType, nowMs);

    const callId = `call_${crypto.randomUUID()}`;
    const roomName = `ayer_1on1_${callId}`;

    const canPublishSources = effectiveCallType === CALL_TYPES.VIDEO
      ? ['microphone', 'camera']
      : ['microphone'];

    const { token, expiresAtMs } = createParticipantToken({
      apiKey: this.apiKey,
      apiSecret: this.apiSecret,
      identity: callerId,
      name: callerName || callerId,
      roomName,
      ttlSeconds: this._tokenTtlSeconds(),
      canPublishSources,
      publishCap: this.publishCap,
      metadata: { callId, role: 'caller', callType: effectiveCallType },
      nowSec: Math.floor(nowMs / 1000)
    });

    const record = {
      callId,
      roomName,
      callerId: String(callerId),
      callerName: String(callerName || callerId),
      calleeId: String(calleeId),
      calleeName: String(calleeName || calleeId),
      callType: effectiveCallType,
      requestedCallType: callType,
      downgradedToAudio,
      status: CALL_STATUS.DIALING,
      initiatedAt: nowMs,
      acceptedAt: null,
      endedAt: null,
      reconnectingStartedAt: null,
      pendingPeerLeaveAt: null,
      ringAckedAt: null,
      disconnectedGapMs: 0,
      // Server-observed presence, and per participant. Null means the server has never seen a
      // participant on this call, which is exactly what a room nobody joined looks like.
      lastServerObservationAt: null,
      lastServerObservationSource: null,
      observedAtByUid: {},
      firstObservedAtByUid: {},
      connectedDurationSeconds: 0,
      billedMinutes: 0,
      estimatedCost: 0,
      currencyCode: this.config.currencyCode,
      failureReason: null,
      finalized: false
    };

    this.calls.set(callId, record);
    this._evaluateAlerts(nowMs);

    return {
      call: { ...record },
      livekitUrl: this.livekitUrl,
      token,
      expiresAtMs,
      maxDurationSeconds: this._maxDurationSeconds()
    };
  }

  /**
   * The answer to a repeated initiate: the call that exists, with a freshly minted join token, in
   * the same shape `initiateCall` answers with. Nothing is created, no allowance is consumed and no
   * rate-limit slot is spent, because the caller's second request is the same call.
   */
  _repeatInitiateResult(record) {
    const { token, expiresAtMs } = createParticipantToken({
      apiKey: this.apiKey,
      apiSecret: this.apiSecret,
      identity: record.callerId,
      name: record.callerName || record.callerId,
      roomName: record.roomName,
      ttlSeconds: this._tokenTtlSeconds(),
      canPublishSources: record.callType === CALL_TYPES.VIDEO
        ? ['microphone', 'camera']
        : ['microphone'],
      publishCap: this.publishCap,
      metadata: { callId: record.callId, role: 'caller', callType: record.callType },
      nowSec: Math.floor(this.now() / 1000)
    });
    return {
      call: { ...record },
      livekitUrl: this.livekitUrl,
      token,
      expiresAtMs,
      maxDurationSeconds: this._maxDurationSeconds(),
      duplicate: true
    };
  }

  /** The call this account is already in, if any: the one accepted and not yet finished. */
  _inProgressCallFor(uid, excludeCallId = null) {
    const target = String(uid || '');
    if (!target) return null;
    for (const candidate of this.calls.values()) {
      if (candidate.callId === excludeCallId) continue;
      if (candidate.status !== CALL_STATUS.ACTIVE && candidate.status !== CALL_STATUS.RECONNECTING) continue;
      if (String(candidate.callerId) === target || String(candidate.calleeId) === target) return candidate;
    }
    return null;
  }

  /**
   * Callee accepts the call -> authoritative billing clock starts strictly NOW (acceptedAt).
   */
  acceptCall({ callId, calleeId }) {
    const nowMs = this.now();
    const call = this.calls.get(callId);
    if (!call) {
      throw new CallEngineError('CALL_NOT_FOUND', 'المكالمة غير موجودة', 404);
    }
    if (call.calleeId !== String(calleeId)) {
      throw new CallEngineError('FORBIDDEN_PARTICIPANT', 'غير مصرح لك بقبول هذه المكالمة', 403);
    }
    if (TERMINAL_STATUSES.has(call.status)) {
      throw new CallEngineError('CALL_ALREADY_ENDED', 'انتهت هذه المكالمة بالفعل', 409);
    }

    // One accepted call per participant. A person is in one room, so a second accept cannot make
    // two rooms real - it only made two callers pay for one. The later accept is refused and its
    // call keeps ringing until the ring timeout ends it as MISSED, which charges nothing: the room
    // it was paying for was never occupied by two people.
    const busy = this._inProgressCallFor(call.calleeId, call.callId) || this._inProgressCallFor(call.callerId, call.callId);
    if (busy) {
      throw new CallEngineError(
        'CALL_ALREADY_IN_PROGRESS',
        'أحد الطرفين في مكالمة أخرى',
        409,
        { callId: busy.callId }
      );
    }

    if (call.status === CALL_STATUS.DIALING) {
      call.status = CALL_STATUS.ACTIVE;
      call.acceptedAt = nowMs;
    }

    const canPublishSources = call.callType === CALL_TYPES.VIDEO
      ? ['microphone', 'camera']
      : ['microphone'];

    const { token, expiresAtMs } = createParticipantToken({
      apiKey: this.apiKey,
      apiSecret: this.apiSecret,
      identity: call.calleeId,
      name: call.calleeName,
      roomName: call.roomName,
      ttlSeconds: this._tokenTtlSeconds(),
      canPublishSources,
      publishCap: this.publishCap,
      metadata: { callId, role: 'callee', callType: call.callType },
      nowSec: Math.floor(nowMs / 1000)
    });

    this._evaluateAlerts(nowMs);
    return {
      call: { ...call },
      livekitUrl: this.livekitUrl,
      token,
      expiresAtMs,
      maxDurationSeconds: this._maxDurationSeconds()
    };
  }

  issueReconnectToken({ callId, requesterId }) {
    const nowMs = this.now();
    const call = this.calls.get(callId);
    if (!call) {
      throw new CallEngineError('CALL_NOT_FOUND', 'المكالمة غير موجودة', 404);
    }
    const uid = String(requesterId);
    if (uid !== call.callerId && uid !== call.calleeId) {
      throw new CallEngineError('FORBIDDEN_ROOM_ACCESS', 'لا تملك صلاحية الانضمام إلى غرفة هذه المكالمة', 403);
    }
    if (TERMINAL_STATUSES.has(call.status)) {
      throw new CallEngineError('CALL_ALREADY_ENDED', 'انتهت المكالمة ولا يمكن إعادة الانضمام', 409);
    }

    const canPublishSources = call.callType === CALL_TYPES.VIDEO
      ? ['microphone', 'camera']
      : ['microphone'];

    const { token, expiresAtMs } = createParticipantToken({
      apiKey: this.apiKey,
      apiSecret: this.apiSecret,
      identity: uid,
      name: uid === call.callerId ? call.callerName : call.calleeName,
      roomName: call.roomName,
      ttlSeconds: 300,
      canPublishSources,
      publishCap: this.publishCap,
      metadata: { callId, role: uid === call.callerId ? 'caller' : 'callee', reconnect: true },
      nowSec: Math.floor(nowMs / 1000)
    });

    return { livekitUrl: this.livekitUrl, token, expiresAtMs };
  }

  reportConnectionState({ callId, actorId, state }) {
    const nowMs = this.now();
    const call = this.calls.get(callId);
    if (!call) {
      throw new CallEngineError('CALL_NOT_FOUND', 'المكالمة غير موجودة', 404);
    }
    if (String(actorId) !== call.callerId && String(actorId) !== call.calleeId) {
      throw new CallEngineError('FORBIDDEN_PARTICIPANT', 'مشارك غير مصرح له', 403);
    }
    if (TERMINAL_STATUSES.has(call.status) || !call.acceptedAt) {
      return { ...call };
    }

    if (state === 'RECONNECTING') {
      if (call.status !== CALL_STATUS.RECONNECTING) {
        call.status = CALL_STATUS.RECONNECTING;
        call.reconnectingStartedAt = nowMs;
      }
    } else if (state === 'CONNECTED') {
      if (call.status === CALL_STATUS.RECONNECTING && call.reconnectingStartedAt != null) {
        call.disconnectedGapMs += this.honestConnected
          ? Math.max(0, nowMs - this._reconnectGapEnd(call, nowMs))
          : Math.max(0, nowMs - call.reconnectingStartedAt);
        call.reconnectingStartedAt = null;
      }
      call.status = CALL_STATUS.ACTIVE;
    }
    return { ...call };
  }

  async rejectCall({ callId, actorId, reason = 'DECLINED' }) {
    const call = this.calls.get(callId);
    if (!call) {
      throw new CallEngineError('CALL_NOT_FOUND', 'المكالمة غير موجودة', 404);
    }
    if (String(actorId) !== call.calleeId && String(actorId) !== call.callerId) {
      throw new CallEngineError('FORBIDDEN_PARTICIPANT', 'مشارك غير مصرح له', 403);
    }
    const targetStatus = String(actorId) === call.calleeId ? CALL_STATUS.REJECTED : CALL_STATUS.CANCELLED;
    return this.endCall({ callId, actorId, finalStatus: targetStatus, reason });
  }

  /**
   * Idempotent call termination. Computes duration strictly from server timestamps:
   * (endedAt - acceptedAt - disconnectedGapMs). Client-sent duration is ignored.
   */
  /**
   * Connected milliseconds excluding reconnect gaps. This is the only clock the
   * money path may use.
   */
  _connectedMs(call, nowMs) {
    if (!call || call.acceptedAt == null) return 0;
    const startMs = this._billableStartMs(call);
    if (startMs == null) return 0;
    const fromMs = Math.max(Number(call.acceptedAt || 0), startMs);
    let gap = Number(call.disconnectedGapMs || 0);
    if (call.reconnectingStartedAt != null) {
      gap += this.honestConnected
        // Free only from the last moment the server saw a participant. A client that says
        // RECONNECTING while its heartbeat still arrives is charged for the difference, and one
        // that stops beating is charged up to its last observation and not a second further.
        ? Math.max(0, nowMs - this._reconnectGapEnd(call, nowMs))
        // Lenient: the client's claim is the clock. Harnesses and local work only.
        : Math.max(0, nowMs - call.reconnectingStartedAt);
    }
    return Math.max(0, nowMs - fromMs - gap);
  }

  /**
   * Returns the minute charges that are due but not yet confirmed. Pure: it never
   * mutates billedMinutes, so a failed ledger write is retried with the same
   * idempotency key instead of silently dropping revenue or double charging.
   */
  tickBilling({ nowMs = this.now(), callId = null, minOverdueMs = 0 } = {}) {
    const charges = [];
    if (!(this.coinsPerMinute > 0)) return charges;
    const calls = callId ? [this.calls.get(callId)].filter(Boolean) : this.calls.values();
    for (const call of calls) {
      // RECONNECTING is billed: it is a connected call the client says it cannot hear, not a call
      // that stopped. Skipping it was how a claim bought free minutes. The lenient clock keeps the
      // old behaviour, which is the whole reason it is not what production gets.
      if (call.status !== CALL_STATUS.ACTIVE) {
        if (!(this.honestConnected && call.status === CALL_STATUS.RECONNECTING)) continue;
      }
      if (call.finalized || call.acceptedAt == null) continue;
      // The cap lives here, in the meter, not only in the sweeper that ends the call. A charge and a
      // cap that are computed in two places disagree the moment the sweep is late or failing: the
      // meter billed 300 minutes on a call whose cap was 30 while the sweeper caught up.
      const durationLimit = this.callDurationLimit();
      const capMinutes = durationLimit.enabled ? Math.floor(durationLimit.ms / 60000) : Infinity;
      const elapsedMinutes = Math.min(
        Math.floor(this._connectedMs(call, nowMs) / 60000),
        capMinutes
      );
      const billed = Number(call.billedMinutes || 0);
      for (let minuteIndex = billed + 1; minuteIndex <= elapsedMinutes; minuteIndex += 1) {
        // Backstop sweeps skip minutes that are still inside their normal window: the
        // per-call timer owns those, and charging them here would put the burst back.
        if (minOverdueMs > 0) {
          const dueAtMs = Number(call.acceptedAt) + minuteIndex * 60000;
          if (nowMs - dueAtMs < minOverdueMs) continue;
        }
        charges.push({
          callId: call.callId,
          callerId: call.callerId,
          calleeId: call.calleeId,
          minuteIndex,
          amount: this.coinsPerMinute
        });
      }
    }
    return charges;
  }

  confirmBilled(callId, minuteIndex) {
    const call = this.calls.get(callId);
    if (!call) return false;
    const next = Math.trunc(Number(minuteIndex) || 0);
    call.billedMinutes = Math.max(Number(call.billedMinutes || 0), next);
    return true;
  }

  /**
   * `endedAtMs` lets a server-side ending be timestamped at the moment the decision was made
   * rather than at the moment the write happens. A call ended because a participant went
   * silent is billed up to the silence mark, not up to the sweep that noticed it.
   */
  async endCall({ callId, actorId, finalStatus = null, reason = null, systemOverride = false, endedAtMs = null }) {
    const wallClockMs = this.now();
    const explicitEnd = Number(endedAtMs);
    const nowMs = Number.isFinite(explicitEnd) && explicitEnd > 0
      ? Math.min(explicitEnd, wallClockMs)
      : wallClockMs;
    const call = this.calls.get(callId);
    if (!call) {
      throw new CallEngineError('CALL_NOT_FOUND', 'المكالمة غير موجودة', 404);
    }
    if (!systemOverride && String(actorId) !== call.callerId && String(actorId) !== call.calleeId) {
      throw new CallEngineError('FORBIDDEN_PARTICIPANT', 'غير مصرح بإنهاء هذه المكالمة', 403);
    }
    // The status a caller names becomes the recorded outcome of the call, so a participant may only
    // declare one of the terminal statuses. A server-side end (timeout, budget, admin action) passes
    // systemOverride and keeps its own vocabulary.
    if (!systemOverride && finalStatus != null && !CLIENT_END_STATUSES.has(String(finalStatus))) {
      throw new CallEngineError('INVALID_FINAL_STATUS', 'حالة الإنهاء غير معروفة', 400);
    }

    if (call.finalized && TERMINAL_STATUSES.has(call.status)) {
      return { call: { ...call }, alreadyFinalized: true };
    }

    if (call.reconnectingStartedAt != null) {
      if (this.honestConnected) {
        const recordedEnd = this._reconnectEndAt(call, nowMs);
        call.disconnectedGapMs += Math.max(0, nowMs - recordedEnd);
        call.endedAt = recordedEnd;
      } else {
        call.disconnectedGapMs += Math.max(0, nowMs - call.reconnectingStartedAt);
      }
      call.reconnectingStartedAt = null;
    }

    call.endedAt = nowMs;

    if (!call.acceptedAt) {
      // Never connected -> 0 duration, 0 cost
      call.connectedDurationSeconds = 0;
      call.estimatedCost = 0;
      call.status = finalStatus || (String(actorId) === call.calleeId ? CALL_STATUS.REJECTED : CALL_STATUS.MISSED);
      call.failureReason = reason;
    } else {
      // The recorded duration follows the same start the meter uses, so the log cannot claim talk
      // in a room that was never occupied by two people.
      const billableStartMs = this._billableStartMs(call);
      const rawConnectedMs = billableStartMs == null
        ? 0
        : Math.max(0, nowMs - Math.max(call.acceptedAt, billableStartMs) - call.disconnectedGapMs);
      const durationLimit = this.callDurationLimit();
      const boundedMs = durationLimit.enabled
        ? Math.min(rawConnectedMs, durationLimit.ms)
        : rawConnectedMs;
      const durationSec = Math.floor(boundedMs / 1000);
      call.connectedDurationSeconds = durationSec;

      // 2 participants in a 1-on-1 SFU room
      const ratePerParticipantMin = call.callType === CALL_TYPES.VIDEO
        ? this.config.videoCostPerParticipantMinute
        : this.config.audioCostPerParticipantMinute;
      const participantMinutes = (durationSec / 60) * 2;
      call.estimatedCost = Number((participantMinutes * ratePerParticipantMin).toFixed(4));
      call.status = finalStatus || CALL_STATUS.ENDED;
      call.failureReason = reason;
    }

    call.finalized = true;
    this._recordCompletedCallLog(call, nowMs);

    try {
      await this.roomCloser(call.roomName);
    } catch (err) {
      this.recordProviderError(err?.message || 'DeleteRoom failed');
    }

    this._evaluateAlerts(nowMs);
    return { call: { ...call }, alreadyFinalized: false };
  }

  _recordCompletedCallLog(call, nowMs) {
    if (!call?.callId || this.callLogs.some((entry) => entry.callId === call.callId)) {
      return;
    }
    const startTs = call.acceptedAt ?? call.initiatedAt;
    const endTs = call.endedAt ?? nowMs;
    const entry = {
      callId: call.callId,
      roomName: call.roomName,
      callType: call.callType,
      status: call.status,
      callerId: call.callerId,
      callerName: call.callerName,
      calleeId: call.calleeId,
      calleeName: call.calleeName,
      participants: [
        { userId: call.callerId, name: call.callerName, role: 'caller' },
        { userId: call.calleeId, name: call.calleeName, role: 'callee' }
      ],
      initiatedAt: call.initiatedAt,
      acceptedAt: call.acceptedAt,
      startedAt: startTs,
      endedAt: endTs,
      startedAtIso: new Date(startTs).toISOString(),
      endedAtIso: new Date(endTs).toISOString(),
      connectedDurationSeconds: call.connectedDurationSeconds || 0,
      // The minutes actually charged, next to the clamped duration. Without this the log said 1800s
      // for a call that billed 60 minutes, and that gap is what made the budget understate.
      billedMinutes: Number(call.billedMinutes || 0),
      disconnectedGapMs: call.disconnectedGapMs || 0,
      estimatedCost: call.estimatedCost || 0,
      currencyCode: call.currencyCode || this.config.currencyCode,
      failureReason: call.failureReason || null,
      loggedAt: nowMs
    };
    this.callLogs.unshift(entry);
    this._pendingLogs.push({ ...entry });
    if (this.callLogs.length > 2000) {
      this.callLogs.length = 2000;
    }
  }

  getCompletedCallLogs({ limit = 200, status = null, callType = null, userId = null } = {}) {
    const safeLimit = Math.max(1, Math.min(500, Number(limit) || 200));
    let filtered = this.callLogs;
    if (status) {
      const targetStatus = String(status).trim().toUpperCase();
      filtered = filtered.filter((entry) => entry.status === targetStatus);
    }
    if (callType) {
      const targetType = String(callType).trim().toUpperCase();
      filtered = filtered.filter((entry) => entry.callType === targetType);
    }
    if (userId) {
      const targetUser = String(userId).trim();
      filtered = filtered.filter((entry) =>
        entry.callerId === targetUser ||
        entry.calleeId === targetUser ||
        (Array.isArray(entry.participants) && entry.participants.some((p) => p.userId === targetUser))
      );
    }
    return {
      total: filtered.length,
      logs: filtered.slice(0, safeLimit).map((entry) => ({
        ...entry,
        participants: Array.isArray(entry.participants) ? entry.participants.map((p) => ({ ...p })) : []
      }))
    };
  }

  /**
   * Marks that a participant left the room but the room may still be recovering.
   *
   * LiveKit emits `participant_left` for a full reconnection too (the client leaves and comes
   * back), so with the grace flag on the webhook records the time instead of ending the call.
   * The sweeper ends it later if nobody comes back.
   */
  markPendingPeerLeave({ callId, nowMs = this.now() } = {}) {
    const call = this.calls.get(callId);
    if (!call || TERMINAL_STATUSES.has(call.status)) return null;
    call.pendingPeerLeaveAt = nowMs;
    return { ...call };
  }

  /**
   * The callee's device confirms the ring reached it. Used to stop push retries and, later, to
   * tell "nobody answered" apart from "the ring never arrived".
   */
  ackRing({ callId, actorId = null, nowMs = this.now() } = {}) {
    const call = this.calls.get(callId);
    if (!call) return null;
    if (actorId && String(actorId) !== call.calleeId && String(actorId) !== call.callerId) return null;
    if (call.ringAckedAt == null) {
      call.ringAckedAt = nowMs;
    }
    return { ...call };
  }

  /** A participant came back (or the room recovered): the pending leave no longer counts. */
  clearPendingPeerLeave({ callId } = {}) {
    const call = this.calls.get(callId);
    if (!call || call.pendingPeerLeaveAt == null) return null;
    call.pendingPeerLeaveAt = null;
    return { ...call };
  }

  /**
   * Prevents orphaned rooms when dialing times out or active calls exceed maxCallDurationMinutes.
   *
   * [peerLeaveGraceMs] is 0 unless the grace flag is on: with it at 0 the webhook path ends the
   * call itself, exactly as before, so this branch can never change today's behaviour.
   */
  async sweepStaleCalls({ dialingTimeoutMs = 45_000, peerLeaveGraceMs = 0 } = {}) {
    const nowMs = this.now();
    const durationLimit = this.callDurationLimit();
    const closed = [];
    const probeBudget = { count: 0 };
    const reconnectExpiryMs = Math.max(this.reconnectWindows.rejoinWindowMs, this.reconnectWindows.zombieTimeoutMs);
    for (const call of this.calls.values()) {
      if (TERMINAL_STATUSES.has(call.status)) continue;
      // A reconnect nobody came back from ends on its own, whether or not the state-machine flag is
      // on, and before the duration cap is considered. The silence is measured from the last thing
      // the server saw, so a client cannot hold a call open by saying it is reconnecting, and the
      // call is recorded as ending at that observation rather than at the sweep that noticed.
      if (call.status === CALL_STATUS.RECONNECTING && call.reconnectingStartedAt != null) {
        const lastEvidenceAt = Math.max(
          Number(call.reconnectingStartedAt || 0),
          Number(call.lastServerObservationAt || 0)
        );
        if (nowMs - lastEvidenceAt >= reconnectExpiryMs) {
          // A call the server never once observed a participant on ends with its own reason, so the
          // call log and the daily governor both see it. A free call that leaves no record is the same
          // hole in a different shape.
          const neverObserved = !(Number(call.lastServerObservationAt || 0) > 0);
          const res = await this.endCall({
            callId: call.callId,
            actorId: 'system',
            finalStatus: CALL_STATUS.ENDED,
            reason: neverObserved ? 'NEVER_JOINED' : 'RECONNECT_EXPIRED',
            systemOverride: true,
            endedAtMs: this.honestConnected && !neverObserved ? this._reconnectEndAt(call, nowMs) : nowMs
          });
          closed.push(res.call);
          continue;
        }
      }
      if (call.status === CALL_STATUS.ACTIVE) {
        // P4-1. The zombie and silence sweeps in callStateMachine.js need a client heartbeat, and the
        // client only beats when CALL_RELIABILITY_STATE_MACHINE is on, which ships off. So the stop on
        // a call that both parties walked away from cannot live behind that flag: it asks the provider
        // who is in the room, which needs nothing from either phone and nothing from the webhook that
        // went missing. See _sweepAbandonedCall for the thresholds and the two-probe rule.
        const abandoned = await this._sweepAbandonedCall(call, nowMs, probeBudget);
        if (abandoned) {
          const res = await this.endCall({
            callId: call.callId,
            actorId: 'system',
            finalStatus: CALL_STATUS.ENDED,
            reason: abandoned.reason,
            systemOverride: true,
            // Billed up to the last moment the server had evidence anyone was there, not up to this
            // sweep: the minutes after that are exactly the ones nobody was present for.
            endedAtMs: abandoned.endedAtMs
          });
          closed.push(res.call);
          continue;
        }
      }
      if (call.status === CALL_STATUS.DIALING && nowMs - call.initiatedAt >= dialingTimeoutMs) {
        const res = await this.endCall({
          callId: call.callId,
          actorId: 'system',
          finalStatus: CALL_STATUS.MISSED,
          reason: 'RING_TIMEOUT',
          systemOverride: true
        });
        closed.push(res.call);
      } else if (
        peerLeaveGraceMs > 0 &&
        call.pendingPeerLeaveAt != null &&
        nowMs - call.pendingPeerLeaveAt >= peerLeaveGraceMs
      ) {
        const res = await this.endCall({
          callId: call.callId,
          actorId: 'system',
          finalStatus: CALL_STATUS.ENDED,
          reason: 'PEER_LEFT_TIMEOUT',
          systemOverride: true
        });
        closed.push(res.call);
      } else if (call.acceptedAt && durationLimit.enabled) {
        // The cap is measured on the billable clock, so a reconnect gap can never be used to hold
        // a call past its own limit.
        const elapsedMs = this._connectedMs(call, nowMs);
        if (elapsedMs >= durationLimit.ms) {
          const res = await this.endCall({
            callId: call.callId,
            actorId: 'system',
            finalStatus: CALL_STATUS.ENDED,
            reason: 'MAX_DURATION_LIMIT',
            systemOverride: true
          });
          closed.push(res.call);
        }
      }
    }
    return closed;
  }

  /**
   * P4-1: is this ACTIVE call still a call at all?
   *
   * The money leak this closes: when both parties vanish and the LiveKit webhook is late or lost,
   * nothing ended the call. The state-machine sweeps need a client heartbeat, the client only beats
   * when a flag that ships off is on, and sweepStaleCalls itself only ended an ACTIVE call at
   * maxCallDurationMinutes - which the owner may set to 0, meaning no cap at all. So tickBilling kept
   * charging every minute until the balance ran out.
   *
   * What it does instead: once the server has had no evidence of a participant for `quietMs`, it asks
   * the provider who is in the room. That answer needs nothing from either phone and nothing from the
   * webhook that went missing. Two consecutive empty answers `probeIntervalMs` apart end the call at
   * the last moment the server had evidence, so the minutes nobody was present for are not billed.
   *
   * What it deliberately does not do:
   *  - it never ends a call the provider says has a participant in it;
   *  - it never ends a call on a failed probe. A provider we cannot reach is not a provider that says
   *    the room is empty, and guessing here would hang up live calls during an outage;
   *  - it does not touch maxCallDurationMinutes. A no-cap setting is the owner's choice; this is a
   *    stop that does not depend on the cap existing.
   */
  async _sweepAbandonedCall(call, nowMs, probeBudget) {
    if (!this.roomPresence) return null;
    const callId = String(call?.callId || '');
    if (!callId) return null;
    const lastEvidenceAt = Math.max(
      Number(call.lastServerObservationAt || 0),
      Number(call.acceptedAt || 0)
    );
    // A call the server has never seen anyone in is judged from the moment it was accepted: that is
    // the only start there is.
    if (!(lastEvidenceAt > 0)) return null;
    if (nowMs - lastEvidenceAt < this.abandonment.quietMs) return null;
    const state = this.abandonmentProbes.get(callId) || { lastProbeAt: 0, emptyCount: 0, lastError: null };
    if (nowMs - Number(state.lastProbeAt || 0) < this.abandonment.probeIntervalMs) return null;
    if (probeBudget && probeBudget.count >= this.abandonment.maxProbesPerSweep) return null;
    if (probeBudget) probeBudget.count += 1;
    state.lastProbeAt = nowMs;
    this.abandonmentProbes.set(callId, state);

    let answer = null;
    try {
      answer = await this.roomPresence(call.roomName, { callId });
    } catch (err) {
      state.lastError = String(err?.message || err || 'presence probe failed').slice(0, 200);
      return null;
    }
    if (!answer || answer.ok !== true) {
      // Unreachable, unauthorised, timed out: no evidence either way, so no ending. The next sweep
      // asks again; the call keeps billing until the cap or the balance, which is the state we
      // started from and not a reason to hang up on someone.
      state.lastError = String(answer?.error || answer?.status || 'presence probe unavailable').slice(0, 200);
      return null;
    }
    state.lastError = null;
    const participants = Array.isArray(answer.participants) ? answer.participants : [];
    if (participants.length > 0) {
      // The provider saw someone. That is server evidence, so it refreshes the clock the reconnect
      // path bills against and the next probe waits another quiet window.
      state.emptyCount = 0;
      this.noteServerObservation({ callId, atMs: nowMs, source: 'provider_presence' });
      return null;
    }
    state.emptyCount = Number(state.emptyCount || 0) + 1;
    if (state.emptyCount < this.abandonment.emptyProbes) return null;
    this.abandonmentProbes.delete(callId);
    return {
      callId,
      reason: 'ABANDONED_NO_PARTICIPANTS',
      status: CALL_STATUS.ENDED,
      endedAtMs: lastEvidenceAt,
      emptyProbes: state.emptyCount,
      lastError: state.lastError || null
    };
  }

  recordProviderError(message) {    const nowMs = this.now();
    this.providerErrors.push(nowMs);
    this._emitAlert({
      code: 'PROVIDER_CONNECTION_ERROR',
      severity: 'CRITICAL',
      title: 'تنبيه مشكلة في مزود الاتصال (LiveKit)',
      message: String(message || 'تعذر الاتصال بخادم الوسائط'),
      dedupKey: `prov_${Math.floor(nowMs / 300_000)}`,
      nowMs
    });
  }

  acknowledgeAlert(alertId) {
    const found = this.alerts.find((a) => a.id === alertId);
    if (!found) return null;
    found.acknowledged = true;
    return { ...found };
  }

  getMonitoringSnapshot() {
    const nowMs = this.now();
    const todayKey = getDayKey(nowMs);
    const stats = this._computeUsageStats(nowMs);

    const allCalls = Array.from(this.calls.values()).sort((a, b) => b.initiatedAt - a.initiatedAt);
    const todayCalls = allCalls.filter((c) => getDayKey(c.acceptedAt || c.initiatedAt) === todayKey);

    const successfulCalls = allCalls.filter((c) => c.status === CALL_STATUS.ENDED && c.connectedDurationSeconds > 0);
    const totalSuccessfulDurationSec = successfulCalls.reduce((acc, c) => acc + c.connectedDurationSeconds, 0);

    const topConsumingUsers = Array.from(stats.userMonthlyStats.values())
      .sort((a, b) => b.totalMinutes - a.totalMinutes)
      .slice(0, 10)
      .map((u) => ({
        ...u,
        totalMinutes: Number(u.totalMinutes.toFixed(2)),
        estimatedCost: Number(u.estimatedCost.toFixed(2))
      }));

    const budgetAmount = this.config.monthlyBudgetAmount;
    const budgetUsedPercent = budgetAmount > 0
      ? Number(((stats.monthlyCost / budgetAmount) * 100).toFixed(1))
      : 0;

    return {
      todayCallsCount: todayCalls.length,
      todayAudioCallsCount: todayCalls.filter((c) => c.callType === CALL_TYPES.AUDIO).length,
      todayVideoCallsCount: todayCalls.filter((c) => c.callType === CALL_TYPES.VIDEO).length,
      activeCallsCount: stats.activeCallsCount,
      totalAudioMinutes: Number(stats.totalAudioMinutes.toFixed(2)),
      totalVideoMinutes: Number(stats.totalVideoMinutes.toFixed(2)),
      averageCallDurationSeconds: successfulCalls.length > 0
        ? Math.round(totalSuccessfulDurationSec / successfulCalls.length)
        : 0,
      successfulCallsCount: successfulCalls.length,
      failedCallsCount: allCalls.filter((c) => c.status === CALL_STATUS.FAILED).length,
      rejectedCallsCount: allCalls.filter((c) => c.status === CALL_STATUS.REJECTED).length,
      missedCallsCount: allCalls.filter((c) => c.status === CALL_STATUS.MISSED || c.status === CALL_STATUS.CANCELLED).length,
      todayConsumptionMinutes: Number(stats.todayTotalMinutes.toFixed(2)),
      monthlyConsumptionMinutes: Number(stats.monthlyTotalMinutes.toFixed(2)),
      dailyEstimatedCost: Number(stats.dailyCost.toFixed(2)),
      monthlyEstimatedCost: Number(stats.monthlyCost.toFixed(2)),
      budgetUsedPercent,
      currencyCode: this.config.currencyCode,
      topConsumingUsers,
      callLogs: this.callLogs.length > 0 ? this.callLogs.slice(0, 200) : allCalls.slice(0, 200),
      completedCallsCount: this.callLogs.length,
      alerts: [...this.alerts],
      config: this.getConfig()
    };
  }
}
