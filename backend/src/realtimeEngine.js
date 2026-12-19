import crypto from 'node:crypto';
import { createParticipantToken } from './livekitJwt.js';
import { CallEngineError } from './callEngine.js';

export const MATCH_COSTS = Object.freeze({
  VIDEO: 3,
  VOICE: 2,
  TEXT: 1
});

/**
 * What one non-ANY filter costs on top of the base price, for the gender filter and the country
 * filter alike.
 *
 * One number, because three places spend it: `calculateMatchCost` charges it, the match path
 * gives the gender half back when the filter could not be applied (H146), and the pricing view
 * publishes it so the app can show it (`pricingCatalog.js`). A second literal anywhere is how a
 * shown price and a charged price drift apart, and this one had three definitions.
 */
export const MATCH_FILTER_SURCHARGE_COINS = 2;

/**
 * Matching quality (`MATCH_QUALITY_ENABLED`): two things this queue never had, and the numbers they
 * run on. Both are off by default, and off is the queue exactly as it was - no partner is
 * remembered, no candidate is aged, and the scan order is the boost-then-join-time sort.
 *
 * `relaxAfterMs` is when a waiting account stops refusing a partner who never declared a gender at
 * all - the one refusal that can leave a filtered deck waiting for ever, because a side that never
 * set a gender arrives as ANY and no filter it did not set can ever be met. A partner who declared
 * the wrong gender is still refused at any age: the promise a filter makes is the gender it names.
 *
 * The partner memory is a preference and never a block: the queue yields it when nothing else fits
 * (see joinMatchQueue), so remembering five people cannot leave someone waiting.
 *
 * What aging deliberately does **not** do is reorder the queue. A boost is bought with coins and no
 * refund path exists for it, so demoting one to a long waiter would quietly change what a buyer paid
 * for; among unboosted accounts the queue already serves the longest waiter first. If that trade
 * should change, it is a product decision with a price, not a quality flag.
 */
export const MATCH_QUALITY_DEFAULTS = Object.freeze({
  enabled: false,
  relaxAfterMs: 60_000,
  recentPartnerLimit: 5,
  recentPartnerTtlMs: 30 * 60 * 1000
});

export function calculateMatchCost({ chatType = 'VIDEO', genderFilter = 'ANY', countryFilter = 'ANY' }) {
  const normalizedType = String(chatType || 'VIDEO').toUpperCase();
  const base = MATCH_COSTS[normalizedType] ?? MATCH_COSTS.VIDEO;
  let cost = base;
  if (genderFilter && genderFilter !== 'ANY') cost += MATCH_FILTER_SURCHARGE_COINS;
  if (countryFilter && countryFilter !== 'ANY') cost += MATCH_FILTER_SURCHARGE_COINS;
  return cost;
}

/**
 * Where a shared live room points, decided by configuration and never by the app.
 *
 * The client built `https://ayer.app/live/<id>` itself. Nobody operating this product owns that
 * domain, so every link a user copied or sent was dead, and the address could only be corrected
 * by shipping a new build. It belongs to whoever runs the web front end, so it comes from
 * PUBLIC_SHARE_BASE_URL; when that is unset the room payload carries no share link and the app
 * offers none. A missing link is recoverable - an invented one is already in someone else's chat.
 *
 * Validated once, at construction, so a typo fails the deploy loudly instead of quietly turning
 * sharing off. An empty value means "not configured", which is a supported state.
 */
export function normalizeShareBaseUrl(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new CallEngineError('INVALID_SHARE_BASE_URL', 'PUBLIC_SHARE_BASE_URL ليس رابطاً صالحاً', 500);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new CallEngineError('INVALID_SHARE_BASE_URL', 'PUBLIC_SHARE_BASE_URL يجب أن يكون رابط http أو https', 500);
  }
  if (parsed.search || parsed.hash) {
    throw new CallEngineError('INVALID_SHARE_BASE_URL', 'PUBLIC_SHARE_BASE_URL لا يقبل معاملات أو مرساة', 500);
  }
  const path = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${path}`;
}

/** How long after a broadcast ends a late gift still reaches the host's diamond count. */
const STREAM_GIFT_DISPLAY_GRACE_MS = 60_000;

/**
 * How long the engine waits for a listener to finish before going on without it.
 *
 * The listener writes an audit row, and the webhook path answers LiveKit only after it returns. A
 * listener that throws is already harmless; one that never settles would hold that answer open
 * until LiveKit gives up and retries. Bounded, a stuck writer can cost the row, never the answer.
 */
const STREAM_ENDED_LISTENER_TIMEOUT_MS = 2_000;

export class RealtimeBroadcastAndMatchEngine {
  constructor({
    livekitUrl = '',
    apiKey = '',
    apiSecret = '',
    // `roomCloser(roomName, end)` closes a LiveKit room. The second argument is what the close is
    // for - `{ streamId, endedByRole, endedByUid }` - and a closer that does not care ignores it. It
    // exists so an ending can be observed where it happens (the engine's own call) instead of being
    // inferred from an HTTP answer, and so every end path reports the same shape.
    roomCloser = async () => ({ ok: true }),
    nowProvider = () => Date.now(),
    sessionRecorder = null,
    // Told once, after the engine ends a broadcast on its own initiative - a LiveKit webhook, or a
    // host's previous broadcast being replaced by a new one. Those ends happen inside the engine and
    // return nothing a route could write a trail from, so this is how the caller learns of them:
    // `onStreamEnded({ stream, path })`, best effort, never allowed to fail the ending.
    onStreamEnded = null,
    shareBaseUrl = ''
  } = {}) {
    this.livekitUrl = livekitUrl;
    // Where a shared room points, decided once by configuration (see normalizeShareBaseUrl).
    this.shareBaseUrl = normalizeShareBaseUrl(shareBaseUrl);
    this.apiKey = apiKey;
    this.apiSecret = apiSecret;
    this.roomCloser = roomCloser;
    this.now = nowProvider;
    this.sessionRecorder = sessionRecorder;
    this.onStreamEnded = onStreamEnded;

    this.matchQueue = new Map(); // uid -> queue entry
    this.activeMatches = new Map(); // matchId -> match object
    this.userActiveMatch = new Map(); // uid -> { matchId, partner, token, expiresAtMs, chatType, roomName }
    this.streams = new Map(); // streamId -> stream object
    // Hard cap on live broadcasts. Sam's decision (6 Dec 2026): over the cap a host waits in a
    // short queue and then gets a clear "busy" answer; the stream never starts and nothing is
    // charged. Calls behave differently on purpose - see docs/CAPACITY_LIMITS.md.
    this.streamAdmission = { enabled: false, maxConcurrentStreams: 0, queueTimeoutMs: 15_000 };
    // What a host's leave from a live room means. Off by default, in which case a host leave ends
    // the broadcast on the spot, exactly as it always has. On, the leave is recorded and the
    // stream ends only if the host does not come back inside graceMs (see sweepPendingHostLeave).
    this.streamHostGrace = { enabled: false, graceMs: 10_000 };
    // Whether an existing participant of a live room may be handed a fresh token (see
    // refreshStreamToken). Off by default: the endpoint answers 404 and mints nothing.
    this.streamTokenRefresh = { enabled: false };
    // Whether the host's app must keep saying it is still publishing, and how long a silence may
    // last before the broadcast is ended (see sweepSilentHosts). Off by default.
    this.streamHeartbeat = { enabled: false, silenceMs: 30_000 };
    // Matching quality: see setMatchQuality and MATCH_QUALITY_DEFAULTS. Off until the environment
    // turns it on, and off means the queue is exactly the queue it was.
    this.matchQuality = { ...MATCH_QUALITY_DEFAULTS };
    // uid -> [{ partnerUid, atMs }], newest first, at most recentPartnerLimit entries. Bounded,
    // pruned on read and swept once a minute, and forgotten on a restart exactly as the queue is.
    this.recentPartners = new Map();
    this.partnerMemorySweptAtMs = 0;
    // The server's publish caps by room kind, or null per kind (see setPublishCaps). Null is the
    // default and the flag-off path: a token with no cap in it, exactly as before.
    this.publishCaps = { call: null, match: null, stream: null };
  }

  setStreamTokenRefresh({ enabled = false } = {}) {
    this.streamTokenRefresh = { enabled: Boolean(enabled) };
    return this.streamTokenRefresh;
  }

  setStreamHeartbeat({ enabled = false, silenceMs = 30_000 } = {}) {
    this.streamHeartbeat = {
      enabled: Boolean(enabled) && Number(silenceMs) > 0,
      silenceMs: Math.max(0, Number(silenceMs) || 0)
    };
    return this.streamHeartbeat;
  }

  /**
   * Recent-partner memory and wait-time aging, one switch for both.
   *
   * The window is the aging half: how long an account must wait before it accepts a partner who
   * declared no gender, with the filter's surcharge refunded. A non-positive number falls back to the
   * default instead of being honoured, because a zero would age every account the moment it joined -
   * the aging would be off while the flag still read on.
   */
  setMatchQuality({
    enabled = false,
    relaxAfterMs = MATCH_QUALITY_DEFAULTS.relaxAfterMs,
    recentPartnerLimit = MATCH_QUALITY_DEFAULTS.recentPartnerLimit,
    recentPartnerTtlMs = MATCH_QUALITY_DEFAULTS.recentPartnerTtlMs
  } = {}) {
    const positive = (value, fallback) => {
      const n = Number(value);
      return Number.isFinite(n) && n > 0 ? n : fallback;
    };
    this.matchQuality = {
      enabled: Boolean(enabled),
      relaxAfterMs: positive(relaxAfterMs, MATCH_QUALITY_DEFAULTS.relaxAfterMs),
      recentPartnerLimit: Math.floor(positive(recentPartnerLimit, MATCH_QUALITY_DEFAULTS.recentPartnerLimit)),
      recentPartnerTtlMs: positive(recentPartnerTtlMs, MATCH_QUALITY_DEFAULTS.recentPartnerTtlMs)
    };
    // Off leaves no state behind: a switch turned off mid-run must not keep deciding anything, and
    // turning it back on starts from an empty memory rather than a stale one.
    if (!this.matchQuality.enabled) this.recentPartners.clear();
    return this.matchQuality;
  }

  setStreamHostGrace({ enabled = false, graceMs = 10_000 } = {}) {
    this.streamHostGrace = {
      enabled: Boolean(enabled) && Number(graceMs) > 0,
      graceMs: Math.max(0, Number(graceMs) || 0)
    };
    return this.streamHostGrace;
  }

  setStreamAdmission({ enabled = false, maxConcurrentStreams = 0, queueTimeoutMs = 15_000 } = {}) {
    this.streamAdmission = {
      enabled: Boolean(enabled) && Number(maxConcurrentStreams) > 0,
      maxConcurrentStreams: Math.max(0, Number(maxConcurrentStreams) || 0),
      queueTimeoutMs: Math.max(0, Number(queueTimeoutMs) || 0)
    };
    return this.streamAdmission;
  }

  /**
   * The publish caps this engine puts in the tokens it mints, by room kind, or null per kind.
   *
   * Set once at boot from `livekitCost.js` (`LIVEKIT_COST_CAPS_ENABLED`). Null for a kind mints the
   * token this engine minted before the cap existed. A viewer is never given one: it does not
   * publish, so there is nothing for it to cap.
   */
  setPublishCaps({ call = null, match = null, stream = null } = {}) {
    const normalise = (cap) => (cap && Number(cap.maxWidth) > 0 && Number(cap.maxHeight) > 0
      ? {
          maxWidth: Number(cap.maxWidth),
          maxHeight: Number(cap.maxHeight),
          maxBitrateBps: Math.max(0, Number(cap.maxBitrateBps) || 0),
          maxFramerate: Math.max(0, Number(cap.maxFramerate) || 0)
        }
      : null);
    this.publishCaps = { call: normalise(call), match: normalise(match), stream: normalise(stream) };
    return this.publishCaps;
  }

  _publishCapFor(kind) {
    return this.publishCaps?.[kind] || null;
  }

  liveStreamCount() {
    let count = 0;
    for (const s of this.streams.values()) if (s.status === 'LIVE') count += 1;
    return count;
  }

  /**
   * Waits for a broadcast slot, up to the configured timeout. Throws STREAM_CAPACITY_BUSY when the
   * wait runs out, so the app can tell the host to try again instead of leaving a spinner.
   */
  async admitBroadcastSlot({ timeoutMs = null, pollMs = 200, sleep = null } = {}) {
    const { enabled, maxConcurrentStreams } = this.streamAdmission;
    if (!enabled || maxConcurrentStreams <= 0) return { queuedMs: 0 };
    const wait = timeoutMs === null ? this.streamAdmission.queueTimeoutMs : Math.max(0, Number(timeoutMs) || 0);
    const nap = sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    const startedAt = Date.now();
    while (this.liveStreamCount() >= maxConcurrentStreams) {
      if (Date.now() - startedAt >= wait) {
        throw new CallEngineError(
          'STREAM_CAPACITY_BUSY',
          'في بثوث كتير دلوقتي. استنى شوية وحاول تبدأ البث تاني، مفيش حاجة اتخصمت.',
          503,
          { retryAfterSeconds: 30, queuedMs: Date.now() - startedAt }
        );
      }
      await nap(Math.min(pollMs, Math.max(1, wait - (Date.now() - startedAt))));
    }
    return { queuedMs: Date.now() - startedAt };
  }

  _mintToken({ identity, name, roomName, canPublish, canSubscribe = true, publishCap = null, metadata = {} }) {
    if (!this.apiKey || !this.apiSecret) {
      return {
        token: `pending_lk_${crypto.randomUUID().slice(0, 12)}`,
        expiresAtMs: this.now() + 300_000,
        livekitConfigured: false
      };
    }
    const issued = createParticipantToken({
      apiKey: this.apiKey,
      apiSecret: this.apiSecret,
      identity,
      name,
      roomName,
      ttlSeconds: 3600,
      canPublish,
      canSubscribe,
      canPublishData: true,
      publishCap,
      metadata,
      nowSec: Math.floor(this.now() / 1000)
    });
    return {
      ...issued,
      livekitConfigured: true
    };
  }

  _pruneStaleQueue(ttlMs = 90_000) {
    const cutoff = this.now() - ttlMs;
    const expired = [];
    for (const [uid, entry] of this.matchQueue.entries()) {
      if (entry.lastHeartbeatMs < cutoff) {
        this.matchQueue.delete(uid);
        expired.push({ uid, holdId: entry.holdId || null });
      }
    }
    return expired;
  }

  getActiveMatch(uid) {
    const existingMatch = this.userActiveMatch.get(uid);
    if (!existingMatch) return null;
    const m = this.activeMatches.get(existingMatch.matchId);
    if (m && m.status === 'ACTIVE') {
      return {
        status: 'MATCHED',
        ...existingMatch
      };
    }
    this.userActiveMatch.delete(uid);
    return null;
  }

  takeWaitingHoldId(uid) {
    const existing = this.matchQueue.get(uid);
    if (!existing) return null;
    this.matchQueue.delete(uid);
    return existing.holdId || null;
  }

  abortMatch(matchId) {
    const m = this.activeMatches.get(matchId);
    if (!m) return;
    m.status = 'ABORTED';
    m.endedAtMs = this.now();
    for (const pUid of m.participantIds) {
      this.userActiveMatch.delete(pUid);
    }
  }

  /** How long this entry has been waiting, in ms. */
  _waitMs(entry, nowMs = this.now()) {
    return Math.max(0, nowMs - (Number(entry?.joinedAtMs) || nowMs));
  }

  /**
   * The partners this account met inside the memory window, or null when there is nothing to skip
   * (the flag is off, or the account has met nobody recently). Reading prunes what has expired, so
   * the memory is bounded by the window rather than by uptime.
   */
  _recentPartnerUids(uid, nowMs = this.now()) {
    if (!this.matchQuality.enabled) return null;
    const list = this.recentPartners.get(uid);
    if (!list || !list.length) return null;
    const cutoff = nowMs - this.matchQuality.recentPartnerTtlMs;
    const fresh = list.filter((entry) => entry.atMs >= cutoff);
    if (fresh.length !== list.length) {
      if (fresh.length) this.recentPartners.set(uid, fresh);
      else this.recentPartners.delete(uid);
    }
    return fresh.length ? new Set(fresh.map((entry) => entry.partnerUid)) : null;
  }

  /** Remembers a pair in both directions. A no-op with the flag off, so off writes no state. */
  _recordPartners(uidA, uidB, nowMs = this.now()) {
    const limit = this.matchQuality.recentPartnerLimit;
    if (!this.matchQuality.enabled || limit <= 0 || !uidA || !uidB) return;
    const remember = (uid, partnerUid) => {
      const list = (this.recentPartners.get(uid) || []).filter((entry) => entry.partnerUid !== partnerUid);
      list.unshift({ partnerUid, atMs: nowMs });
      this.recentPartners.set(uid, list.slice(0, limit));
    };
    remember(uidA, uidB);
    remember(uidB, uidA);
  }

  /**
   * Drops accounts whose whole memory has expired. Once a minute, not once per join: the map holds
   * one small entry per account that matched inside the window, and a join happens up to hundreds of
   * times a second on a busy queue.
   */
  _sweepPartnerMemory(nowMs = this.now()) {
    if (!this.matchQuality.enabled) return;
    if (nowMs - this.partnerMemorySweptAtMs < 60_000) return;
    this.partnerMemorySweptAtMs = nowMs;
    const cutoff = nowMs - this.matchQuality.recentPartnerTtlMs;
    for (const [uid, list] of this.recentPartners.entries()) {
      const fresh = list.filter((entry) => entry.atMs >= cutoff);
      if (fresh.length) this.recentPartners.set(uid, fresh);
      else this.recentPartners.delete(uid);
    }
  }

  /**
   * Whether two queue entries may be paired.
   *
   * `relaxA`/`relaxB` waive that side's gender filter for one case only: the other side never
   * declared a gender at all. The caller sets it for a side that has waited past the aging window,
   * and it never applies to a declared-but-different gender - the promise a filter makes is the
   * gender it names, and matching the wrong one is the complaint this queue exists to avoid.
   */
  _areCompatible(a, b, { relaxA = false, relaxB = false } = {}) {
    if (!a || !b || a.uid === b.uid) return false;
    if (a.blockedUids.has(b.uid) || b.blockedUids.has(a.uid)) return false;
    if (a.chatType !== b.chatType) return false;

    // A filter that is not ANY is a promise the deck keeps or the pair is not made. A side that
    // never declared a gender arrives as ANY, which equals no filter, so it is refused here rather
    // than matched into a deck whose filter it never met - unless the side that set the filter has
    // waited long enough for the queue to age (setMatchQuality), in which case the pair is made and
    // that side's surcharge is refunded by the route.
    if (a.genderFilter !== 'ANY' && b.userGender !== a.genderFilter && !(relaxA && b.userGender === 'ANY')) {
      return false;
    }
    if (b.genderFilter !== 'ANY' && a.userGender !== b.genderFilter && !(relaxB && a.userGender === 'ANY')) {
      return false;
    }
    if (a.countryFilter !== 'ANY' && b.countryCode && b.countryCode !== a.countryFilter) {
      return false;
    }
    if (b.countryFilter !== 'ANY' && a.countryCode && a.countryCode !== b.countryFilter) {
      return false;
    }
    return true;
  }

  joinMatchQueue({
    uid,
    displayName,
    country = '',
    countryCode = 'SA',
    userGender = 'ANY',
    age = null,
    allowUnverifiedAdmin = false,
    bio = '',
    chatType = 'VIDEO',
    genderFilter = 'ANY',
    countryFilter = 'ANY',
    blockedUids = [],
    holdId = null,
    // Set by the caller from the ledger: when this account's profile boost runs out. The queue
    // uses it to pair boosted accounts first, and it is never taken from the client body.
    boostedUntilMs = 0
  }) {
    if (!uid) {
      throw new CallEngineError('MISSING_UID', 'معرّف المستخدم مطلوب', 400);
    }
    const numericAge = Number(age);
    if (!allowUnverifiedAdmin && (!Number.isFinite(numericAge) || numericAge < 18)) {
      throw new CallEngineError('AGE_VERIFICATION_REQUIRED', 'يلزم أن يكون العمر 18 عاماً فأكثر للمطابقة', 403);
    }
    const expiredEntries = this._pruneStaleQueue();

    // If user already matched while waiting, return that match directly
    const existingMatch = this.getActiveMatch(uid);
    if (existingMatch) {
      return {
        ...existingMatch,
        expiredEntries
      };
    }

    const normalizedType = String(chatType || 'VIDEO').toUpperCase();
    const cost = calculateMatchCost({ chatType: normalizedType, genderFilter, countryFilter });
    const callerEntry = {
      uid,
      displayName: String(displayName || 'مستخدم HUH').trim() || 'مستخدم HUH',
      country: String(country || '').trim(),
      countryCode: String(countryCode || 'SA').toUpperCase(),
      userGender: String(userGender || 'ANY').toUpperCase(),
      age: Number.isFinite(numericAge) && numericAge > 0 ? numericAge : null,
      bio: String(bio || '').trim(),
      chatType: normalizedType,
      genderFilter: String(genderFilter || 'ANY').toUpperCase(),
      countryFilter: String(countryFilter || 'ANY').toUpperCase(),
      cost,
      holdId,
      blockedUids: new Set(Array.isArray(blockedUids) ? blockedUids : []),
      boostedUntilMs: Number(boostedUntilMs) || 0,
      joinedAtMs: this.now(),
      lastHeartbeatMs: this.now()
    };

    // A profile boost is the product that sells attention, so it has to change who gets
    // matched: an account with an active boost is considered before anyone who joined earlier
    // without one. Within each group the queue stays first-come-first-served, which is also why
    // wait-time aging does not touch this order (see MATCH_QUALITY_DEFAULTS): among unboosted
    // accounts the longest waiter is already first.
    const nowForBoost = this.now();
    const qualityOn = this.matchQuality.enabled;
    const relaxAfterMs = this.matchQuality.relaxAfterMs;
    const candidates = Array.from(this.matchQueue.entries()).sort(([, a], [, b]) => {
      const aBoosted = (a.boostedUntilMs || 0) > nowForBoost ? 1 : 0;
      const bBoosted = (b.boostedUntilMs || 0) > nowForBoost ? 1 : 0;
      if (aBoosted !== bBoosted) return bBoosted - aBoosted;
      return (a.joinedAtMs || 0) - (b.joinedAtMs || 0);
    });

    // A partner this account met inside the memory window is skipped while anything else fits, and
    // the same list is tried again with the memory ignored when nothing does: the exclusion is a
    // preference, so remembering five people can never leave two of them waiting. With the flag off
    // `recent` is null and the scan is the plain list it has always been.
    const recent = this._recentPartnerUids(uid, nowForBoost);
    const attempts = recent
      ? [...candidates.filter(([partnerUid]) => !recent.has(partnerUid)), ...candidates]
      : candidates;

    for (const [partnerUid, candidate] of attempts) {
      const callerRelax = qualityOn && this._waitMs(callerEntry, nowForBoost) >= relaxAfterMs;
      const partnerRelax = qualityOn && this._waitMs(candidate, nowForBoost) >= relaxAfterMs;
      if (this._areCompatible(callerEntry, candidate, { relaxA: callerRelax, relaxB: partnerRelax })) {
        this.matchQueue.delete(partnerUid);
        this.matchQueue.delete(uid);

        const matchId = `match_${crypto.randomUUID().slice(0, 12)}`;
        const roomName = `huh_match_${matchId}`;
        const canMedia = normalizedType !== 'TEXT';

        // Whether each side's gender filter was honoured, and how much of the surcharge is
        // therefore due back. `_areCompatible` refuses a pair whenever the side that set a filter
        // did not get the gender it asked for, so with the quality flag off this is a derivation
        // that is zero by construction: `genderFilterApplied` and `surchargePaid` read the same
        // field. The route's GENDER_FILTER_UNAVAILABLE branch is unreachable for that reason and is
        // kept there with a comment, because rows already in a ledger still have to explain
        // themselves.
        //
        // With the flag on there is one way a filtered side can be paired without its filter being
        // met: it waited past `relaxAfterMs` and the partner never declared a gender at all. That
        // side is then reported as not applied, which is what makes the route refund its surcharge -
        // the price of a match is untouched, the coin comes back, and the app already has a sentence
        // for it ("the gender filter did not work because the other side declared no gender"), which
        // is exactly true here.
        const waived = (entry, other, relax) => relax && entry.genderFilter !== 'ANY' && other.userGender === 'ANY';
        const surchargePaid = (entry) => (entry.genderFilter !== 'ANY' ? MATCH_FILTER_SURCHARGE_COINS : 0);
        const callerWaived = waived(callerEntry, candidate, callerRelax);
        const partnerWaived = waived(candidate, callerEntry, partnerRelax);
        const callerGenderFilterApplied = callerEntry.genderFilter !== 'ANY' && !callerWaived;
        const partnerGenderFilterApplied = candidate.genderFilter !== 'ANY' && !partnerWaived;
        const callerFilterRefundCoins = callerGenderFilterApplied ? 0 : surchargePaid(callerEntry);
        const partnerFilterRefundCoins = partnerGenderFilterApplied ? 0 : surchargePaid(candidate);

        const callerToken = canMedia
          ? this._mintToken({
              identity: uid,
              name: callerEntry.displayName,
              roomName,
              canPublish: true,
              canSubscribe: true,
              publishCap: this._publishCapFor('match'),
              metadata: { matchId, chatType: normalizedType }
            })
          : { token: '', expiresAtMs: this.now() + 300_000, livekitConfigured: true };

        const partnerToken = canMedia
          ? this._mintToken({
              identity: partnerUid,
              name: candidate.displayName,
              roomName,
              canPublish: true,
              canSubscribe: true,
              publishCap: this._publishCapFor('match'),
              metadata: { matchId, chatType: normalizedType }
            })
          : { token: '', expiresAtMs: this.now() + 300_000, livekitConfigured: true };

        const matchRecord = {
          matchId,
          roomName,
          chatType: normalizedType,
          participantIds: [uid, partnerUid],
          status: 'ACTIVE',
          createdAtMs: this.now(),
          costs: {
            [uid]: callerEntry.cost,
            [partnerUid]: candidate.cost
          },
          holdIds: {
            [uid]: callerEntry.holdId,
            [partnerUid]: candidate.holdId
          }
        };
        this.activeMatches.set(matchId, matchRecord);

        const callerPayload = {
          matchId,
          roomName,
          livekitUrl: this.livekitUrl,
          token: callerToken.token,
          expiresAtMs: callerToken.expiresAtMs,
          chatType: normalizedType,
          costCoins: callerEntry.cost,
          // Whether the gender filter this side paid for could be applied, and how much of the
          // charge is therefore due back. The route reverses it on the ledger.
          genderFilterApplied: callerGenderFilterApplied,
          filterRefundCoins: callerFilterRefundCoins,
          partner: {
            uid: candidate.uid,
            name: candidate.displayName,
            age: candidate.age,
            country: candidate.country,
            countryCode: candidate.countryCode,
            gender: candidate.userGender,
            bio: candidate.bio
          }
        };

        const partnerPayload = {
          matchId,
          roomName,
          livekitUrl: this.livekitUrl,
          token: partnerToken.token,
          expiresAtMs: partnerToken.expiresAtMs,
          chatType: normalizedType,
          costCoins: candidate.cost,
          genderFilterApplied: partnerGenderFilterApplied,
          filterRefundCoins: partnerFilterRefundCoins,
          partner: {
            uid: callerEntry.uid,
            name: callerEntry.displayName,
            age: callerEntry.age,
            country: callerEntry.country,
            countryCode: callerEntry.countryCode,
            gender: callerEntry.userGender,
            bio: callerEntry.bio
          }
        };

        this.userActiveMatch.set(uid, callerPayload);
        this.userActiveMatch.set(partnerUid, partnerPayload);

        // The pair is remembered once the match exists. A pair whose settlement the route then
        // fails is aborted rather than ended, and it stays remembered: the two accounts were handed
        // each other, so pairing them again on the next join is the same repetition.
        this._recordPartners(uid, partnerUid, nowForBoost);
        this._sweepPartnerMemory(nowForBoost);

        return {
          status: 'MATCHED',
          newlyMatched: true,
          partnerUid,
          partnerCostCoins: candidate.cost,
          callerHoldId: callerEntry.holdId,
          partnerHoldId: candidate.holdId,
          partnerGenderFilterApplied,
          partnerFilterRefundCoins,
          expiredEntries,
          ...callerPayload
        };
      }
    }

    this.matchQueue.set(uid, callerEntry);
    return {
      status: 'WAITING',
      queueSize: this.matchQueue.size,
      waitSeconds: 0,
      holdId: callerEntry.holdId,
      expiredEntries
    };
  }

  pollMatchQueue(uid) {
    const expiredEntries = this._pruneStaleQueue();
    const active = this.userActiveMatch.get(uid);
    if (active) {
      const m = this.activeMatches.get(active.matchId);
      if (m && m.status === 'ACTIVE') {
        return {
          status: 'MATCHED',
          expiredEntries,
          ...active
        };
      }
      this.userActiveMatch.delete(uid);
    }
    const waiting = this.matchQueue.get(uid);
    if (!waiting) {
      return {
        status: 'IDLE',
        queueSize: this.matchQueue.size,
        waitSeconds: 0,
        expiredEntries
      };
    }
    waiting.lastHeartbeatMs = this.now();
    return {
      status: 'WAITING',
      queueSize: this.matchQueue.size,
      waitSeconds: Math.max(0, Math.floor((this.now() - waiting.joinedAtMs) / 1000)),
      expiredEntries
    };
  }

  async leaveMatchQueueOrSession({ uid, matchId = null }) {
    const waitingEntry = this.matchQueue.get(uid);
    const releasedHoldId = waitingEntry?.holdId || null;
    this.matchQueue.delete(uid);
    const active = this.userActiveMatch.get(uid);
    const targetMatchId = matchId || active?.matchId;
    if (targetMatchId) {
      const m = this.activeMatches.get(targetMatchId);
      if (m && m.participantIds.includes(uid)) {
        m.status = 'ENDED';
        m.endedAtMs = this.now();
        for (const pUid of m.participantIds) {
          this.userActiveMatch.delete(pUid);
        }
        await Promise.resolve(this.roomCloser(m.roomName)).catch(() => {});
      }
    } else {
      this.userActiveMatch.delete(uid);
    }
    return { status: 'IDLE', releasedHoldId };
  }

  // ==========================================================
  // LiveKit Broadcast Rooms Registry
  // ==========================================================

  startBroadcast({
    hostUid,
    hostName,
    hostCountry = '',
    hostCountryCode = 'SA',
    title,
    category = 'تعارف وسوالف',
    agencyName = null,
    isVip = false
  }) {
    if (!hostUid) {
      throw new CallEngineError('MISSING_HOST', 'معرّف المضيف مطلوب لبدء البث', 400);
    }
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle || cleanTitle.length > 140) {
      throw new CallEngineError('INVALID_TITLE', 'عنوان البث مطلوب ولا يتجاوز 140 حرفاً', 400);
    }

    // End any previous open broadcast by the same host so no ghost stream remains
    for (const s of this.streams.values()) {
      if (s.hostUid === hostUid && s.status === 'LIVE') {
        s.status = 'ENDED';
        s.endedAtMs = this.now();
        // This end used to leave the record blank: no role, no actor, no reason, so nothing
        // downstream could say who ended it. It is the engine replacing a broadcast, and the record
        // says exactly that rather than naming a person who did nothing.
        s.endedByRole = 'SYSTEM';
        s.endedByUid = 'stream_replaced';
        s.endReason = 'REPLACED_BY_NEW_BROADCAST';
        Promise.resolve(this.roomCloser(s.roomName, {
          streamId: s.id,
          endedByRole: s.endedByRole,
          endedByUid: s.endedByUid
        })).catch(() => {});
        // startBroadcast is synchronous, so the listener is not awaited: the record is already
        // ENDED and the room already told to close, and a listener must not change this call's answer.
        Promise.resolve(this._notifyStreamEnded(s, 'START_BROADCAST_REPLACED')).catch(() => {});
      }
    }

    const id = `stream_${crypto.randomUUID().slice(0, 12)}`;
    const roomName = `huh_live_${id}`;
    const stream = {
      id,
      roomName,
      hostUid,
      hostName: String(hostName || 'مضيف HUH').trim() || 'مضيف HUH',
      hostCountry: String(hostCountry || '').trim(),
      hostCountryCode: String(hostCountryCode || 'SA').toUpperCase(),
      title: cleanTitle,
      category: String(category || 'تعارف وسوالف').trim(),
      agencyName: agencyName || null,
      isAgencyStream: Boolean(agencyName),
      isVip: Boolean(isVip),
      diamondsReceived: 0,
      status: 'LIVE',
      startedAtMs: this.now(),
      // Moderation coverage of this room (H63): the host's device is the only thing that can send
      // a frame, so the server counts what actually arrives instead of trusting that sampling
      // started. `moderationDegraded` is set by sweepUnsampledStreams and cleared by a sample.
      moderationSampleCount: 0,
      // Frames that arrived and were answered from this caller's own last verdict. Separate from
      // the sample count, because a replayed answer scored nothing, and separate from the unscored
      // count, because that one means a provider never annotated it.
      moderationCachedFrameCount: 0,
      lastModerationSampleAtMs: null,
      moderationDegraded: false,
      viewerUids: new Set([hostUid]),
      totalJoins: 0,
      peakViewers: 0,
      blockedViewerUids: new Set(),
      // Stamped at the start, not on the first beat: with the flag on, an app that cannot beat at
      // all is exactly the case this exists for, so the window starts when the room does.
      hostLastBeatAtMs: this.streamHeartbeat.enabled ? this.now() : null
    };
    this.streams.set(id, stream);

    const publisherToken = this._mintToken({
      identity: hostUid,
      name: stream.hostName,
      roomName,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
      publishCap: this._publishCapFor('stream'),
      metadata: { streamId: id, role: 'HOST' }
    });

    return {
      stream: this._serializeStream(stream),
      livekitUrl: this.livekitUrl,
      token: publisherToken.token,
      expiresAtMs: publisherToken.expiresAtMs,
      role: 'PUBLISHER'
    };
  }

  /** The room's public link, or null when configuration names no public address. */
  _buildShareUrl(streamId) {
    if (!this.shareBaseUrl) return null;
    return `${this.shareBaseUrl}/live/${encodeURIComponent(streamId)}`;
  }

  /**
   * A user's public profile link, or null when configuration names no public address (H57).
   *
   * Same configured origin as the stream link, on purpose: there is one web front end, so one key.
   * A second key would let the two links point at different hosts and drift with nothing to catch it.
   */
  profileShareUrl(uid) {
    const id = String(uid || '').trim();
    if (!this.shareBaseUrl || !id) return null;
    return `${this.shareBaseUrl}/u/${encodeURIComponent(id)}`;
  }

  /**
   * A live room always states when it started, and says so explicitly.
   *
   * The client used to fill the gap with its own clock, which turned "I do not know" into a
   * timer that began whenever the list was fetched. A room created by `startBroadcast` always
   * has a real start time; if one somehow does not, it is stamped once here and flagged, so a
   * consumer can choose not to draw a timer rather than draw a wrong one.
   */
  _serializeStream(stream) {
    const hasRealStart = Number.isFinite(stream.startedAtMs) && stream.startedAtMs > 0;
    if (!hasRealStart) {
      // Stamped once, and the fact that it was a guess is remembered on the room: without
      // that, the next poll would see a number and report it as the room's own start time.
      stream.startedAtMs = this.now();
      stream.startedAtEstimated = true;
    }
    const estimated = stream.startedAtEstimated === true;
    return {
      id: stream.id,
      roomName: stream.roomName,
      hostUid: stream.hostUid,
      hostName: stream.hostName,
      hostCountry: stream.hostCountry,
      hostCountryCode: stream.hostCountryCode,
      // Null when no public address is configured. The app hides the share action then, rather
      // than sending people a link to a domain this product does not run.
      shareUrl: this._buildShareUrl(stream.id),
      title: stream.title,
      category: stream.category,
      agencyName: stream.agencyName,
      isAgencyStream: stream.isAgencyStream,
      isVip: stream.isVip,
      viewersCount: stream.viewerUids.size,
      diamondsReceived: stream.diamondsReceived,
      status: stream.status,
      startedAtMs: stream.startedAtMs,
      // Both forms, because "startedAt" was implied before and one consumer read it as absent.
      startedAt: new Date(stream.startedAtMs).toISOString(),
      // False means this is the room's real start time. True means the server had none and
      // stamped one here; a client that draws an elapsed timer should not draw one for it.
      startedAtEstimated: estimated,
      // Null on a stream that is still live or was ended before this field existed.
      endedAtMs: stream.endedAtMs ?? null,
      endReason: stream.endReason ?? null,
      // The role always, so a viewer knows the room was closed by moderation rather than by the
      // host; the uid only for a host's own end. An admin's identity belongs in the audit row, not
      // on a payload every viewer of the room can read.
      endedByUid: stream.endedByRole === 'HOST' ? (stream.endedByUid ?? null) : null,
      endedByRole: stream.endedByRole ?? null
    };
  }

  listLiveStreams({ category = null, blockedUids = [] } = {}) {
    const blocked = new Set(Array.isArray(blockedUids) ? blockedUids : []);
    const active = [];
    for (const stream of this.streams.values()) {
      if (stream.status !== 'LIVE') continue;
      if (blocked.has(stream.hostUid)) continue;
      if (category && category !== 'ALL' && category !== 'الكل' && !stream.category.toLowerCase().includes(String(category).toLowerCase())) {
        continue;
      }
      active.push(this._serializeStream(stream));
    }
    return active.sort((a, b) => b.viewersCount - a.viewersCount || b.startedAtMs - a.startedAtMs);
  }

  getStream(streamId) {
    const stream = this.streams.get(streamId);
    return stream && stream.status === 'LIVE' ? stream : null;
  }

  /**
   * Records that a moderation sample reached the server for this stream (H63).
   *
   * The sampler runs on the host's device, so the server is the only party that can say whether a
   * live room is actually being checked: it either received a frame or it did not. A room that
   * never sends one runs unmoderated while every screen implies it is covered, and nothing told
   * anyone. This is the fact the watch below reads.
   */
  noteModerationSample(streamId, uid = null, sample = null) {
    const stream = this.streams.get(String(streamId || ''));
    if (!stream || stream.status !== 'LIVE') return false;
    const callerUid = String(uid || '');
    stream.moderationSampleCount = (stream.moderationSampleCount || 0) + 1;
    stream.lastModerationSampleAtMs = this.now();
    // A provider annotated this one, so whatever the last unscored frame said no longer applies.
    stream.moderationCoverageReason = null;
    if (sample && sample.id && callerUid) {
      // The slot a frame inside the interval is answered from belongs to the caller that sent it.
      // One per caller, never one per stream: answering the host with a viewer's verdict means the
      // host's own content is never inspected while the room reads as covered.
      if (!(stream.lastModerationSampleByUid instanceof Map)) {
        stream.lastModerationSampleByUid = new Map();
      }
      stream.lastModerationSampleByUid.set(callerUid, {
        id: sample.id,
        status: sample.status,
        labels: Array.isArray(sample.labels) ? [...sample.labels] : [],
        provider: sample.provider,
        atMs: stream.lastModerationSampleAtMs
      });
    }
    // Sampling resumed: the room is checked again, so a later silence is a new episode.
    stream.moderationDegraded = false;
    return true;
  }

  /**
   * Records a frame that arrived but was not scored by a provider, and why (H163).
   *
   * The frame still counts as traffic - the host's sampler is working - but it is not coverage, so
   * it must not clear the unsampled flag. What it does do is give the sweep something to say: a room
   * whose frames are all answered by the local heuristic is a deployment with no provider key, which
   * is a different fault from a room that sends nothing at all.
   */
  noteModerationCachedFrame(streamId) {
    const stream = this.streams.get(String(streamId || ''));
    if (!stream || stream.status !== 'LIVE') return false;
    stream.moderationCachedFrameCount = (stream.moderationCachedFrameCount || 0) + 1;
    stream.lastModerationFrameAtMs = this.now();
    return true;
  }

  /**
   * Records a frame the server answered from the caller's own last verdict instead of scoring it.
   *
   * A replayed answer is not a sample and not a scored frame, so it bumps neither of those counts -
   * but a frame did arrive. Without this counter a room whose host posts every five seconds reads
   * `framesReceived: 0, sampleCount: 1`, and an operator cannot tell "nothing arrived" from
   * "everything arrived and was replayed" (H163).
   */
  noteModerationUnscored(streamId, reason) {
    const stream = this.streams.get(String(streamId || ''));
    if (!stream || stream.status !== 'LIVE') return false;
    stream.moderationFrameCount = (stream.moderationFrameCount || 0) + 1;
    stream.lastModerationFrameAtMs = this.now();
    stream.moderationCoverageReason = String(reason || 'unscored');
    return true;
  }

  /**
   * The last sample a provider actually scored, when it is still inside [intervalMs].
   *
   * The sampling interval is published to the client, so until the server holds it too the only
   * pacing a stream's frames get is the client's own timer - and a caller that ignores it can spend
   * the shared daily budget as fast as the route accepts frames.
   */
  lastModerationSampleWithin(streamId, uid, intervalMs) {
    const stream = this.streams.get(String(streamId || ''));
    if (!stream || !(stream.lastModerationSampleByUid instanceof Map)) return null;
    const slot = stream.lastModerationSampleByUid.get(String(uid || ''));
    if (!slot) return null;
    const atMs = Number(slot.atMs);
    const age = this.now() - atMs;
    if (!Number.isFinite(age) || age < 0) return null;
    if (age >= Math.max(0, Number(intervalMs) || 0)) return null;
    const { id, status, labels, provider } = slot;
    return { atMs, sample: { id, status, labels: [...labels], provider } };
  }

  /**
   * Finds live rooms that have gone [graceMs] without a moderation sample (H63).
   *
   * Returns only the rooms that just crossed the line, so a caller logs and counts each one once
   * instead of on every tick. It reports and does not end the room: ending a host's broadcast on a
   * sampling failure is a product decision, and a false positive would cut off a paying audience.
   * What it does do is make the silence visible where an operator and an alert can see it, which
   * is the part that was missing - the room stayed up with nothing checking it and no one knew.
   */
  sweepUnsampledStreams({ graceMs = 180_000 } = {}) {
    const now = this.now();
    const grace = Math.max(0, Number(graceMs) || 0);
    const degraded = [];
    for (const stream of this.streams.values()) {
      if (stream.status !== 'LIVE') continue;
      const last = Number.isFinite(stream.lastModerationSampleAtMs)
        ? stream.lastModerationSampleAtMs
        : stream.startedAtMs;
      if (!Number.isFinite(last) || now - last < grace) continue;
      if (stream.moderationDegraded) continue;
      stream.moderationDegraded = true;
      degraded.push({
        streamId: stream.id,
        hostUid: stream.hostUid,
        startedAtMs: stream.startedAtMs,
        lastSampleAtMs: Number.isFinite(stream.lastModerationSampleAtMs)
          ? stream.lastModerationSampleAtMs
          : null,
        unsampledForMs: now - last,
        sampleCount: stream.moderationSampleCount || 0,
        // null means no frame arrived at all; a reason means frames arrived and were not scored.
        coverageReason: stream.moderationCoverageReason || null,
        framesReceived: stream.moderationFrameCount || 0,
        cachedFrames: stream.moderationCachedFrameCount || 0
      });
    }
    return degraded;
  }

  /**
   * What an operator needs to see about moderation coverage on the live rooms (H63).
   *
   * Sorted worst first, because the useful question is which room has gone longest unchecked.
   */
  getModerationWatchSnapshot() {
    const now = this.now();
    const rows = [];
    for (const stream of this.streams.values()) {
      if (stream.status !== 'LIVE') continue;
      const last = Number.isFinite(stream.lastModerationSampleAtMs)
        ? stream.lastModerationSampleAtMs
        : null;
      rows.push({
        streamId: stream.id,
        hostUid: stream.hostUid,
        startedAtMs: stream.startedAtMs,
        lastSampleAtMs: last,
        sampleCount: stream.moderationSampleCount || 0,
        coverageReason: stream.moderationCoverageReason || null,
        framesReceived: stream.moderationFrameCount || 0,
        cachedFrames: stream.moderationCachedFrameCount || 0,
        sampled: last !== null,
        degraded: stream.moderationDegraded === true,
        msSinceLastSample: now - (last ?? stream.startedAtMs)
      });
    }
    return rows.sort((a, b) => b.msSinceLastSample - a.msSinceLastSample);
  }

  joinBroadcast({ streamId, viewerUid, viewerName, blockedUids = [] }) {
    const stream = this.streams.get(streamId);
    if (!stream || stream.status !== 'LIVE') {
      throw new CallEngineError('STREAM_NOT_FOUND', 'هذا البث المباشر غير نشط حالياً', 404);
    }
    const blockedSet = new Set(Array.isArray(blockedUids) ? blockedUids : []);
    if (blockedSet.has(stream.hostUid) || stream.blockedViewerUids.has(viewerUid)) {
      throw new CallEngineError('USER_BLOCKED', 'لا يمكن الانضمام لهذا البث بسبب قيود الحظر', 403);
    }

    const isHost = stream.hostUid === viewerUid;
    stream.viewerUids.add(viewerUid);
    if (!isHost) {
      stream.totalJoins = (stream.totalJoins || 0) + 1;
      const currentViewers = stream.viewerUids.size - 1; // exclude the host
      if (currentViewers > (stream.peakViewers || 0)) {
        stream.peakViewers = currentViewers;
      }
    }

    const tokenObj = this._mintToken({
      identity: viewerUid,
      name: String(viewerName || 'مشاهد HUH'),
      roomName: stream.roomName,
      canPublish: isHost,
      canSubscribe: true,
      canPublishData: true,
      publishCap: isHost ? this._publishCapFor('stream') : null,
      metadata: { streamId, role: isHost ? 'HOST' : 'VIEWER' }
    });

    return {
      stream: this._serializeStream(stream),
      livekitUrl: this.livekitUrl,
      token: tokenObj.token,
      expiresAtMs: tokenObj.expiresAtMs,
      role: isHost ? 'PUBLISHER' : 'SUBSCRIBER'
    };
  }

  /**
   * Adds or removes one viewer on a live stream's block list, for the host only.
   *
   * Two readers need this list and neither can be reached from a client: `joinBroadcast` refuses a
   * blocked viewer a room token, and the stream-chat rule reads the mirror the server writes to
   * Firestore. Nothing ever wrote this set before, so the token-side refusal never fired even when
   * the host believed a viewer was blocked.
   */
  setStreamViewerBlocked({ streamId, hostUid, viewerUid, blocked = true }) {
    const stream = this.streams.get(String(streamId || ''));
    if (!stream || stream.status !== 'LIVE') {
      throw new CallEngineError('STREAM_NOT_FOUND', 'هذا البث المباشر غير نشط حالياً', 404);
    }
    if (String(hostUid || '') !== stream.hostUid) {
      throw new CallEngineError('NOT_HOSTING', 'مش إنت اللي بتبث في الغرفة دي', 403);
    }
    const target = String(viewerUid || '').trim();
    if (!target) {
      throw new CallEngineError('MISSING_VIEWER', 'معرّف المشاهد مطلوب', 400);
    }
    // The host blocking themselves would lock the room's own host out of its token mint on the next
    // refresh, and it is never what the host meant.
    if (target === stream.hostUid) {
      throw new CallEngineError('CANNOT_BLOCK_HOST', 'مش ممكن تحظر نفسك', 400);
    }
    if (blocked) stream.blockedViewerUids.add(target);
    else stream.blockedViewerUids.delete(target);
    return { stream: this._serializeStream(stream), blockedViewerUids: Array.from(stream.blockedViewerUids) };
  }

  leaveBroadcast({ streamId, viewerUid }) {    const stream = this.streams.get(streamId);
    if (!stream) return { ok: true };
    if (stream.hostUid === viewerUid) {
      return this.endBroadcast({ streamId, actorUid: viewerUid, reason: 'HOST_LEFT' });
    }
    stream.viewerUids.delete(viewerUid);
    return { stream: this._serializeStream(stream) };
  }

  async endBroadcast({ streamId, actorUid, isAdmin = false, systemOverride = false, reason = 'HOST_ENDED' }) {
    const stream = this.streams.get(streamId);
    if (!stream) {
      throw new CallEngineError('STREAM_NOT_FOUND', 'البث غير موجود', 404);
    }
    if (!systemOverride && !isAdmin && stream.hostUid !== actorUid) {
      throw new CallEngineError('FORBIDDEN', 'فقط مضيف البث أو الإدارة يمكنه إغلاق الغرفة', 403);
    }
    if (stream.status === 'LIVE') {
      stream.status = 'ENDED';
      stream.endedAtMs = this.now();
      stream.endReason = reason;
      // Who ended it, on the record itself: a moderation end and a host's own end read the same
      // afterwards otherwise, and the moderation path is the one whose actor has to be nameable.
      stream.endedByUid = String(actorUid || '') || null;
      stream.endedByRole = systemOverride ? 'SYSTEM' : (isAdmin ? 'ADMIN' : 'HOST');
      stream.hostPendingLeaveAtMs = null;
      stream.hostLastBeatAtMs = null;
      await Promise.resolve(this.roomCloser(stream.roomName, {
        streamId: stream.id,
        endedByRole: stream.endedByRole ?? null,
        endedByUid: stream.endedByUid ?? null
      })).catch(() => {});
      if (this.sessionRecorder) {
        // Best effort: a failed stats write must never fail ending the broadcast.
        await Promise.resolve(this.sessionRecorder({
          streamId: stream.id,
          hostUid: stream.hostUid,
          startedAtMs: stream.startedAtMs,
          endedAtMs: stream.endedAtMs,
          totalJoins: stream.totalJoins || 0,
          peakViewers: stream.peakViewers || 0
        })).catch(() => {});
      }
    }
    return { stream: this._serializeStream(stream) };
  }

  /**
   * Ends a broadcast for moderation, including one this process no longer holds.
   *
   * A deploy restarts the container mid-stream: the stream record is gone from memory while the
   * LiveKit room is still up and its host is still publishing. endBroadcast throws STREAM_NOT_FOUND
   * before it ever reaches the room closer, and every moderation route wrapped that call in
   * `.catch(() => {})` and answered 200, so a moderator confirmed a violation, saw success, and left
   * the room live.
   *
   * Two rules hold here, and they are the whole point:
   *  - the room is closed on every path, tracked or not, by the name derived from the id
   *    (`huh_live_<streamId>`) when the record is gone;
   *  - the answer says what the closer said. `streamEnded: true` means a room is not live, never
   *    merely that this method returned. A stream an earlier failed close left marked ENDED still
   *    gets its room closed, because a record that disagrees with the room is how the room survives.
   *
   * A room LiveKit reports as not-found, or a deployment with no RoomClient, counts as ended: there
   * is nothing live. Any other closer failure answers `streamEnded: false` with the error.
   *
   * `allowUntracked` is the caller's statement that it may close a room it cannot see a record for.
   * With no record there is no way to check who the host is, so only a caller that is allowed to end
   * any stream (an admin route) sets it; a host's own end leaves it false and still gets the old
   * STREAM_NOT_FOUND rather than letting anyone who knows a stream id close someone else's room.
   *
   * `allowNonHost` and `endedByRole` separate the two things `isAdmin` used to mean at once. Who MAY
   * end a stream they do not host is not the same question as who the record says ended it: a viewer
   * pulling the emergency stop may close the room, and the record has to say a viewer did it. The
   * admin flag alone stamped `ADMIN` on those ends, which was a false sentence in the trail. A
   * caller that passes neither keeps exactly the old behaviour.
   */
  async endBroadcastForModeration({
    streamId,
    actorUid,
    isAdmin = false,
    allowNonHost = false,
    allowUntracked = false,
    endedByRole = null,
    reason = 'ADMIN_MODERATION'
  }) {
    const tracked = this.streams.get(streamId);
    if (!tracked) {
      if (!allowUntracked) {
        throw new CallEngineError('STREAM_NOT_FOUND', 'البث غير موجود', 404);
      }
      const roomName = `huh_live_${streamId}`;
      return {
        tracked: false,
        roomName,
        ...(await this._closeRoomByName(roomName, {
          streamId,
          endedByRole: endedByRole || (isAdmin ? 'ADMIN' : 'HOST'),
          endedByUid: String(actorUid || '') || null
        }))
      };
    }
    if (!isAdmin && !allowNonHost && tracked.hostUid !== actorUid) {
      throw new CallEngineError('FORBIDDEN', 'فقط مضيف البث أو الإدارة يمكنه إغلاق الغرفة', 403);
    }
    if (tracked.status === 'LIVE') {
      tracked.status = 'ENDED';
      tracked.endedAtMs = this.now();
      tracked.endReason = reason;
      tracked.endedByUid = String(actorUid || '') || null;
      // This path has no systemOverride parameter: a moderation end is either an admin's, a
      // viewer's emergency stop, or the host's own, and the webhook endings go through
      // endBroadcast, which does have one. The caller names the role when it knows it; the flag is
      // only the fallback for the callers that predate this parameter.
      tracked.endedByRole = endedByRole || (isAdmin ? 'ADMIN' : 'HOST');
      tracked.hostPendingLeaveAtMs = null;
      tracked.hostLastBeatAtMs = null;
      if (this.sessionRecorder) {
        // Best effort: a failed stats write must never fail ending the broadcast.
        await Promise.resolve(this.sessionRecorder({
          streamId: tracked.id,
          hostUid: tracked.hostUid,
          startedAtMs: tracked.startedAtMs,
          endedAtMs: tracked.endedAtMs,
          totalJoins: tracked.totalJoins || 0,
          peakViewers: tracked.peakViewers || 0
        })).catch(() => {});
      }
    }
    return {
      stream: this._serializeStream(tracked),
      tracked: true,
      roomName: tracked.roomName,
      ...(await this._closeRoomByName(tracked.roomName, {
        streamId: tracked.id,
        endedByRole: tracked.endedByRole ?? null,
        endedByUid: tracked.endedByUid ?? null
      }))
    };
  }

  /**
   * Tells the caller an ending happened that it could not see from a return value: a webhook event,
   * or a host's previous broadcast replaced. Best effort - a listener that throws must never turn a
   * closed room into a failed one - and silent when nothing is listening.
   */
  async _notifyStreamEnded(stream, path) {
    if (typeof this.onStreamEnded !== 'function') return;
    // The raw record, not the serialized one: the serializer nulls `endedByUid` on a SYSTEM end for
    // the payload every viewer of the room can read, and the trail needs the actor the engine knows.
    const raw = stream?.id ? this.streams.get(stream.id) : null;
    if (!raw || raw.status !== 'ENDED') return;
    let timer = null;
    try {
      await Promise.race([
        Promise.resolve(this.onStreamEnded({ stream: raw, path })),
        // Not unref'd: this timer is what lets a caller stop waiting on a listener that never
        // settles, so it has to be able to fire. It is cleared the moment the listener answers.
        new Promise((resolve) => {
          timer = setTimeout(resolve, STREAM_ENDED_LISTENER_TIMEOUT_MS);
        })
      ]);
    } catch {
      // The room is already closed; a listener's failure is its own problem.
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Closes one LiveKit room and says whether anything is still live. Shared by every stream end
   * path so they all answer the same shape: a close that failed is never reported as a close.
   *
   * `end` is passed through to the closer untouched: what the close is for, so the ending can be
   * observed at the engine's own call rather than only in an HTTP answer.
   */
  async _closeRoomByName(roomName, end = null) {
    const closed = await Promise.resolve(this.roomCloser(roomName, end)).catch((err) => ({
      ok: false,
      error: err?.message || String(err)
    }));
    const settled = closed?.ok === true
      || closed?.skipped === true
      || Number(closed?.status) === 404
      || /not.?found/i.test(String(closed?.error || ''));
    return {
      streamEnded: settled,
      roomClose: {
        ok: Boolean(closed?.ok),
        status: closed?.status ?? null,
        skipped: Boolean(closed?.skipped)
      },
      ...(settled ? {} : { roomCloseError: String(closed?.error || 'ROOM_CLOSE_FAILED').slice(0, 200) })
    };
  }

  recordStreamGift({ streamId, coinsCost }) {
    const stream = this.streams.get(streamId);
    if (!stream) return null;
    // A gift that lands as the broadcast ends is still the host's: the ledger has already charged the
    // sender and split the coins, so the only thing a refused count does is leave the number on the
    // host's screen short of the money. Count it when the stream ended within the last moment. This
    // is display only - the coins and the earnings are recorded by the ledger, not here.
    const endedAtMs = Number(stream.endedAtMs);
    const justEnded = stream.status === 'ENDED'
      && Number.isFinite(endedAtMs)
      && endedAtMs > 0
      && this.now() - endedAtMs <= STREAM_GIFT_DISPLAY_GRACE_MS;
    if (stream.status === 'LIVE' || justEnded) {
      stream.diamondsReceived += Number(coinsCost || 0);
      return this._serializeStream(stream);
    }
    return null;
  }

  /**
   * Ends a broadcast whose host left and did not come back inside the grace window.
   *
   * Only does anything when `streamHostGrace` is on: with the flag off a host leave is acted on in
   * `handleLiveKitWebhook` as it arrives, and this sweep returns nothing at all.
   */
  /**
   * Records that the host's app is still publishing.
   *
   * Only the host counts: a viewer's beat must never keep a broadcast nobody is publishing alive.
   * Returns a status rather than a boolean, because the app needs to be told when the stream it is
   * still showing has already been ended, and why.
   */
  noteStreamHeartbeat({ streamId, uid }) {
    if (!this.streamHeartbeat.enabled) return { status: 'off' };
    const stream = this.streams.get(streamId);
    if (!stream) return { status: 'not_found' };
    if (stream.hostUid !== uid) return { status: 'not_host' };
    if (stream.status !== 'LIVE') return { status: 'ended', reason: stream.endReason || 'ENDED' };
    stream.hostLastBeatAtMs = this.now();
    return { status: 'ok' };
  }

  /**
   * Ends broadcasts whose host stopped saying it is still publishing.
   *
   * Only does anything when `streamHeartbeat` is on: with the flag off nothing beats and nothing is
   * swept. Returns the ended streams so the caller can tell each host what happened to them.
   */
  async sweepSilentHosts({ silenceMs = null } = {}) {
    if (!this.streamHeartbeat.enabled) return [];
    const window = Math.max(0, Number(silenceMs === null ? this.streamHeartbeat.silenceMs : silenceMs) || 0);
    const ended = [];
    for (const stream of this.streams.values()) {
      if (stream.status !== 'LIVE') continue;
      const last = Number(stream.hostLastBeatAtMs);
      if (!Number.isFinite(last) || last <= 0) continue;
      if (this.now() - last < window) continue;
      const endedBroadcast = await this.endBroadcast({
        streamId: stream.id,
        actorUid: 'stream_heartbeat',
        systemOverride: true,
        reason: 'HOST_HEARTBEAT_LOST'
      });
      ended.push(endedBroadcast.stream);
    }
    return ended;
  }

  async sweepPendingHostLeave({ graceMs = null } = {}) {
    if (!this.streamHostGrace.enabled) return [];
    const grace = Math.max(0, Number(graceMs === null ? this.streamHostGrace.graceMs : graceMs) || 0);
    const ended = [];
    for (const stream of this.streams.values()) {
      if (stream.status !== 'LIVE') continue;
      const since = Number(stream.hostPendingLeaveAtMs);
      if (!Number.isFinite(since) || since <= 0) continue;
      if (this.now() - since < grace) continue;
      const endedBroadcast = await this.endBroadcast({
        streamId: stream.id,
        actorUid: 'livekit_webhook',
        systemOverride: true,
        reason: 'WEBHOOK_HOST_LEFT'
      });
      ended.push(endedBroadcast.stream);
    }
    return ended;
  }

  /**
   * A fresh token for someone who is already in a live room.
   *
   * A participant token expires after an hour (`_mintToken`), and a broadcast has no maximum
   * duration: a host or viewer whose connection drops after that hour cannot rejoin with the token
   * they hold. This mints another one for the same identity and room, and only for someone the
   * stream already knows: the host, or a viewer still counted in `viewerUids`. Everyone else gets
   * null, so the caller answers 403 and no token is minted.
   *
   * Off unless `streamTokenRefresh` is on: with the flag off this returns null for every caller and
   * the route that uses it does not exist.
   */
  refreshStreamToken({ streamId, uid }) {
    if (!this.streamTokenRefresh.enabled) return null;
    const stream = this.streams.get(streamId);
    if (!stream || stream.status !== 'LIVE' || !uid) return null;
    const isHost = stream.hostUid === uid;
    if (!isHost && !(stream.viewerUids instanceof Set && stream.viewerUids.has(uid))) return null;
    const tokenObj = this._mintToken({
      identity: uid,
      name: isHost ? stream.hostName : 'مشاهد HUH',
      roomName: stream.roomName,
      canPublish: isHost,
      canSubscribe: true,
      canPublishData: true,
      publishCap: isHost ? this._publishCapFor('stream') : null,
      metadata: { streamId: stream.id, role: isHost ? 'HOST' : 'VIEWER' }
    });
    return {
      stream: this._serializeStream(stream),
      livekitUrl: this.livekitUrl,
      token: tokenObj.token,
      expiresAtMs: tokenObj.expiresAtMs,
      role: isHost ? 'PUBLISHER' : 'SUBSCRIBER'
    };
  }

  async handleLiveKitWebhook({ eventName, roomName, participantIdentity = null }) {
    if (!roomName) return false;
    // Check live broadcast rooms
    for (const stream of this.streams.values()) {
      if (stream.roomName === roomName && stream.status === 'LIVE') {
        if (eventName === 'room_finished') {
          const finished = await this.endBroadcast({ streamId: stream.id, actorUid: 'livekit_webhook', systemOverride: true, reason: 'WEBHOOK_ROOM_FINISHED' });
          await this._notifyStreamEnded(finished?.stream, 'WEBHOOK_ROOM_FINISHED');
          return true;
        }
        if (eventName === 'participant_left' && participantIdentity) {
          if (participantIdentity === stream.hostUid) {
            if (this.streamHostGrace.enabled) {
              // Recorded, not acted on: a full reconnection makes the host leave and come back, so
              // the sweeper ends the stream only if the host does not return in time. The clock
              // starts at the first leave and is not restarted by a repeat of the same event.
              const since = Number(stream.hostPendingLeaveAtMs);
              if (!Number.isFinite(since) || since <= 0) {
                stream.hostPendingLeaveAtMs = this.now();
              }
            } else {
              const hostLeft = await this.endBroadcast({ streamId: stream.id, actorUid: 'livekit_webhook', systemOverride: true, reason: 'WEBHOOK_HOST_LEFT' });
              await this._notifyStreamEnded(hostLeft?.stream, 'WEBHOOK_HOST_LEFT');
            }
          } else {
            stream.viewerUids.delete(participantIdentity);
          }
          return true;
        }
        if (eventName === 'participant_joined' && participantIdentity === stream.hostUid && this.streamHostGrace.enabled) {
          // The host is back inside the window: the leave no longer means anything.
          stream.hostPendingLeaveAtMs = null;
          return true;
        }
      }
    }
    // Check match rooms
    for (const match of this.activeMatches.values()) {
      if (match.roomName === roomName && match.status === 'ACTIVE') {
        if (eventName === 'room_finished' || eventName === 'participant_left') {
          match.status = 'ENDED';
          match.endedAtMs = this.now();
          for (const pUid of match.participantIds) {
            this.userActiveMatch.delete(pUid);
          }
          await Promise.resolve(this.roomCloser(match.roomName)).catch(() => {});
          return true;
        }
      }
    }
    return false;
  }

  async terminateUserSessions({ uid, reason = 'ACCOUNT_SUSPENDED' }) {
    const waitingHoldId = this.takeWaitingHoldId(uid);
    const activeMatch = this.userActiveMatch.get(uid);
    if (activeMatch) {
      await this.leaveMatchQueueOrSession({ uid, matchId: activeMatch.matchId }).catch(() => {});
    }
    const endedStreamIds = [];
    for (const stream of this.streams.values()) {
      if (stream.status !== 'LIVE') continue;
      if (stream.hostUid === uid) {
        await this.endBroadcast({
          streamId: stream.id,
          actorUid: 'system',
          systemOverride: true,
          reason
        }).catch(() => {});
        endedStreamIds.push(stream.id);
      } else {
        stream.viewerUids.delete(uid);
      }
    }
    return { waitingHoldId, endedStreamIds };
  }
}
