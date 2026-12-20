import crypto from 'node:crypto';
import { resolveVerifiedContact } from './contactVerification.js'; import { ADMIN_PERMISSIONS as ADMIN_PERMISSION_NAMES, SUPER_ADMIN_EXCLUDED_PERMISSIONS, adminRolePresets, normalizeAdminPermissions, resolveAdminPermissions } from './authMiddleware.js'; const ADMIN_ROLES_WRITE_PERMISSION_NAME = ADMIN_PERMISSION_NAMES.ADMIN_ROLES_WRITE; // one line on purpose: a line of its own shifts every doc citation below it, and this file is cited by address
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { paidMediaRefundPolicy, refundEligibility, PAID_MEDIA_REFUND_MESSAGES } from './paidMediaRefund.js';
import { CallEngineError } from './callEngine.js';
import { buildPostgresSsl } from './postgresSsl.js';
import { buildPoolConfig } from './pgResilience.js';
import { ADMIN_PAGE_DEFAULT, pageInMemory } from './adminPaging.js';
import { DEFAULT_GIFT_CATALOG, giftPriceForUser, normalizeGiftCatalog, publicGiftView, resolveGiftPrice } from './gifts.js';
import { DEFAULT_RANK_TIERS, DEFAULT_RANK_WEIGHTS, computeRankScore, giftDiscountPercentForIndex, resolveRankTier, validateRankTiers } from './ranks.js';
import { BOOST_ENTRY_TYPES, SUBSCRIPTION_BOOST_ENTRY_TYPE, boostExpiryFrom } from './boost.js';
import {
  AGENT_REWARD_ENTRY_TYPE,
  AGENT_REWARD_REASONS,
  AGENT_TRANSFER_IN_ENTRY_TYPE,
  AGENT_TRANSFER_OUT_ENTRY_TYPE,
  MAX_REWARD_COINS,
  MAX_REWARD_GIFTS,
  MAX_TRANSFER_COINS,
  normalizeRewardNote,
  normalizeRewardReason,
  publicAgentTransfer,
  publicGiftGrant,
  publicRewardIssuance,
  resolveAccountBadge,
  resolveAgentRewardsEnabled
} from './agentRewards.js';
import {
  assertCanChangeUserStatus,
  assertCanResolveReport,
  normalizeModerationResolution,
  BAN_OR_SUSPEND_ACTIONS,
  statusForModerationAction
} from './adminAuthority.js';
import { resolveSubscriptionPlan } from './subscriptions.js';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);


export const MEDIA_REFUND_WINDOW_DAYS = 30;
/** Both refund entry types count against the one-refund-per-buyer-per-month cap. */
const REFUND_ENTRY_TYPES = new Set(['MEDIA_TAKEDOWN_REFUND', 'MEDIA_REFUND']);

import { DEFAULT_PRIMARY_CUT_PERCENT, MAX_PRIMARY_CUT_PERCENT, giftIdBelongsToMedia, PAYOUT_HOLD_MS, resolveSettlementHoldMs, resolvePayoutHoldMs, normalizePayoutHoldHours, MAX_BROADCAST_SESSION_SECONDS, MAX_SESSION_JOINS, MAX_GIFT_FEED_LIMIT, MAX_GIFT_FEED_PAGE, MAX_TRACKED_STREAM_TOTALS, TOP_GIFTS_IN_STREAM_TOTALS, isPublicGiftEvent, BADGE_ADMIN_USERS_LIMIT, DEFAULT_BADGE_LEVELS, validateBadgeLevels, computeBadgeLevel, badgeProgress, sanitizePhoneNumber, DAILY_BONUS_COINS, DAILY_CLAIM_COOLDOWN_MS, AGE_VERIFICATION_RESUBMIT_COOLDOWN_MS, AGE_CORRECTION_MAX_ATTEMPTS_PER_WINDOW, AGE_CORRECTION_WINDOW_MS, AGE_PROVIDER_MAX_ATTEMPTS_PER_WINDOW, AGE_PROVIDER_ATTEMPT_WINDOW_MS, AGE_PROVIDER_MAX_ATTEMPTS_PER_DAY, AGE_PROVIDER_ATTEMPT_DAY_MS, startOfUtcDay, FIRST_PURCHASE_BONUS_MAX_COINS, resolveRankGiftDiscountEnabled, resolveAgenciesEnabled, resolveFirstPurchaseBonusPercent, ALLOWED_CLIENT_SPEND_ENTRY_TYPES, SERVER_ONLY_SPEND_ENTRY_TYPES, MAX_PAID_MEDIA_COINS, shapeLeaderboardEntry, shapeLeaderboardResponse, clampLeaderboardLimit, SERVER_MISSION_CATALOG, DEFAULT_ECONOMY_CONFIG, normalizeGiftFeedCursor, generateReferralCode, hashDeviceId, requireDeviceHash, computeExactAgeFromDob, REPORT_THRESHOLD_BAN, VALID_USER_STATUSES, VALID_ADMIN_ROLES, resolveAdminRoleSync, assertAccountActive, assertGiftRecipientEligible, assertAdultVerified, normalizeMinPlatformPercent, validateCommissionPair, computeRevenueSplit, agentRateCeiling, readPrimaryCutPercent, splitAgentShare, sanitizeSpendDescription, SAFETY_CASE_STEPS, isChildSafetyReport, cleanSafetyReference, payoutTerms, resolveIapAmount, assertActionAppliesToReport, assertSamePayoutAttempt, MAX_OPEN_AGENCY_INVITES, resolveAgencyInviteTtlMs, isLegacyMintedUid, normalizeInvitePhone, normalizeInviteEmail, normalizeInviteContact, normalizeInviteRate, publicAgencyInvite } from './ledger/ledgerRules.js';
export {
  MIN_PLATFORM_PERCENT,
  DEFAULT_PRIMARY_CUT_PERCENT,
  MAX_PRIMARY_CUT_PERCENT,
  COINS_PER_USD,
  MIN_PAYOUT_COINS,
  giftIdBelongsToMedia,
  PAYOUT_HOLD_HOURS,
  PAYOUT_HOLD_MS,
  SETTLEMENT_HOLD_HOURS_DEFAULT,
  resolveSettlementHoldMs,
  MAX_PAYOUT_HOLD_HOURS,
  resolvePayoutHoldMs,
  MAX_BADGE_LEVELS,
  MAX_BROADCAST_SESSION_SECONDS,
  MAX_SESSION_JOINS,
  MAX_GIFT_FEED_LIMIT,
  MAX_GIFT_FEED_PAGE,
  MAX_TRACKED_STREAM_TOTALS,
  BADGE_ADMIN_USERS_LIMIT,
  DEFAULT_BADGE_LEVELS,
  validateBadgeLevels,
  computeBadgeLevel,
  badgeProgress,
  DAILY_BONUS_COINS,
  DAILY_CLAIM_COOLDOWN_MS,
  AGE_VERIFICATION_RESUBMIT_COOLDOWN_MS,
  AGE_CORRECTION_MAX_ATTEMPTS_PER_WINDOW,
  AGE_CORRECTION_WINDOW_MS,
  AGE_PROVIDER_MAX_ATTEMPTS_PER_WINDOW,
  AGE_PROVIDER_ATTEMPT_WINDOW_MS,
  AGE_PROVIDER_MAX_ATTEMPTS_PER_DAY,
  AGE_PROVIDER_ATTEMPT_DAY_MS,
  MODERATION_REPORTS_PER_DAY,
  URGENT_REPORTS_PER_DAY,
  URGENT_TARGETS_PER_HOUR,
  DAILY_FREE_REWARD_CAP_COINS,
  FIRST_PURCHASE_BONUS_PERCENT,
  FIRST_PURCHASE_BONUS_MAX_COINS,
  ALLOWED_CLIENT_SPEND_ENTRY_TYPES,
  SERVER_ONLY_SPEND_ENTRY_TYPES,
  MAX_PAID_MEDIA_COINS,
  SERVER_GIFT_CATALOG,
  SERVER_MISSION_CATALOG,
  DEFAULT_ECONOMY_CONFIG,
  normalizeDigits,
  computeExactAgeFromDob,
  REPORT_THRESHOLD_BAN,
  VALID_ADMIN_ROLES,
  resolveAdminRoleSync,
  assertAccountActive,
  assertGiftRecipientEligible,
  assertAdultVerified,
  normalizeMinPlatformPercent,
  computeRevenueSplit,
  agentRateCeiling,
  readPrimaryCutPercent,
  splitAgentShare,
  CHILD_SAFETY_REASON,
  SAFETY_CASE_STEPS,
  isChildSafetyReport,
  resolveIapAmount,
  isLegacyMintedUid
} from './ledger/ledgerRules.js';


export class MemoryLedgerStore {
  constructor({
    nowProvider = () => Date.now(),
    env = process.env,
    payoutHoldMs = PAYOUT_HOLD_MS,
    ageVerificationProvider = null
  } = {}) {
    this.mode = 'memory';
    this.now = nowProvider;
    this.env = env;
    this.payoutHoldMs = payoutHoldMs;
    // The env setting, resolved once. An operator override, when one is set, is applied per call by
    // _payoutHoldMs so a change takes effect without a restart.
    this.settlementHoldMs = resolveSettlementHoldMs(env);
    this.payoutHoldHoursOverride = null;
    this.ageVerificationProvider = ageVerificationProvider;
    this.users = new Map();
    this.wallets = new Map();
    this.ledger = [];
    this.idempotencyKeys = new Set();
    this.holds = new Map(); // holdId -> hold
    this.holdIdempotency = new Map(); // idempotencyKey -> holdId
    this.iapTokens = new Map();
    // Subscriptions: one row per account plus one grant row per paid period, so a
    // re-delivered renewal cannot credit a second allowance.
    this.subscriptions = new Map();
    this.subscriptionGrants = new Map();
    this.agencies = new Map();
    this.agencyMemberships = new Map();
    // Offers to become a sub-agent, keyed by invite id (migration 051). A membership row is written
    // only when one of these is accepted, against the account that accepted it.
    this.agencyInvites = new Map();
    this.payoutRequests = new Map();
    // Every send-coins transfer, keyed by `${uid}|${idempotencyKey}`: the key is what makes a
    // retried request return the first transfer instead of debiting the account again.
    this.coinTransfers = new Map();
    this.ageVerifications = new Map();
    this.badgeLevels = DEFAULT_BADGE_LEVELS.map((l) => ({ ...l }));
    // Paid gift catalog and account ranks are data, not constants: an admin edits them at
    // runtime and both stores keep the same shape.
    this.giftCatalog = new Map(DEFAULT_GIFT_CATALOG.map((g) => [g.giftId, { ...g }]));
    this.giftEvents = [];
    // uid -> how many gifts this account received that the feed may show, which is `giftEvents`
    // without the 5000-row trim. It exists so the count and the list read the same predicate: the
    // activity counter that rank reads is incremented for every gift, visible or not, and the first
    // caller that records a private gift would have made the count and the list disagree again.
    this.giftReceivedPublicCounts = new Map();
    // giftId -> how many gift events name it, which is `giftEvents` without the 5000-row trim. The
    // catalog audit row reports it when an admin drops a gift id, and that number is read to decide
    // whether the drop is safe: counting the trimmed log answered 5000 for a gift that had been sent
    // 5010 times, and Postgres counts the whole table, so the two stores disagreed by exactly the
    // trim. It counts every event, public or not, because `gift_events` has no visibility filter here.
    this.giftEventCountsByGiftId = new Map();
    // streamId -> the gifts and coins a broadcast received, kept incrementally rather than read off
    // `this.giftEvents`. `gift_events.stream_id` was written and never read: a stream's coins lived
    // only in the realtime engine's in-memory counter, which starts at zero again after a restart
    // and is gone once the room ends. This is the durable answer, and it is built the same way the
    // two counters above are - outside the trim, because a stream's own log falls off it.
    this.streamGiftTotals = new Map();
    // Streams whose aggregate the cap has already thrown away. A stream that is gifted again after
    // being evicted gets a total rebuilt from that gift onward, which is a real figure and not the
    // whole one. The set is what lets the read say so: without it a partial total and a complete one
    // are the same shape, and a caller cannot tell which it is holding.
    // Bounded by the same cap as the map it annotates, and for the same reason: it is a label on what
    // this process still holds, not a history of the process, and an unbounded set beside a bounded
    // map would be the leak the map's cap was written to stop. The far end is dropped oldest first,
    // exactly like the map's own eviction.
    this.streamGiftTotalsEvicted = new Set();
    this.rankTiers = DEFAULT_RANK_TIERS.map((t) => ({ ...t }));
    this.rankWeights = { ...DEFAULT_RANK_WEIGHTS };
    this.broadcasterStats = new Map(); // uid -> { totalBroadcastSeconds, totalViews, currentLevel }
    this.broadcastSessions = new Map(); // streamId -> session record
    this.underageDeviceLocks = new Map(); // deviceHash -> { uid, dobSubmitted, reason, lockedAtMs }
    this.userDevices = new Map(); // `${deviceHash}:${uid}` -> { deviceHash, uid, lastSeenAtMs }
    this.deviceBans = new Map(); // `${deviceHash}:${uid}` -> { deviceHash, uid, reason, reportId, bannedAtMs, liftedAtMs, liftedBy }
    this.banAppeals = new Map(); // appealId -> { id, uid, kind, statement, status, createdAtMs, decidedAtMs, decidedBy, decisionNote }
    this.moderationReports = new Map();
    // Buyer-initiated refund requests for paid media, waiting for an admin decision.
    this.paidMediaRefundRequests = new Map();
    this.refundPolicy = paidMediaRefundPolicy(env);
    this.moderationSamples = new Map();
    this.moderationDailyUsage = new Map(); // dayKey -> { dayKey, sampleCount, estimatedCostUsd }
    this.moderationDailyUsageByUser = new Map(); // `${dayKey}:${uid}` -> { dayKey, userUid, sampleCount, estimatedCostUsd }
    this.blocks = new Map(); // blockerUid -> Set<blockedUid>
    this.auditLogs = [];
    this.economyConfig = { ...DEFAULT_ECONOMY_CONFIG };
    this.firstPurchaseBonusPercent = resolveFirstPurchaseBonusPercent(env);
    this.rankGiftDiscountEnabled = resolveRankGiftDiscountEnabled(env);
    this.deviceDailyClaims = new Map(); // `${deviceHash}:${dayKey}` -> { lastDailyClaimMs, freeCoinsClaimed }
    this.userDailyFreeCoins = new Map(); // `${uid}:${dayKey}` -> number
    this.dailyActivityCounters = new Map(); // `${uid}:${dayKey}:${activityType}` -> number
    // The agent program. An issuance is the provenance row the ledger entry points at; a gift grant
    // is a gift the platform handed an agent and the agent has not passed on; a coin transfer is one
    // agent-to-account move. They sit beside the ledger, not in it: a gift is not a coin, and the
    // supply arithmetic must not see one as the other.
    this.agentRewardIssuances = new Map(); // `${uid}|${clientKey}` -> issuance
    this.agentGiftGrants = new Map(); // grantId -> grant
    this.agentGiftTransferKeys = new Map(); // `${agentUid}|${clientKey}` -> grantId
    this.agentCoinTransfers = new Map(); // `${fromUid}|${clientKey}` -> transfer
    this._lockChain = Promise.resolve();
  }

  async init() {
    return { ok: true, mode: this.mode };
  }

  async _withLock(fn) {
    const run = this._lockChain.then(() => fn());
    this._lockChain = run.catch(() => {});
    return run;
  }

  _ensureUserSync({ uid, displayName = '', email = '', phoneNumber = '', phoneVerified = false, emailVerified = false }) {
    const safeUid = String(uid || '').trim();
    if (!safeUid) {
      throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
    }
    let user = this.users.get(safeUid);
    let created = false;
    if (!user) {
      created = true;
      const isTreasury = safeUid === PLATFORM_TREASURY_UID;
      user = {
        uid: safeUid,
        displayName: isTreasury ? 'خزينة المنصة' : (displayName || 'مستخدم HUH'),
        email: email || '',
        // The flags travel with the values: only a token claim sets one true, and a screen that
        // shows a number has to read the flag to know whether it was proved.
        emailVerified: Boolean(emailVerified && email),
        phoneNumber: sanitizePhoneNumber(phoneNumber),
        phoneVerified: Boolean(phoneVerified && sanitizePhoneNumber(phoneNumber)),
        photoUrl: null,
        bio: '',
        country: '',
        countryCode: '',
        gender: '',
        dob: null,
        ageYears: 0,
        ageVerified: false,
        ageVerificationStatus: 'UNVERIFIED',
        isAdmin: isTreasury,
        adminRole: isTreasury ? 'SUPER_ADMIN' : 'NONE',
        status: 'ACTIVE',
        sessionsValidAfterMs: 0,
        statusReason: null,
        accessRevokePendingMs: null,
        statusUpdatedAtMs: null,
        statusUpdatedBy: null,
        underageLocked: false,
        underageLockedReason: null,
        underageLockedAtMs: null,
        // Set when the mirror write that tells the rules about this lock failed. NULL means the
        // mirror is up to date.
        underageLockPendingMs: null,
        isAgent: false,
        isHost: false,
        hostStatus: 'NONE',
        agentCommissionPercent: this.economyConfig.agentCommissionPercent,
        // The primary agent's cut of an agent's commission (migration 044).
        primaryCutPercent: DEFAULT_PRIMARY_CUT_PERCENT,
        hostCommissionPercent: this.economyConfig.hostCommissionPercent,
        agencyId: '',
        agencyName: '',
        // Which sub-agent this host is attributed to. Null means nobody recorded one; it is never
        // filled in from a guess, because the agency dashboard pays a commission on it.
        subAgentUid: null,
        referralCode: generateReferralCode(safeUid),
        profileVisibility: 'PUBLIC',
        directMessagePermission: 'EVERYONE',
        acceptedTermsAt: null,
        acceptedPrivacyAt: null,
        deletedAt: null,
        createdAtMs: this.now(),
        updatedAtMs: this.now()
      };
      this.users.set(safeUid, user);
    } else {
      // A rename has to reach the record. This was first-write-wins, so the leaderboard, the gift
      // rows, the admin payout queue, the default agency name and the stream host name all kept the
      // name from the first sync forever, and no route could change it. A blank name still never
      // overwrites a real one.
      // A deleted account stays anonymised. The row keeps the erased identity, and this sync is the
      // one thing that runs on every later sign-in, so letting it write here put the name, the email
      // and the phone number back onto a deleted person.
      if (!user.deletedAt) {
        const nextName = String(displayName || '').trim();
        if (nextName) user.displayName = nextName;
        // One rule per field (contactVerification.js): a different value replaces the stored one and
        // carries the incoming flag rather than the stored one, and only a verified claim raises it.
        const nextEmail = resolveVerifiedContact({
          storedValue: user.email,
          storedVerified: user.emailVerified === true,
          incomingValue: email,
          incomingVerified: emailVerified === true
        });
        user.email = nextEmail.value;
        user.emailVerified = nextEmail.verified;
        const nextPhone = resolveVerifiedContact({
          storedValue: user.phoneNumber,
          storedVerified: user.phoneVerified === true,
          incomingValue: sanitizePhoneNumber(phoneNumber),
          incomingVerified: phoneVerified === true
        });
        user.phoneNumber = nextPhone.value;
        user.phoneVerified = nextPhone.verified;
      }
    }

    if (!this.wallets.has(safeUid)) {
      this.wallets.set(safeUid, {
        uid: safeUid,
        pointsBalance: 0,
        debtCoins: 0,
        heldCoins: 0,
        hostEarningsCoins: 0,
        subAgentsEarningsCoins: 0,
        // Provenance subsets (migration 021): free-sourced points, and the withdrawable part of each
        // earnings bucket. They stay 0 until step 1b writes them.
        freeCoinsRemaining: 0,
        hostEarningsWithdrawableCoins: 0,
        subAgentsEarningsWithdrawableCoins: 0,
        reservedPayoutCoins: 0,
        platformRevenueCoins: 0,
        totalAccumulatedPoints: 0,
        totalPointsSpent: 0,
        lastDailyClaimMs: 0,
        updatedAtMs: this.now()
      });
    }
    // `created` is the only way a caller can tell a first sign-in from a return: the row it just
    // wrote looks the same either way. It is reported, never acted on (docs/PRODUCT_ANALYTICS.md,
    // `signup_completed`).
    return { user: this.users.get(safeUid), wallet: this.wallets.get(safeUid), created };
  }

  _appendLedgerSync({ uid, entryType, bucket = 'POINTS', delta, balanceAfter, idempotencyKey, referenceId = null, description, metadata = {} }) {
    if (this.idempotencyKeys.has(idempotencyKey)) {
      return null;
    }
    this.idempotencyKeys.add(idempotencyKey);
    const entry = {
      id: this.ledger.length + 1,
      entryUuid: crypto.randomUUID(),
      uid,
      entryType,
      bucket,
      delta,
      balanceAfter,
      idempotencyKey,
      referenceId,
      description,
      metadata,
      createdAtMs: this.now()
    };
    this.ledger.unshift(entry);
    return entry;
  }

  _auditSync({ actorUid, action, targetId = null, details = {} }) {
    this.auditLogs.unshift({
      id: this.auditLogs.length + 1,
      actorUid,
      action,
      targetId,
      details,
      createdAtMs: this.now()
    });
  }

  /**
   * Records that a moderation decision removed content. The decision itself lives on the report or
   * the sample; this is the row that makes the removal itself visible in the audit log, which until
   * now never saw a takedown at all - only the decision that led to one.
   */
  async recordModerationTakedownAudit({ actorUid = '', targetId = '', details = {}, dedupeKey = null } = {}) {
    // A row that cannot answer "by whom" is not worth writing: the column is nullable in Postgres
    // and an empty string in memory, so the store refuses it rather than trusting every caller.
    const actor = String(actorUid || '').trim();
    if (!actor) {
      throw new CallEngineError('AUDIT_ACTOR_REQUIRED', 'سجل إزالة المحتوى يحتاج فاعلاً', 500);
    }
    return this._withLock(() => {
      const key = dedupeKey ? String(dedupeKey) : null;
      if (key && this.auditLogs.some((e) => e.action === 'MODERATION_CONTENT_TAKEN_DOWN' && e.details?.dedupeKey === key)) {
        return { ok: true, duplicate: true };
      }
      this._auditSync({
        actorUid: actor,
        action: 'MODERATION_CONTENT_TAKEN_DOWN',
        targetId,
        details: { ...details, dedupeKey: key }
      });
      return { ok: true, duplicate: false };
    });
  }

  /**
   * Records a refused admin authentication in the audit log. A key caller that names an
   * operator the role map does not know leaves a row here before the 403 reaches them, so a
   * misconfigured or probing client is visible afterwards instead of only in a request log.
   */
  /**
   * A call cost rate or the monthly call budget changed. Those numbers decide what a minute costs
   * and when calls stop, and the route that changes them wrote nothing at all - no audit row, no
   * log line - so "who set the video rate to X" had no answer in the trail.
   *
   * Only the fields that moved are recorded, with both values: a reader should not have to diff two
   * snapshots to see what an operator changed.
   */
  async recordCallConfigChange({ actorUid, previous = {}, next = {} }) {
    const keys = [...new Set([...Object.keys(previous || {}), ...Object.keys(next || {})])]
      .filter((k) => !sameConfigValue((previous || {})[k], (next || {})[k]));
    if (keys.length === 0) return { ok: true, changed: [] };
    const changed = {};
    for (const k of keys) changed[k] = { from: (previous || {})[k] ?? null, to: (next || {})[k] ?? null };
    return this._withLock(() => {
      this._auditSync({ actorUid, action: 'UPDATE_CALL_CONFIG', targetId: 'call_config', details: { changed } });
      return { ok: true, changed: keys };
    });
  }

  async recordAuthAudit({ actorUid = '', action = 'ADMIN_AUTH_REFUSED', targetId = 'admin_auth', details = {} } = {}) {
    return this._withLock(() => {
      this._auditSync({ actorUid: actorUid || 'unknown', action, targetId: targetId || 'admin_auth', details });
      return { ok: true };
    });
  }

  /**
   * Who ended a broadcast, as its own audit row.
   *
   * A stream ended by a moderator and one ended by its host looked the same afterwards: the record
   * carried `endReason` and nothing about the person, so "who stopped this room, and why" could not
   * be answered from the trail. The actor is required - a row that cannot say by whom is not worth
   * writing - and the key makes one stream end one row, so a retried moderation call does not add
   * a second line for the same end.
   */
  async recordStreamEndedAudit({ actorUid = '', streamId = '', details = {}, dedupeKey = null } = {}) {
    const actor = String(actorUid || '').trim();
    if (!actor) {
      throw new CallEngineError('AUDIT_ACTOR_REQUIRED', 'سجل إغلاق البث يحتاج فاعلاً', 500);
    }
    const target = String(streamId || '').trim();
    if (!target) {
      throw new CallEngineError('AUDIT_TARGET_REQUIRED', 'سجل إغلاق البث يحتاج معرّف البث', 500);
    }
    return this._withLock(() => {
      const key = dedupeKey ? String(dedupeKey) : `stream-ended:${target}`;
      if (this.auditLogs.some((e) => e.action === 'STREAM_ENDED' && e.details?.dedupeKey === key)) {
        return { ok: true, duplicate: true };
      }
      this._auditSync({ actorUid: actor, action: 'STREAM_ENDED', targetId: target, details: { ...details, dedupeKey: key } });
      return { ok: true, duplicate: false };
    });
  }

  _creditPlatformRevenueSync({ amount, idempotencyKey, referenceId = null, description, metadata = {}, allowNegative = false }) {
    // A refund the platform absorbed has to come back out of platform revenue, so a caller that
    // is reversing a credit passes allowNegative. Everything else is a credit.
    if (amount === 0 || (amount < 0 && !allowNegative)) return null;
    const { wallet: platWallet } = this._ensureUserSync({ uid: PLATFORM_TREASURY_UID });
    const nextBalance = platWallet.platformRevenueCoins + amount;
    // The ledger row is the record of the move, so the balance moves only when a row was written.
    // Appending second meant a repeated key moved the treasury again while the ledger kept one
    // row, and nothing could see the difference until a reconciliation ran.
    const entry = this._appendLedgerSync({
      uid: PLATFORM_TREASURY_UID,
      entryType: 'PLATFORM_REVENUE',
      bucket: 'PLATFORM_REVENUE',
      delta: amount,
      balanceAfter: nextBalance,
      idempotencyKey,
      referenceId,
      description,
      metadata
    });
    if (!entry) return null;
    platWallet.platformRevenueCoins = nextBalance;
    platWallet.updatedAtMs = this.now();
    return nextBalance;
  }

  _recordActivitySync({ uid, activityType, count = 1 }) {
    const dayKey = new Date(this.now()).toISOString().slice(0, 10);
    const key = `${uid}:${dayKey}:${activityType}`;
    const next = (this.dailyActivityCounters.get(key) || 0) + Number(count || 1);
    this.dailyActivityCounters.set(key, next);
    return next;
  }

  _publicPayoutView(reqItem) {
    return {
      id: reqItem.id,
      uid: reqItem.uid,
      // The reviewer decides on a payout for a person who may no longer have an account. The row
      // carries that state so the decision is made knowing it, instead of the queue looking normal.
      accountDeleted: Boolean(this.users.get(reqItem.uid)?.deletedAt),
      // The name at read time, not the one the row was written with: the operator's question is
      // "who am I paying", and a name frozen at request time goes stale the moment it is corrected.
      // The Postgres reads answer the same way, by joining users.
      displayName: this.users.get(reqItem.uid)?.displayName || '',
      amountCoins: reqItem.amountCoins,
      usdEquivalentCents: reqItem.usdEquivalentCents,
      payoutMethod: reqItem.payoutMethod,
      fromSubAgentsCoins: reqItem.fromSubAgentsCoins,
      fromHostCoins: reqItem.fromHostCoins,
      // A payout reservation never takes from the free pool, so this is 0 here, and the Postgres
      // column has the same default and nothing writes it either. Both shapes return it, so a
      // parity test cannot "find" a difference in whichever store it happened to hit first.
      freeCoinsHeld: Number(reqItem.freeCoinsHeld || 0),
      earliestReviewAtMs: reqItem.earliestReviewAtMs,
      status: reqItem.status,
      reviewerUid: reqItem.reviewerUid,
      // Who made the approval decision, kept apart from reviewerUid, which every later decision
      // overwrites. The two-person rule on PAID reads this.
      approvedByUid: reqItem.approvedByUid || null,
      reviewerNote: reqItem.reviewerNote,
      paymentReference: reqItem.paymentReference,
      createdAtMs: reqItem.createdAtMs,
      reviewedAtMs: reqItem.reviewedAtMs,
      cancelledAtMs: reqItem.cancelledAtMs ?? null,
      refundAdjustments: Array.isArray(reqItem.refundAdjustments) ? reqItem.refundAdjustments : []
    };
  }

  async recordServerActivity({ uid, activityType, count = 1 }) {
    return this._withLock(() => {
      this._ensureUserSync({ uid });
      const totalToday = this._recordActivitySync({ uid, activityType, count });
      return { uid, activityType, countToday: totalToday };
    });
  }

  async getEconomyConfig() {
    return this._withLock(() => ({
      ...this.economyConfig,
      // The number an operator reads is the hold the money path applies, not a constant beside it.
      payoutHoldHours: Math.round(this._payoutHoldMs() / 3600000), payoutHoldHoursOverride: this.payoutHoldHoursOverride
    }));
  }
  // ---------------------------------------------------------------------------
  // Paid gift catalog, gift feed and account ranks
  // ---------------------------------------------------------------------------

  _resolveGiftForPrice({ giftId, coinsCost, allowMediaUnlock = false }) {
    if (allowMediaUnlock && String(giftId || '').trim().startsWith('media_')) {
      const price = Number(coinsCost);
      if (!Number.isInteger(price) || price <= 0 || price > MAX_PAID_MEDIA_COINS) {
        throw new CallEngineError('INVALID_MEDIA_PRICE', 'سعر فتح المحتوى المدفوع غير صالح', 400);
      }
      return { giftId: String(giftId).trim(), name: 'فتح محتوى خاص 🔓', coinsCost: price };
    }
    const resolved = resolveGiftPrice(this.giftCatalog, { giftId, coinsCost });
    if (resolved.error === 'UNKNOWN_GIFT_ID') {
      throw new CallEngineError('UNKNOWN_GIFT_ID', 'معرف الهدية غير معتمد في كتالوج الخادم', 400);
    }
    if (resolved.error === 'GIFT_UNAVAILABLE') {
      throw new CallEngineError('GIFT_UNAVAILABLE', 'هذه الهدية غير متاحة حالياً', 400);
    }
    if (resolved.error === 'GIFT_PRICE_MISMATCH') {
      throw new CallEngineError('GIFT_PRICE_MISMATCH', 'سعر الهدية لا يطابق السعر الرسمي المعتمد على الخادم', 400, {
        expectedCoinsCost: resolved.expectedCoinsCost,
        receivedCoinsCost: resolved.receivedCoinsCost
      });
    }
    return resolved.gift;
  }

  async getGiftCatalog({ includeInactive = false, discountPercent = 0 } = {}) {
    return this._withLock(() => {
      const gifts = Array.from(this.giftCatalog.values())
        .filter((g) => includeInactive || g.isActive !== false)
        .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || a.giftId.localeCompare(b.giftId));
      if (includeInactive) return gifts.map((g) => ({ ...g }));
      // `coinsCost` stays the list price; `userCoinsCost` is what this caller is charged, from
      // the same function the send path charges with.
      return gifts.map((g) => ({
        ...publicGiftView(g),
        userCoinsCost: giftPriceForUser({ listCoinsCost: g.coinsCost, discountPercent })
      }));
    });
  }

  /**
   * The rank discount this account gets on gifts, as a percentage. Published to the gift list so
   * the app does not have to recompute the rule.
   */
  async getGiftDiscountPercent(uid) {
    return this._withLock(() => this._giftDiscountPercentFor(uid));
  }

  async replaceGiftCatalog(entries, { actorUid = 'system' } = {}) {
    // Throws before anything is touched: a duplicate id, an empty list, more than the cap, or a list
    // with no active gift. The catalog is the price the ledger charges, so a half-applied replace is
    // worse than a refused one, and a refusal leaves the previous catalog exactly as it was.
    const normalized = normalizeGiftCatalog(entries);
    return this._withLock(() => {
      const kept = new Set(normalized.map((g) => g.giftId));
      const removedGiftIds = Array.from(this.giftCatalog.keys()).filter((id) => !kept.has(id)).sort();
      this.giftCatalog = new Map(normalized.map((g) => [g.giftId, { ...g }]));
      this._auditSync({
        actorUid,
        action: 'GIFT_CATALOG_REPLACED',
        targetId: 'gift_catalog',
        details: {
          gifts: normalized.map((g) => ({ giftId: g.giftId, coinsCost: g.coinsCost })),
          // A replace is destructive: every id missing from the new list is gone. The gift_events rows
          // that named it keep their own copy of the name and the price, so they still render and they
          // already settled when they were sent; what they lose is the catalog's emoji and animation
          // slot. The count is here so a drop is visible in the trail, not only in a diff of two rows.
          removedGiftIds,
          // `giftEventCountsByGiftId`, not a filter over `giftEvents`: the log is trimmed at 5000, so
          // counting it reported the cap instead of the number of gifts that point at the id, and
          // that number is what tells an operator whether a drop is safe. Postgres counts the whole
          // `gift_events` table; this counter is the same question asked of the same events.
          removedGiftEventCounts: Object.fromEntries(
            removedGiftIds.map((id) => [id, this.giftEventCountsByGiftId.get(id) || 0])
          )
        }
      });
      return normalized.map((g) => ({ ...g }));
    });
  }

  _recordGiftEventSync({ senderUid, recipientUid, giftId, giftName, coinsCost, streamId = null, isPublic = false }) {
    const sender = this.users.get(senderUid);
    const recipient = this.users.get(recipientUid);
    const event = {
      id: `gift_evt_${crypto.randomUUID()}`,
      senderUid,
      senderName: sender?.displayName || '',
      recipientUid,
      recipientName: recipient?.displayName || '',
      giftId,
      giftName,
      coinsCost: Number(coinsCost) || 0,
      streamId,
      isPublic: Boolean(isPublic),
      createdAtMs: this.now()
    };
    this.giftEvents.push(event);
    if (this.giftEvents.length > 5000) this.giftEvents.splice(0, this.giftEvents.length - 5000);
    // Counted here, with the same predicate the list filters on and outside the trim: a gift that
    // the feed may show is one this counter counted, whatever has since fallen off the log.
    if (isPublicGiftEvent(event)) {
      const uid = event.recipientUid;
      this.giftReceivedPublicCounts.set(uid, (this.giftReceivedPublicCounts.get(uid) || 0) + 1);
    }
    // Counted here too, outside the trim and for every gift whatever its visibility, because this is
    // what a catalog drop reports and what Postgres's `COUNT(*) ... GROUP BY gift_id` answers.
    this.giftEventCountsByGiftId.set(giftId, (this.giftEventCountsByGiftId.get(giftId) || 0) + 1);
    // The per-stream total answers a public question, so it aggregates exactly what the feed would
    // show: a private gift moves neither, which is the only way the two can agree by construction
    // rather than by two filters that happen to match today.
    if (streamId && isPublicGiftEvent(event)) this._addStreamGiftTotalsSync(String(streamId), event);
    return event;
  }

  /**
   * The newest `limit` gifts first, by the instant the store recorded them.
   *
   * The array is in insertion order and `createdAtMs` is the store clock at that moment, so "the
   * last N inserted" and "the N newest" are the same list only while the clock never steps back. A
   * backdated row - a replay, or a clock that stepped - landed at the top here and at the bottom in
   * Postgres, which reads `ORDER BY created_at DESC`. Ties keep the later insertion first, which is
   * the same order for a clock that has not moved.
   */
  _newestGiftEventsFirst(events, limit) {
    return events
      .map((event, index) => ({ event, index }))
      .sort((a, b) => (b.event.createdAtMs - a.event.createdAtMs) || (b.index - a.index))
      .slice(0, limit)
      .map(({ event }) => event);
  }

  _addStreamGiftTotalsSync(streamId, event) {
    let agg = this.streamGiftTotals.get(streamId);
    if (!agg) {
      agg = {
        streamId,
        coinsTotal: 0,
        giftCount: 0,
        senders: new Set(),
        byGift: new Map(),
        byRecipient: new Map(),
        firstGiftAtMs: null,
        lastGiftAtMs: null
      };
      this.streamGiftTotals.set(streamId, agg);
      if (this.streamGiftTotals.size > MAX_TRACKED_STREAM_TOTALS) {
        // Least recently updated first out. A stream that is still taking gifts moves to the back
        // below, so an active room is never the one evicted.
        const oldest = this.streamGiftTotals.keys().next().value;
        if (oldest !== streamId) {
          this.streamGiftTotals.delete(oldest);
          this._markStreamGiftTotalsEvicted(oldest);
        }
      }
    } else {
      this.streamGiftTotals.delete(streamId);
      this.streamGiftTotals.set(streamId, agg);
    }
    const coins = Number(event.coinsCost) || 0;
    agg.coinsTotal += coins;
    agg.giftCount += 1;
    agg.senders.add(event.senderUid);
    agg.firstGiftAtMs = agg.firstGiftAtMs === null ? event.createdAtMs : Math.min(agg.firstGiftAtMs, event.createdAtMs);
    agg.lastGiftAtMs = agg.lastGiftAtMs === null ? event.createdAtMs : Math.max(agg.lastGiftAtMs, event.createdAtMs);
    const gift = agg.byGift.get(event.giftId)
      || { giftId: event.giftId, giftName: event.giftName || '', count: 0, coins: 0 };
    gift.count += 1;
    gift.coins += coins;
    if (event.giftName) gift.giftName = event.giftName;
    agg.byGift.set(event.giftId, gift);
    const recipient = agg.byRecipient.get(event.recipientUid)
      || { uid: event.recipientUid, name: event.recipientName || '', gifts: 0, coins: 0 };
    recipient.gifts += 1;
    recipient.coins += coins;
    if (event.recipientName) recipient.name = event.recipientName;
    agg.byRecipient.set(event.recipientUid, recipient);
    return agg;
  }

  // Remembered, not counted: the numbers this stream has already lost are gone, and the only honest
  // thing left to do is tell the next reader that what it sees is not the whole story. The set holds
  // at most as many ids as the map holds aggregates, and drops the oldest the same way.
  _markStreamGiftTotalsEvicted(streamId) {
    // Re-adding moves it to the back, so a room evicted again is the last one forgotten.
    this.streamGiftTotalsEvicted.delete(streamId);
    this.streamGiftTotalsEvicted.add(streamId);
    while (this.streamGiftTotalsEvicted.size > MAX_TRACKED_STREAM_TOTALS) {
      this.streamGiftTotalsEvicted.delete(this.streamGiftTotalsEvicted.values().next().value);
    }
  }

  _streamGiftTotalsViewSync(streamId) {
    const agg = this.streamGiftTotals.get(streamId);
    // False only in the memory store, and only for a stream the cap has evicted: the numbers are the
    // ones this process still holds, which are not the stream's whole total. Postgres keeps the
    // history, so it always answers true. No other field changes - a caller reading giftCount gets
    // exactly the figure it got before, with this saying whether that figure is the whole one.
    const complete = !this.streamGiftTotalsEvicted.has(streamId);
    if (!agg) {
      return {
        streamId,
        complete,
        coinsTotal: 0,
        giftCount: 0,
        uniqueSenders: 0,
        firstGiftAtMs: null,
        lastGiftAtMs: null,
        topGifts: [],
        recipients: []
      };
    }
    return {
      streamId,
      complete,
      coinsTotal: agg.coinsTotal,
      giftCount: agg.giftCount,
      uniqueSenders: agg.senders.size,
      firstGiftAtMs: agg.firstGiftAtMs,
      lastGiftAtMs: agg.lastGiftAtMs,
      topGifts: [...agg.byGift.values()]
        .sort((a, b) => (b.coins - a.coins) || (b.count - a.count) || a.giftId.localeCompare(b.giftId))
        .slice(0, TOP_GIFTS_IN_STREAM_TOTALS)
        .map((g) => ({ ...g })),
      recipients: [...agg.byRecipient.values()]
        .sort((a, b) => (b.coins - a.coins) || a.uid.localeCompare(b.uid))
        .map((r) => ({ ...r }))
    };
  }

  async getStreamGiftTotals({ streamId } = {}) {
    const key = String(streamId || '').trim();
    return this._withLock(() => this._streamGiftTotalsViewSync(key));
  }

  async getBroadcastSessionHost({ streamId } = {}) {
    const key = String(streamId || '').trim();
    return this._withLock(() => this.broadcastSessions.get(key)?.hostUid || null);
  }

  async listGiftFeedPage({ limit = 20, streamId = null, before = null } = {}) {
    return this._withLock(() => {
      const cursor = normalizeGiftFeedCursor(before);
      // A first page is bounded exactly as it was; a paging caller may ask for more.
      const safeLimit = Math.max(1, Math.min(cursor ? MAX_GIFT_FEED_PAGE : MAX_GIFT_FEED_LIMIT, Number(limit) || 20));
      const streamKey = String(streamId || '').trim();
      const pool = this.giftEvents.filter((e) => isPublicGiftEvent(e) && (!streamKey || e.streamId === streamKey));
      const ordered = this._newestGiftEventsFirst(pool, pool.length);
      // The cursor names the last row of the previous page. Continuing after that row rather than
      // after its instant keeps ties whole: two gifts recorded in the same millisecond are paged,
      // not skipped or repeated.
      //
      // When that row is not in this page's pool the fallback is the instant comparison, which is
      // also what Postgres does for the same cursor: a trimmed cursor then returns nothing, because
      // everything older than it has been trimmed too, and the caller sees the end of the feed.
      let rest = ordered;
      if (cursor) {
        const at = cursor.id ? ordered.findIndex((e) => e.id === cursor.id) : -1;
        rest = at >= 0 ? ordered.slice(at + 1) : ordered.filter((e) => e.createdAtMs < cursor.createdAtMs);
      }
      const gifts = rest.slice(0, safeLimit).map((e) => ({ ...e }));
      const nextCursor = rest.length > gifts.length
        ? `${gifts[gifts.length - 1].createdAtMs}:${gifts[gifts.length - 1].id}`
        : null;
      return { gifts, nextCursor };
    });
  }

  async listGiftFeed({ limit = 20 } = {}) {
    const page = await this.listGiftFeedPage({ limit });
    return page.gifts;
  }

  /**
   * Lifetime coins this account paid for: Google Play coin packs that were not voided, plus paid
   * subscription periods that were not clawed back.
   *
   * A tier means money spent, and totalAccumulatedPoints is not that. Every free grant - the daily
   * bonus, a mission reward, the first-purchase bonus - adds to it, and free coins are spent first,
   * so an account that never bought a coin could reach a paying tier on daily bonuses alone and then
   * take the tier's gift discount off the host's and the platform's share of every gift it sent.
   */
  _purchasedCoinsSync(uid) {
    let total = 0;
    for (const tx of this.iapTokens.values()) {
      if (tx.uid !== uid || tx.isVoided) continue;
      total += Number(tx.coinsCredited) || 0;
    }
    const clawedBack = new Set();
    for (const e of this.ledger) {
      if (e.uid !== uid) continue;
      const key = String(e.idempotencyKey || '');
      if (key.startsWith('sub_clawback_')) clawedBack.add(key.slice('sub_clawback_'.length));
    }
    for (const [grantKey, grant] of this.subscriptionGrants) {
      if (grant.uid !== uid || clawedBack.has(grantKey)) continue;
      total += Number(grant.coinsCredited) || 0;
    }
    return total;
  }

  _rankInputsFor(uid) {
    const { wallet } = this._ensureUserSync({ uid });
    const counts = { GIFT_SENT: 0, GIFT_RECEIVED: 0, MATCH_COMPLETED: 0, STREAM_WATCHED: 0 };
    for (const [key, value] of this.dailyActivityCounters) {
      if (!key.startsWith(`${uid}:`)) continue;
      const type = key.slice(key.lastIndexOf(':') + 1);
      if (counts[type] !== undefined) counts[type] += Number(value) || 0;
    }
    return {
      purchasedCoins: this._purchasedCoinsSync(uid),
      spentCoins: wallet.totalPointsSpent || 0,
      giftsSent: counts.GIFT_SENT,
      giftsReceived: counts.GIFT_RECEIVED,
      callsCompleted: counts.MATCH_COMPLETED
    };
  }

  /** How much this account's rank takes off a gift price. 0 for the first tier. */
  _giftDiscountPercentFor(uid) {
    if (!this.rankGiftDiscountEnabled) return 0;
    const inputs = this._rankInputsFor(uid);
    const score = computeRankScore(inputs, this.rankWeights);
    const resolved = resolveRankTier(score, this.rankTiers);
    const index = this.rankTiers.findIndex((t) => t.tier === resolved.tier);
    return giftDiscountPercentForIndex(index);
  }

  async getUserRank(uid) {
    return this._withLock(() => {
      const inputs = this._rankInputsFor(uid);
      const score = computeRankScore(inputs, this.rankWeights);
      return {
        ...resolveRankTier(score, this.rankTiers),
        giftDiscountPercent: this._giftDiscountPercentFor(uid),
        inputs
      };
    });
  }

  /**
   * The creator leaderboard, over the same inputs `getUserRank` scores: coins ever credited,
   * coins ever spent, gifts sent, gifts received and calls completed. An account that has done
   * none of those scores zero and is left off; a profile its owner keeps private is never
   * listed; a deleted, suspended or banned account is not ranked.
   */
  async getCreatorLeaderboard({ limit, viewerUid = null } = {}) {
    return this._withLock(() => {
      const safeLimit = clampLeaderboardLimit(limit);
      const rows = [];
      for (const [uid, user] of this.users) {
        if (uid === PLATFORM_TREASURY_UID) continue;
        if (user.deletedAt) continue;
        // Only an account explicitly ACTIVE is ranked. An unrecorded status is not a pass, which is
        // also what the Postgres statement does with `u.status = 'ACTIVE'`.
        if (String(user.status || '').toUpperCase() !== 'ACTIVE') continue;
        if (String(user.profileVisibility || 'PUBLIC').toUpperCase() === 'PRIVATE') continue;
        const score = computeRankScore(this._rankInputsFor(uid), this.rankWeights);
        if (score <= 0) continue;
        rows.push({ uid, displayName: user.displayName, countryCode: user.countryCode, score });
      }
      rows.sort((a, b) => (b.score - a.score) || (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0));
      const ranked = rows.map((row, index) => ({ ...row, position: index + 1 }));
      const entries = ranked.slice(0, safeLimit).map((row) => shapeLeaderboardEntry(row, this.rankTiers));
      const viewer = viewerUid ? ranked.find((row) => row.uid === viewerUid) : null;
      return shapeLeaderboardResponse({
        entries,
        totalRanked: ranked.length,
        me: viewer ? shapeLeaderboardEntry(viewer, this.rankTiers) : null
      });
    });
  }

  async getRankTiers() {
    return this._withLock(() => this.rankTiers.map((t) => ({ ...t })));
  }

  async setRankTiers(tiers, { actorUid = 'system' } = {}) {
    const normalized = validateRankTiers(tiers);
    return this._withLock(() => {
      this.rankTiers = normalized.map((t) => ({ ...t }));
      this._auditSync({ actorUid, action: 'RANK_TIERS_REPLACED', targetId: 'rank_tiers', details: { tiers: normalized.map((t) => ({ tier: t.tier, minScore: t.minScore })) } });
      return this.rankTiers.map((t) => ({ ...t }));
    });
  }

  async getPublicProfile(uid, { viewerUid = null, viewerIsStaff = false } = {}) {
    return this._withLock(() => {
      const { user } = this._ensureUserSync({ uid });
      if (isProfileHiddenFrom(user, { viewerUid, viewerIsStaff })) {
        throw new CallEngineError('PROFILE_HIDDEN', 'هذا الحساب اختار إخفاء ملفه الشخصي', 403);
      }
      const inputs = this._rankInputsFor(uid);
      const rank = resolveRankTier(computeRankScore(inputs, this.rankWeights), this.rankTiers);
      const received = this.giftEvents.filter((e) => e.recipientUid === uid && isPublicGiftEvent(e));
      // The badge a screen renders beside the name. Derived here, from the account row and the
      // program flag, so every caller reads one answer instead of matching on a display string.
      const badge = resolveAccountBadge(user, { enabled: this._agentRewardsEnabledSync() });
      return {
        uid,
        displayName: user.displayName || '',
        ...(badge ? { badge } : {}),
        rank: {
          tier: rank.tier,
          name: rank.name,
          nameEn: rank.nameEn,
          score: rank.score,
          progress: rank.progress,
          nextTier: rank.nextTier
        },
        // The same question the list below answers, without the 5000-row cap: `giftEvents` is
        // trimmed, so counting it answered 5000 for an account that had received more, and the
        // activity counter is the wrong counter - it is incremented for every gift whatever its
        // visibility, because rank reads it and a private gift is still a gift that was sent. This
        // is `giftReceivedPublicCounts`, which `_recordGiftEventSync` increments under the list's own
        // predicate and never trims, so the number and the list agree by construction and Postgres
        // answers the same question from `GIFT_EVENT_PUBLIC_SQL`.
        giftsReceivedCount: this.giftReceivedPublicCounts.get(uid) || 0,
        recentGifts: this._newestGiftEventsFirst(received, 10).map((e) => ({
          giftId: e.giftId,
          giftName: e.giftName,
          coinsCost: e.coinsCost,
          senderName: e.senderName,
          createdAtMs: e.createdAtMs
        }))
      };
    });
  }


  /**
   * The minimum an operator needs to confirm they are acting on the right account (H48).
   *
   * A ban or a role change is aimed by a uid, and a typed uid identifies nothing to the person
   * about to act on it. This is the identity line that confirmation needs and nothing more: no
   * email, no phone, no wallet. Null for an unknown uid, so the route answers 404 instead of an
   * empty object that reads like an account - and this must not go through _ensureUserSync,
   * which would create the account it was asked about.
   */
  async getAdminAccountSummary(uid) {
    return this._withLock(() => {
      const user = this.users.get(String(uid || '').trim());
      if (!user || user.deletedAt) return null;
      return {
        uid: user.uid,
        displayName: user.displayName || '',
        status: user.status || 'ACTIVE',
        isHost: Boolean(user.isHost),
        agencyName: user.agencyName || null
      };
    });
  }

  async updateEconomyConfig({ reviewerUid, hostCommissionPercent, agentCommissionPercent, payoutHoldHours, coinTransferCoinsPerUsd }) {
    return this._withLock(() => {
      const nextHost = hostCommissionPercent !== undefined ? hostCommissionPercent : this.economyConfig.hostCommissionPercent;
      const nextAgent = agentCommissionPercent !== undefined ? agentCommissionPercent : this.economyConfig.agentCommissionPercent;
      const split = validateCommissionPair(nextHost, nextAgent, this.economyConfig.minPlatformPercent);
      const holdHours = payoutHoldHours !== undefined ? normalizePayoutHoldHours(payoutHoldHours) : null;
      if (holdHours !== null) this.payoutHoldHoursOverride = holdHours;
      // The transfer rate is its own setting: null clears it, and a number has to be a positive
      // integer, because a fractional rate makes the coin-to-cent answer depend on rounding.
      let rate = this.economyConfig.coinTransferCoinsPerUsd ?? null;
      if (coinTransferCoinsPerUsd !== undefined) {
        if (coinTransferCoinsPerUsd === null) rate = null;
        else {
          const next = Number(coinTransferCoinsPerUsd);
          if (!Number.isInteger(next) || next <= 0) {
            throw new CallEngineError('INVALID_COIN_TRANSFER_RATE', 'سعر تحويل العملات يجب أن يكون رقماً صحيحاً أكبر من صفر', 400);
          }
          rate = next;
        }
      }
      this.economyConfig = {
        ...this.economyConfig,
        ...split,
        coinTransferCoinsPerUsd: rate
      };
      this._auditSync({
        actorUid: reviewerUid,
        action: 'UPDATE_ECONOMY_CONFIG',
        targetId: 'economy_config',
        details: holdHours === null
          ? { ...split, coinTransferCoinsPerUsd: rate }
          : { ...split, payoutHoldHours: holdHours, coinTransferCoinsPerUsd: rate }
      });
      return { ...this.economyConfig, payoutHoldHours: Math.round(this._payoutHoldMs() / 3600000), payoutHoldHoursOverride: this.payoutHoldHoursOverride };
    });
  }

  // ==========================================================
  // Broadcast badges (Memory store)
  // ==========================================================
  async getBadgeLevels() {
    return this._withLock(() => this.badgeLevels.map((l) => ({ ...l })));
  }

  async updateBadgeLevels({ reviewerUid, levels }) {
    return this._withLock(() => {
      const validated = validateBadgeLevels(levels);
      this.badgeLevels = validated;
      for (const stats of this.broadcasterStats.values()) {
        stats.currentLevel = computeBadgeLevel(stats, this.badgeLevels);
      }
      this._auditSync({
        actorUid: reviewerUid,
        action: 'UPDATE_BADGE_LEVELS',
        targetId: 'badge_levels',
        details: { levels: validated }
      });
      return this.badgeLevels.map((l) => ({ ...l }));
    });
  }

  _badgeStatusFor(uid) {
    const stats = this.broadcasterStats.get(uid) || {
      uid,
      totalBroadcastSeconds: 0,
      totalViews: 0,
      currentLevel: 0
    };
    return {
      stats: { ...stats },
      ...badgeProgress(stats, this.badgeLevels)
    };
  }

  async getMyBadgeStatus(uid) {
    return this._withLock(() => {
      this._ensureUserSync({ uid });
      return this._badgeStatusFor(uid);
    });
  }

  async recordBroadcastSession({ streamId, hostUid, startedAtMs, endedAtMs, totalJoins = 0, peakViewers = 0 }) {
    return this._withLock(() => {
      const safeStreamId = String(streamId || '').trim();
      const safeHost = String(hostUid || '').trim();
      if (!safeStreamId || !safeHost) {
        throw new CallEngineError('INVALID_BROADCAST_SESSION', 'بيانات جلسة البث غير مكتملة', 400);
      }
      if (this.broadcastSessions.has(safeStreamId)) {
        return { duplicate: true, levelUp: null, ...this._badgeStatusFor(safeHost) };
      }
      const start = Number(startedAtMs);
      const end = Number(endedAtMs);
      let durationSeconds = Math.floor((end - start) / 1000);
      if (!Number.isFinite(durationSeconds) || durationSeconds < 0) durationSeconds = 0;
      if (durationSeconds > MAX_BROADCAST_SESSION_SECONDS) durationSeconds = MAX_BROADCAST_SESSION_SECONDS;
      const joins = Math.max(0, Math.min(Math.floor(Number(totalJoins) || 0), MAX_SESSION_JOINS));
      const peak = Math.max(0, Math.min(Math.floor(Number(peakViewers) || 0), MAX_SESSION_JOINS));

      this._ensureUserSync({ uid: safeHost });
      const session = {
        id: `bs_${crypto.randomUUID()}`,
        streamId: safeStreamId,
        hostUid: safeHost,
        startedAtMs: Number.isFinite(start) ? start : 0,
        endedAtMs: Number.isFinite(end) ? end : 0,
        durationSeconds,
        totalJoins: joins,
        peakViewers: peak,
        createdAtMs: this.now()
      };
      this.broadcastSessions.set(safeStreamId, session);

      let stats = this.broadcasterStats.get(safeHost);
      if (!stats) {
        stats = { uid: safeHost, totalBroadcastSeconds: 0, totalViews: 0, currentLevel: 0, updatedAtMs: 0 };
        this.broadcasterStats.set(safeHost, stats);
      }
      const prevLevel = stats.currentLevel;
      stats.totalBroadcastSeconds += durationSeconds;
      stats.totalViews += joins;
      stats.currentLevel = computeBadgeLevel(stats, this.badgeLevels);
      stats.updatedAtMs = this.now();
      const levelUp = stats.currentLevel > prevLevel
        ? { fromLevel: prevLevel, toLevel: stats.currentLevel }
        : null;
      if (levelUp) {
        this._auditSync({
          actorUid: 'system_badges',
          action: 'BADGE_LEVEL_UP',
          targetId: safeHost,
          details: { fromLevel: prevLevel, toLevel: stats.currentLevel, streamId: safeStreamId }
        });
      }
      return { duplicate: false, session: { ...session }, levelUp, ...this._badgeStatusFor(safeHost) };
    });
  }

  /**
   * Every account's two entitlement values, for the claims backfill.
   *
   * One page at a time, ordered by uid, so a backfill can walk the whole table without holding it
   * in memory. The values are the same two the write path uses: the subscription view's `active`
   * and the stored badge level.
   */
  /**
   * Every account's status, paged. The backfill that writes `status` onto the user document walks
   * this rather than writing a blanket ACTIVE: an account suspended before the field existed holds
   * SUSPENDED here, and a blanket write would put the lie back that the field exists to remove.
   */
  async listUserStatuses({ limit = 500, offset = 0 } = {}) {
    return this._withLock(() => {
      const uids = [...this.users.keys()].filter((uid) => uid !== PLATFORM_TREASURY_UID).sort();
      const page = uids.slice(Number(offset) || 0, (Number(offset) || 0) + (Number(limit) || 500));
      return page.map((uid) => {
        const user = this.users.get(uid) || {};
        // The deleted state travels with the status. Deletion writes DELETED onto the document and
        // leaves the ledger's column alone, because that column accepts three words and DELETED is
        // not one of them - so a backfill reading only `status` would read a deleted account as
        // ACTIVE and write that over the document.
        return {
          uid,
          status: String(user.status || 'ACTIVE').toUpperCase(),
          deletedAt: user.deletedAt ? Number(user.deletedAt) : null
        };
      });
    });
  }

  async listEntitlementSnapshot({ limit = 500, offset = 0 } = {}) {
    return this._withLock(() => {
      const uids = [...this.users.keys()].filter((uid) => uid !== PLATFORM_TREASURY_UID).sort();
      const page = uids.slice(Number(offset) || 0, (Number(offset) || 0) + (Number(limit) || 500));
      return page.map((uid) => ({
        uid,
        vipActive: this._subscriptionViewSync(uid).active === true,
        broadcastLevel: this.broadcasterStats.get(uid)?.currentLevel || 0
      }));
    });
  }

  async listBadgeUsers({ phoneOnly = true } = {}) {
    return this._withLock(() => {
      const out = [];
      for (const user of this.users.values()) {
        if (user.uid === PLATFORM_TREASURY_UID) continue;
        if (phoneOnly && !String(user.phoneNumber || '').trim()) continue;
        const stats = this.broadcasterStats.get(user.uid);
        out.push({
          uid: user.uid,
          displayName: user.displayName,
          phoneNumber: user.phoneNumber || '',
          // A super admin reading this list has to be able to tell a proved number from a typed one.
          phoneVerified: user.phoneVerified === true,
          emailVerified: user.emailVerified === true,
          totalBroadcastSeconds: stats?.totalBroadcastSeconds || 0,
          totalViews: stats?.totalViews || 0,
          currentLevel: stats?.currentLevel || 0
        });
      }
      out.sort((a, b) => b.totalBroadcastSeconds - a.totalBroadcastSeconds || b.totalViews - a.totalViews);
      return out.slice(0, BADGE_ADMIN_USERS_LIMIT);
    });
  }

  async ensureUser(input) {
    return this._withLock(() => {
      const { user, wallet, created } = this._ensureUserSync(input);
      return { user: this._publicUser(user), wallet: { ...wallet }, created };
    });
  }

  async getUserGateState(uid) {
    return this._withLock(() => {
      const { user, wallet } = this._ensureUserSync({ uid });
      return { user: this._publicUser(user), wallet: { ...wallet } };
    });
  }

  /** Reads the gate state without creating anything. Null when this user has never been seen. */
  async getUserGateStateReadOnly(uid) {
    const safeUid = String(uid || '').trim();
    if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
    return this._withLock(() => {
      const user = this.users.get(safeUid);
      if (!user) return null;
      const wallet = this.wallets.get(safeUid) || null;
      return { user: this._publicUser(user), wallet: wallet ? { ...wallet } : null };
    });
  }

  /**
   * The revocation mark could not be written to Firestore. The ledger is the authority and the ban
   * stands, but the mirror the rules read is missing, so the row carries a flag until it lands: the
   * account's next authenticated request retries it. A column, not process memory, so a restart
   * cannot lose it.
   */
  async markAccessRevokePending({ uid, atMs = Date.now() } = {}) {
    const safeUid = String(uid || '').trim();
    if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
    return this._withLock(() => {
      const { user } = this._ensureUserSync({ uid: safeUid });
      user.accessRevokePendingMs = Number(atMs);
      return { uid: safeUid, accessRevokePendingMs: user.accessRevokePendingMs };
    });
  }

  async clearAccessRevokePending({ uid } = {}) {
    const safeUid = String(uid || '').trim();
    if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
    return this._withLock(() => {
      const { user } = this._ensureUserSync({ uid: safeUid });
      user.accessRevokePendingMs = null;
      return { uid: safeUid, accessRevokePendingMs: null };
    });
  }

  /**
   * Refuses every token this account already holds, without touching the next sign-in: the gate
   * compares a token's auth_time against this mark, and a fresh authentication is newer.
   */
  async markSessionsValidAfter({ uid, atMs = Date.now() } = {}) {
    const safeUid = String(uid || '').trim();
    if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
    return this._withLock(() => {
      const { user } = this._ensureUserSync({ uid: safeUid });
      // The mark only ever moves forward. Two instances with skewed clocks, or a caller passing an
      // older instant, would otherwise lower an existing revocation, which is the fail-open
      // direction: the tokens it had already refused would start working again.
      user.sessionsValidAfterMs = Math.max(Number(user.sessionsValidAfterMs || 0), Number(atMs));
      user.updatedAtMs = this.now();
      return { uid: safeUid, sessionsValidAfterMs: user.sessionsValidAfterMs, matched: true };
    });
  }

  /**
   * The underage lock's mirror is behind: the rules read `underageLocked` off the user document and
   * fail closed, so a lock the mirror never received refuses a legitimate applicant. The flag says
   * something is owed and the account's next authenticated request lands it.
   */
  async markUnderageLockPending({ uid, atMs = Date.now() } = {}) {
    const safeUid = String(uid || '').trim();
    if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
    return this._withLock(() => {
      const { user } = this._ensureUserSync({ uid: safeUid });
      user.underageLockPendingMs = Number(atMs);
      return { uid: safeUid, underageLockPendingMs: user.underageLockPendingMs };
    });
  }

  async clearUnderageLockPending({ uid } = {}) {
    const safeUid = String(uid || '').trim();
    if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
    return this._withLock(() => {
      const { user } = this._ensureUserSync({ uid: safeUid });
      user.underageLockPendingMs = null;
      return { uid: safeUid, underageLockPendingMs: null };
    });
  }

  async assertUserCanOperate(uid, { requireAgeVerified = true } = {}) {
    return this._withLock(() => {
      const { user, wallet } = this._ensureUserSync({ uid });
      if (requireAgeVerified) {
        assertAdultVerified(user);
      } else {
        assertAccountActive(user);
      }
      return { user: this._publicUser(user), wallet: { ...wallet } };
    });
  }

  async getIapTransaction(purchaseToken) {
    return this._withLock(() => {
      const tx = this.iapTokens.get(purchaseToken);
      return tx ? { ...tx } : null;
    });
  }

  async markIapAcknowledged(purchaseToken) {
    return this._withLock(() => {
      const tx = this.iapTokens.get(purchaseToken);
      if (tx) {
        tx.acknowledged = true;
      }
      return Boolean(tx);
    });
  }

  /**
   * When this account's profile boost runs out (0 when there is none). A boost is not a stored
   * flag: it is the newest BOOST_PROFILE charge plus the duration, so a client cannot grant it
   * and it survives a restart with the ledger.
   */
  _activeBoostUntilSync(uid) {
    let latest = 0;
    for (const entry of this.ledger) {
      if (entry.uid !== uid || !BOOST_ENTRY_TYPES.includes(entry.entryType)) continue;
      const at = Number(entry.createdAtMs) || 0;
      if (at > latest) latest = at;
    }
    return boostExpiryFrom(latest);
  }

  async getActiveBoostUntil(uid) {
    return this._withLock(() => this._activeBoostUntilSync(uid));
  }


  /** The subscription as the app may show it: no tokens, no order ids, no money in it. */
  _subscriptionViewSync(uid) {
    const row = this.subscriptions.get(uid) || null;
    const plan = row ? resolveSubscriptionPlan(row.planId) : null;
    const until = Number(row?.activeUntilMs) || 0;
    const active = until > this.now();
    return {
      active,
      planId: row?.planId || null,
      productId: row?.productId || null,
      activeUntilMs: until,
      autoRenewing: Boolean(row?.autoRenewing),
      badge: active && plan ? plan.badge : null,
      coinsPerPeriod: plan ? plan.coinsPerPeriod : 0,
      includesMonthlyBoost: Boolean(plan?.includesMonthlyBoost)
    };
  }

  /**
   * Grants one paid subscription period: the allowance, the active-until date, and the boost
   * the plan includes. Keyed on the Play order id, because Google re-delivers the same renewal
   * and the client retries the same token; neither may credit twice.
   */
  async grantSubscriptionPeriod({
    uid,
    displayName = '',
    email = '',
    planId,
    productId,
    purchaseToken,
    orderId = null,
    activeUntilMs,
    autoRenewing = false,
    priceUsd = 0,
    verificationSource = 'google_play_androidpublisher_v3'
  }) {
    return this._withLock(() => {
      if (!uid || !purchaseToken) {
        throw new CallEngineError('INVALID_SUBSCRIPTION_PAYLOAD', 'بيانات الاشتراك غير مكتملة', 400);
      }
      const until = Number(activeUntilMs) || 0;
      if (until <= 0) {
        throw new CallEngineError('INVALID_SUBSCRIPTION_PERIOD', 'تاريخ انتهاء الاشتراك غير صالح', 400);
      }
      const plan = resolveSubscriptionPlan(planId || productId);
      if (!plan) {
        throw new CallEngineError('UNKNOWN_SUBSCRIPTION_ID', 'خطة الاشتراك غير معروفة في كتالوج الخادم', 400);
      }
      const grantKey = `${purchaseToken}:${orderId || until}`;
      // A purchase token belongs to the account that first redeemed it. A later order on the
      // same token for another account is refused even if the verifier let it through.
      for (const g of this.subscriptionGrants.values()) {
        if (g.purchaseToken === purchaseToken && g.uid !== uid) {
          throw new CallEngineError('DUPLICATE_PURCHASE_TOKEN_OTHER_USER', 'رمز الاشتراك مسجل لحساب مستخدم آخر', 409);
        }
      }
      const prior = this.subscriptionGrants.get(grantKey);
      if (prior) {
        const { wallet } = this._ensureUserSync({ uid });
        return { wallet: { ...wallet }, creditedCoins: prior.coinsCredited, duplicate: true, subscription: this._subscriptionViewSync(uid) };
      }
      // The grant key is built from the order id, and an order id the client chose would let the
      // same paid period be credited again under a new key. A period that does not end later than
      // one already granted on this token is that same period, whatever order id it arrives with.
      for (const existing of this.subscriptionGrants.values()) {
        // Two reads of the same period can differ by a moment, so a period that ends within a
        // minute of one already granted on this token is that same period, not a renewal. A real
        // renewal moves the date by a whole plan period.
        if (existing.purchaseToken === purchaseToken && Number(existing.activeUntilMs) >= until - 60_000) {
          const { wallet } = this._ensureUserSync({ uid });
          return {
            wallet: { ...wallet },
            creditedCoins: Number(existing.coinsCredited) || 0,
            duplicate: true,
            duplicatePeriod: true,
            subscription: this._subscriptionViewSync(uid)
          };
        }
      }
      const { user, wallet } = this._ensureUserSync({ uid, displayName, email });
      assertAccountActive(user);
      const nowMs = this.now();
      const coins = Number(plan.coinsPerPeriod) || 0;
      wallet.pointsBalance += coins;
      wallet.totalAccumulatedPoints += coins;
      wallet.updatedAtMs = nowMs;
      this._appendLedgerSync({
        uid,
        entryType: 'SUBSCRIPTION_GRANT',
        bucket: 'POINTS',
        delta: coins,
        balanceAfter: wallet.pointsBalance,
        idempotencyKey: `sub_grant_${grantKey}`,
        referenceId: orderId || purchaseToken,
        description: `نقاط العضوية الشهرية (+${coins} نقطة)`,
        metadata: { planId: plan.planId, productId: plan.productId, orderId, purchaseToken, activeUntilMs: until }
      });
      this.subscriptions.set(uid, {
        planId: plan.planId,
        productId: plan.productId,
        activeUntilMs: until,
        autoRenewing: Boolean(autoRenewing),
        lastOrderId: orderId,
        lastPurchaseToken: purchaseToken,
        priceUsd: Number(priceUsd) || 0,
        verificationSource,
        updatedAtMs: nowMs
      });
      this.subscriptionGrants.set(grantKey, {
        uid,
        planId: plan.planId,
        coinsCredited: coins,
        orderId,
        purchaseToken,
        activeUntilMs: until,
        grantedAtMs: nowMs
      });
      if (plan.includesMonthlyBoost) {
        this._appendLedgerSync({
          uid,
          entryType: SUBSCRIPTION_BOOST_ENTRY_TYPE,
          bucket: 'POINTS',
          delta: 0,
          balanceAfter: wallet.pointsBalance,
          idempotencyKey: `sub_boost_${grantKey}`,
          referenceId: orderId || purchaseToken,
          description: 'تعزيز مجاني ضمن العضوية (24 ساعة)',
          metadata: { planId: plan.planId, purchaseToken, orderId }
        });
      }
      return { wallet: { ...wallet }, creditedCoins: coins, duplicate: false, subscription: this._subscriptionViewSync(uid) };
    });
  }

  async getSubscription(uid) {
    return this._withLock(() => this._subscriptionViewSync(uid));
  }

  /**
   * Which account already redeemed this Play purchase token, or null.
   *
   * A renewal notification carries the token and nothing else that names a person, and the
   * obfuscated account id Google returns cannot be turned back into a uid. The grant rows are the
   * only record that says whose token this is.
   */
  async getSubscriptionUidByPurchaseToken(purchaseToken) {
    if (!purchaseToken) return null;
    return this._withLock(() => {
      for (const grant of this.subscriptionGrants.values()) {
        if (grant.purchaseToken === purchaseToken) return grant.uid;
      }
      return null;
    });
  }

  /** Play says the subscription is over (expired, revoked, refunded). Access ends now. */
  async endSubscription(uid, { reason = 'EXPIRED' } = {}) {
    return this._withLock(() => {
      const row = this.subscriptions.get(uid);
      if (!row) return { ended: false, subscription: this._subscriptionViewSync(uid) };
      row.autoRenewing = false;
      row.activeUntilMs = Math.min(Number(row.activeUntilMs) || 0, this.now());
      row.endReason = reason;
      row.updatedAtMs = this.now();
      this.subscriptions.set(uid, row);
      return { ended: true, subscription: this._subscriptionViewSync(uid) };
    });
  }

  /**
   * Play says a subscription was refunded or revoked (clawback: true) or merely ended
   * (expired, on hold: clawback: false). Access ends now; a refund also takes back the coins
   * each paid period granted, going into debt for any that were already spent.
   */
  async voidSubscription({ purchaseToken, reason = 'RTDN_SUBSCRIPTION_REVOKED', clawback = true }) {
    return this._withLock(() => {
      const grants = Array.from(this.subscriptionGrants.entries()).filter(([, g]) => g.purchaseToken === purchaseToken);
      if (grants.length === 0) {
        throw new CallEngineError('SUBSCRIPTION_NOT_FOUND', 'الاشتراك غير موجود', 404);
      }
      const uid = grants[0][1].uid;
      const { wallet } = this._ensureUserSync({ uid });
      let coinsClawedBack = 0;
      let addedDebt = 0;
      if (clawback) {
        for (const [grantKey, g] of grants) {
          const key = `sub_clawback_${grantKey}`;
          if (this.idempotencyKeys.has(key)) continue;
          const coins = Number(g.coinsCredited) || 0;
          const paidAvailable = Math.max(0, wallet.pointsBalance - (wallet.freeCoinsRemaining || 0));
          const clawedPaid = Math.min(paidAvailable, coins);
          const clawedFree = Math.min(wallet.freeCoinsRemaining || 0, coins - clawedPaid);
          const deducted = clawedPaid + clawedFree;
          const debt = coins - deducted;
          wallet.pointsBalance -= deducted;
          wallet.freeCoinsRemaining = Math.max(0, (wallet.freeCoinsRemaining || 0) - clawedFree);
          wallet.debtCoins = (wallet.debtCoins || 0) + debt;
          this._appendLedgerSync({
            uid,
            entryType: 'SUBSCRIPTION_CLAWBACK',
            bucket: 'POINTS',
            delta: -deducted,
            balanceAfter: wallet.pointsBalance,
            idempotencyKey: key,
            referenceId: purchaseToken,
            description: `استرداد اشتراك (-${coins} نقطة)`,
            metadata: { purchaseToken, reason, coins, deducted, clawedPaid, clawedFree, debt }
          });
          coinsClawedBack += coins;
          addedDebt += debt;
        }
        wallet.updatedAtMs = this.now();
      }
      const row = this.subscriptions.get(uid);
      if (row) {
        row.autoRenewing = false;
        row.activeUntilMs = Math.min(Number(row.activeUntilMs) || 0, this.now());
        row.endReason = reason;
        row.updatedAtMs = this.now();
      }
      this._auditSync({ actorUid: 'system', action: 'SUBSCRIPTION_VOIDED', targetId: uid, details: { purchaseToken, reason, clawback, coinsClawedBack, addedDebt } });
      return { ok: true, uid, coinsClawedBack, addedDebt, subscription: this._subscriptionViewSync(uid) };
    });
  }

  /**
   * The send-coins switch, per account.
   *
   * It is an authorisation control, not a display preference: the server refuses a transfer from an
   * account whose switch is off, whatever the request says, and the wallet payload leaves the option
   * out entirely for that account rather than reporting it as off. An option that is hidden is still
   * an option; one the server does not describe does not exist.
   */
  async setCoinTransferSwitch({ actorUid, uid, enabled, reason = null }) {
    return this._withLock(() => {
      const { user } = this._ensureUserSync({ uid });
      const next = enabled === true;
      const why = String(reason || '').trim();
      // Turning it on is the direction that needs a reason on the record; turning it off is the
      // safe direction and a reason there is optional.
      if (next && !why) {
        throw new CallEngineError('COIN_TRANSFER_REASON_REQUIRED', 'تشغيل تحويل العملات يحتاج سبباً مسجلاً', 400);
      }
      // The switch may not land before the rate. An account with the switch on and no rate has the
      // payout route closed and the transfer refused, which is an account with no way to move its
      // earnings - the one thing the per-account close exists to prevent. The rate is set first,
      // and this refuses the order that would strand an account.
      if (next && (this.economyConfig.coinTransferCoinsPerUsd ?? null) === null) {
        throw new CallEngineError(
          'COIN_TRANSFER_RATE_REQUIRED',
          'لازم تحدد سعر تحويل العملات قبل ما تفتح الخيار للحساب.',
          409
        );
      }
      user.coinTransferEnabled = next;
      user.coinTransferEnabledAtMs = next ? this.now() : null;
      user.coinTransferEnabledBy = next ? String(actorUid || '') : null;
      this._auditSync({
        actorUid: String(actorUid || ''),
        action: next ? 'COIN_TRANSFER_ENABLED' : 'COIN_TRANSFER_DISABLED',
        targetId: uid,
        details: { reason: why || null }
      });
      return { uid, enabled: next };
    });
  }

  /**
   * Whether the account holds the switch. Read by the routes that have to refuse on it, so the
   * answer comes from the ledger and never from the request.
   */
  async isCoinTransferEnabled({ uid }) {
    return this._withLock(() => this._ensureUserSync({ uid }).user.coinTransferEnabled === true);
  }

  /**
   * What the client is told about the option. Null when the switch is off, so the payload has no
   * `coinTransfer` key at all for that account.
   */
  _coinTransferOptionSync(uid, user, wallet) {
    if (user?.coinTransferEnabled !== true) return null;
    const rate = Number(this.economyConfig.coinTransferCoinsPerUsd);
    const availability = this._earningsAvailabilitySync(uid, wallet);
    return {
      // Null is a real answer here: the switch is on and no rate is set, so the app can say the
      // option is not available yet instead of quoting a number the server will refuse.
      rateCoinsPerUsd: Number.isFinite(rate) && rate > 0 ? rate : null,
      availableCoins: availability.availableEarningsCoins,
      unsettledCoins: availability.unsettledCoins,
      settlementHoldHours: availability.settlementHoldHours
    };
  }

  /**
   * Send earned coins to the platform. Sam pays the agent outside the app; the app only moves the
   * coins off the agent's earned buckets and records the rate that was in force.
   *
   * Only the earned buckets move. `pointsBalance` is spendable balance - purchased coins and granted
   * perks both land there - and a perk that can be turned into money is a payout with extra steps,
   * so it is not transferable by construction rather than by a check somebody could reorder.
   */
  async createCoinTransfer({ uid, coins, clientRateCoinsPerUsd, idempotencyKey = null }) {
    return this._withLock(() => {
      const { user, wallet } = this._ensureUserSync({ uid });
      if (user.coinTransferEnabled !== true) {
        throw new CallEngineError('COIN_TRANSFER_DISABLED', 'خيار تحويل العملات غير مفعّل لهذا الحساب', 403);
      }
      const key = String(idempotencyKey || '').trim();
      if (!key) {
        throw new CallEngineError('IDEMPOTENCY_KEY_REQUIRED', 'طلب التحويل يحتاج مفتاح إعادة محاولة', 400);
      }
      const seen = this.coinTransfers.get(`${uid}|${key}`);
      if (seen) {
        // The same key with a different amount is a client bug, not a retry: answering with the
        // first transfer would hide it, so it is refused and the first transfer stays.
        if (Number(seen.coins) !== Number(coins)) {
          throw new CallEngineError('IDEMPOTENCY_KEY_REUSED', 'مفتاح إعادة المحاولة استُخدم بمبلغ مختلف', 409, {
            transferId: seen.id,
            coins: seen.coins
          });
        }
        return { transfer: { ...seen }, duplicate: true };
      }
      const rate = Number(this.economyConfig.coinTransferCoinsPerUsd);
      if (!Number.isFinite(rate) || rate <= 0) {
        throw new CallEngineError('COIN_TRANSFER_RATE_UNSET', 'سعر تحويل العملات غير محدد بعد', 409);
      }
      // The app sends the rate it showed the user. A different number means the setting moved
      // between the screen and the send, and the user would be accepting terms they did not see.
      const shown = Number(clientRateCoinsPerUsd);
      if (!Number.isFinite(shown) || shown !== rate) {
        throw new CallEngineError('COIN_TRANSFER_RATE_CHANGED', 'سعر التحويل تغيّر، حدّث الشاشة وأعد المحاولة', 409, {
          rateCoinsPerUsd: rate
        });
      }
      const amount = Number(coins);
      if (!Number.isInteger(amount) || amount <= 0) {
        throw new CallEngineError('INVALID_COIN_TRANSFER_AMOUNT', 'مبلغ التحويل يجب أن يكون عدداً صحيحاً أكبر من صفر', 400);
      }
      const availability = this._earningsAvailabilitySync(uid, wallet);
      if (availability.availableEarningsCoins < amount) {
        throw new CallEngineError('INSUFFICIENT_EARNINGS', 'رصيد الأرباح القابل للتحويل غير كافٍ', 402, {
          availableEarnings: availability.availableEarningsCoins,
          unsettledCoins: availability.unsettledCoins,
          settlementHoldHours: availability.settlementHoldHours,
          requested: amount
        });
      }
      // Same draw order as a payout: the agency bucket first, then the host bucket, and the bucket
      // and its withdrawable subset move together so they cannot drift apart.
      let remaining = amount;
      const fromSubAgents = Math.min(wallet.subAgentsEarningsWithdrawableCoins || 0, remaining);
      wallet.subAgentsEarningsWithdrawableCoins -= fromSubAgents;
      wallet.subAgentsEarningsCoins -= fromSubAgents;
      remaining -= fromSubAgents;
      const fromHost = remaining;
      wallet.hostEarningsWithdrawableCoins -= fromHost;
      wallet.hostEarningsCoins -= fromHost;
      wallet.updatedAtMs = this.now();

      const transferId = `cointx_${crypto.randomUUID()}`;
      const usdCents = Math.floor((amount * 100) / rate);
      const nowMs = this.now();
      const debits = coinTransferDebits({ uid, key, fromHost, fromAgency: fromSubAgents, wallet, rate, usdCents });
      for (const debit of debits) this._appendLedgerSync({ uid, entryType: 'COIN_TRANSFER_DEBIT', ...debit,
        referenceId: transferId, description: 'تحويل أرباح إلى المنصة' });
      this._creditPlatformRevenueSync({
        amount,
        idempotencyKey: `coin-transfer-credit:${uid}:${key}`,
        referenceId: transferId,
        description: 'تحويل أرباح من وكيل',
        metadata: { rateCoinsPerUsd: rate, usdCents, fromUid: uid }
      });
      const transfer = {
        id: transferId,
        uid,
        coins: amount,
        rateCoinsPerUsd: rate,
        usdCents,
        fromHostCoins: fromHost,
        fromAgencyCoins: fromSubAgents,
        status: 'COMPLETED',
        clientKey: key,
        createdAtMs: nowMs
      };
      this.coinTransfers.set(`${uid}|${key}`, transfer);
      this._auditSync({
        actorUid: uid,
        action: 'COIN_TRANSFER_SENT',
        targetId: transferId,
        details: { coins: amount, rateCoinsPerUsd: rate, usdCents }
      });
      return { transfer: { ...transfer }, duplicate: false };
    });
  }

  // ---------------------------------------------------------------------------------------------
  // The agent program: a badge, a platform reward, an agent-only transfer, and the payout route an
  // operator records for one agent. See docs/AGENT_REWARDS.md for the decision this implements.
  // ---------------------------------------------------------------------------------------------

  _agentRewardsEnabledSync() {
    return resolveAgentRewardsEnabled(this.env);
  }

  /**
   * The program's own switch, read by the store and not only by the routes.
   *
   * A route can be forgotten; a store method is what a test and a future caller reach. Off is the
   * shipped state, and off has to be today's behaviour - no mint, no move, no badge - so the refusal
   * lives here too.
   */
  _requireAgentRewardsSync() {
    if (this._agentRewardsEnabledSync()) return;
    throw new CallEngineError(
      'FEATURE_DISABLED',
      'ميزة الوكلاء متوقفة مؤقتاً (AGENT_REWARDS_ENABLED) حتى يشغّلها المالك.',
      503,
      { feature: 'AGENT_REWARDS_ENABLED' }
    );
  }

  /**
   * The account must be an agent. This is the whole of "a normal user cannot": a user's coins stay
   * inside their own account, and the refusal is a code of its own so the client can say why.
   */
  _assertAgentAccountSync(user) {
    if (!user || user.deletedAt) {
      throw new CallEngineError('USER_NOT_FOUND', 'لا يوجد حساب بهذا المعرّف.', 404);
    }
    if (user.isAgent !== true) {
      throw new CallEngineError(
        'AGENT_ONLY',
        'هذه الميزة للحسابات الوكيلة فقط: عملات المستخدم تبقى داخل حسابه.',
        403,
        { badge: null }
      );
    }
  }

  /**
   * The target of a reward must be an agent. A different code from the caller check above: here the
   * account being paid is the wrong kind, and the panel has to be able to say that rather than
   * telling the operator they are not an agent.
   */
  _assertRewardTargetSync(user) {
    if (!user || user.deletedAt) {
      throw new CallEngineError('USER_NOT_FOUND', 'لا يوجد حساب بهذا المعرّف.', 404);
    }
    if (user.isAgent !== true) {
      throw new CallEngineError('REWARD_TARGET_NOT_AGENT', 'المكافأة تُصرف لحساب وكيل فقط', 409);
    }
  }

  /**
   * The platform paying an agent for work. A mint, with the reason on the row.
   *
   * `PLATFORM_REWARD` is in reconcileLedger's MINT_ENTRY_TYPES, so the supply check expects exactly
   * this many new coins and nothing else. The issuance row it points at is the provenance: who paid,
   * why, and on whose authority.
   */
  async issueAgentReward({ actorUid = '', uid, coins = 0, giftId = null, giftQuantity = 0, reasonCode, note = '', idempotencyKey }) {
    return this._withLock(() => {
      this._requireAgentRewardsSync();
      const targetUid = String(uid || '').trim();
      if (!targetUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
      const { user, wallet } = this._ensureUserSync({ uid: targetUid });
      this._assertRewardTargetSync(user);

      const reason = normalizeRewardReason(reasonCode);
      if (!reason) {
        throw new CallEngineError('INVALID_REWARD_REASON', 'سبب المكافأة غير معروف', 400, { allowed: AGENT_REWARD_REASONS });
      }
      const amount = Number(coins || 0);
      if (!Number.isInteger(amount) || amount < 0) {
        throw new CallEngineError('INVALID_REWARD_COINS', 'عدد العملات يجب أن يكون عدداً صحيحاً غير سالب', 400);
      }
      if (amount > MAX_REWARD_COINS) {
        throw new CallEngineError('REWARD_TOO_LARGE', `أقصى مكافأة واحدة ${MAX_REWARD_COINS} عملة`, 400, { maxCoins: MAX_REWARD_COINS });
      }
      const quantity = Number(giftQuantity || 0);
      if (!Number.isInteger(quantity) || quantity < 0) {
        throw new CallEngineError('INVALID_REWARD_GIFT_QUANTITY', 'عدد الهدايا يجب أن يكون عدداً صحيحاً غير سالب', 400);
      }
      if (quantity > MAX_REWARD_GIFTS) {
        throw new CallEngineError('REWARD_GIFT_QUANTITY_TOO_LARGE', `أقصى عدد هدايا في مكافأة واحدة ${MAX_REWARD_GIFTS}`, 400, { maxGifts: MAX_REWARD_GIFTS });
      }
      const wantedGiftId = String(giftId || '').trim();
      if ((quantity > 0) !== Boolean(wantedGiftId)) {
        throw new CallEngineError('INVALID_REWARD_GIFT', 'الهدية ومعرّفها يُذكران معاً أو لا يُذكران', 400);
      }
      if (amount === 0 && quantity === 0) {
        throw new CallEngineError('EMPTY_REWARD', 'المكافأة تحتاج عملات أو هدايا', 400);
      }
      // The catalog is the price authority: a gift id the platform does not sell is refused here,
      // exactly as it would be at a send.
      const gift = wantedGiftId ? this._resolveGiftForPrice({ giftId: wantedGiftId, coinsCost: null }) : null;

      const key = String(idempotencyKey || '').trim();
      if (!key) throw new CallEngineError('IDEMPOTENCY_KEY_REQUIRED', 'طلب المكافأة يحتاج مفتاح إعادة محاولة', 400);
      const seen = this.agentRewardIssuances.get(`${targetUid}|${key}`);
      if (seen) {
        // A different reward under the same key is a client bug, not a retry, and answering with the
        // first one would hide it.
        if (Number(seen.coins) !== amount
          || Number(seen.giftQuantity) !== quantity
          || String(seen.giftId || '') !== String(gift ? gift.giftId : '')) {
          throw new CallEngineError('IDEMPOTENCY_KEY_REUSED', 'مفتاح إعادة المحاولة استُخدم بمكافأة مختلفة', 409, { issuanceId: seen.id });
        }
        return { issuance: publicRewardIssuance(seen), grants: [], wallet: { ...wallet }, duplicate: true };
      }

      const nowMs = this.now();
      const trimmedNote = normalizeRewardNote(note);
      const issuanceId = `rew_${crypto.randomUUID()}`;

      if (amount > 0) {
        wallet.pointsBalance += amount;
        wallet.totalAccumulatedPoints += amount;
        wallet.updatedAtMs = nowMs;
        this._appendLedgerSync({
          uid: targetUid,
          entryType: AGENT_REWARD_ENTRY_TYPE,
          bucket: 'POINTS',
          delta: amount,
          balanceAfter: wallet.pointsBalance,
          idempotencyKey: `agent_reward:${targetUid}:${key}`,
          referenceId: issuanceId,
          description: `مكافأة من المنصة (${reason}) +${amount} نقطة`,
          // freeCoins is 0 on purpose: a reward for work is not a free daily coin, and the free-pool
          // replay reads this field. Nothing here is withdrawable either - the reward lands in the
          // spendable balance, not in an earnings bucket.
          metadata: { issuanceId, reasonCode: reason, issuedBy: String(actorUid || ''), note: trimmedNote, freeCoins: 0 }
        });
      }

      const grants = [];
      for (let i = 0; i < quantity; i += 1) {
        const grant = {
          id: `agg_${crypto.randomUUID()}`,
          agentUid: targetUid,
          giftId: gift.giftId,
          giftName: gift.name || '',
          coinsValue: Number(gift.coinsCost) || 0,
          issuanceId,
          status: 'HELD',
          transferredToUid: null,
          transferredAtMs: null,
          transferKey: null,
          createdAtMs: nowMs
        };
        this.agentGiftGrants.set(grant.id, grant);
        grants.push(grant);
      }

      const issuance = {
        id: issuanceId,
        uid: targetUid,
        coins: amount,
        giftId: gift ? gift.giftId : null,
        giftName: gift ? (gift.name || '') : '',
        giftQuantity: quantity,
        reasonCode: reason,
        note: trimmedNote,
        actorUid: String(actorUid || ''),
        clientKey: key,
        createdAtMs: nowMs
      };
      this.agentRewardIssuances.set(`${targetUid}|${key}`, issuance);
      this._auditSync({
        actorUid: String(actorUid || ''),
        action: 'AGENT_REWARD_ISSUED',
        targetId: targetUid,
        details: { issuanceId, coins: amount, giftId: gift ? gift.giftId : null, giftQuantity: quantity, reasonCode: reason, note: trimmedNote }
      });
      return { issuance: publicRewardIssuance(issuance), grants: grants.map(publicGiftGrant), wallet: { ...wallet }, duplicate: false };
    });
  }

  /**
   * An agent passing coins to another account.
   *
   * Not a sale: there is no price and no seller on the row, and the app never describes one. Supply
   * does not change - both halves are POINTS rows - so this cannot mint, and the coins land in the
   * recipient's spendable balance, never in an earnings bucket, so nothing here becomes cash.
   *
   * The free part travels as free. Without that, an agent could move daily-bonus coins into an
   * account where they read as paid, and a gift from that account would pay its host a withdrawable
   * share funded by coins the platform gave away - the one conversion the free-first rule exists to
   * stop.
   */
  async transferAgentCoins({ uid, recipientUid, coins, note = '', idempotencyKey }) {
    return this._withLock(() => {
      this._requireAgentRewardsSync();
      const fromUid = String(uid || '').trim();
      const toUid = String(recipientUid || '').trim();
      const sender = this._ensureUserSync({ uid: fromUid });
      this._assertAgentAccountSync(sender.user);
      if (!toUid) throw new CallEngineError('INVALID_RECIPIENT', 'مستلم التحويل مطلوب', 400);
      if (toUid === fromUid) throw new CallEngineError('INVALID_RECIPIENT', 'لا يمكن تحويل العملات إلى الحساب نفسه', 400);
      if (toUid === PLATFORM_TREASURY_UID) {
        // Sending to the platform is the send-coins route, which prices the move and closes the
        // payout route behind it. This one is between accounts.
        throw new CallEngineError('INVALID_RECIPIENT', 'استخدم خيار إرسال الكوينز للتحويل إلى المنصة', 400);
      }
      const recipient = this.users.get(toUid);
      if (!recipient || recipient.deletedAt) {
        throw new CallEngineError('RECIPIENT_NOT_FOUND', 'المستلم غير موجود', 404);
      }
      const amount = Number(coins);
      if (!Number.isInteger(amount) || amount <= 0) {
        throw new CallEngineError('INVALID_COIN_TRANSFER_AMOUNT', 'مبلغ التحويل يجب أن يكون عدداً صحيحاً أكبر من صفر', 400);
      }
      if (amount > MAX_TRANSFER_COINS) {
        throw new CallEngineError('TRANSFER_TOO_LARGE', `أقصى تحويل واحد ${MAX_TRANSFER_COINS} عملة`, 400, { maxCoins: MAX_TRANSFER_COINS });
      }
      const key = String(idempotencyKey || '').trim();
      if (!key) throw new CallEngineError('IDEMPOTENCY_KEY_REQUIRED', 'طلب التحويل يحتاج مفتاح إعادة محاولة', 400);
      const seen = this.agentCoinTransfers.get(`${fromUid}|${key}`);
      if (seen) {
        if (Number(seen.coins) !== amount || seen.toUid !== toUid) {
          throw new CallEngineError('IDEMPOTENCY_KEY_REUSED', 'مفتاح إعادة المحاولة استُخدم بتحويل مختلف', 409, { transferId: seen.id });
        }
        return { transfer: publicAgentTransfer(seen), duplicate: true, senderWallet: { ...sender.wallet } };
      }
      if (sender.wallet.pointsBalance < amount) {
        throw new CallEngineError('INSUFFICIENT_COINS', 'رصيد النقاط غير كافٍ للتحويل', 402, {
          balance: sender.wallet.pointsBalance,
          requested: amount
        });
      }

      const nowMs = this.now();
      const fundedFree = Math.min(sender.wallet.freeCoinsRemaining || 0, amount);
      sender.wallet.pointsBalance -= amount;
      sender.wallet.freeCoinsRemaining -= fundedFree;
      sender.wallet.updatedAtMs = nowMs;
      const recipientWallet = this._ensureUserSync({ uid: toUid }).wallet;
      recipientWallet.pointsBalance += amount;
      recipientWallet.freeCoinsRemaining += fundedFree;
      recipientWallet.updatedAtMs = nowMs;

      const transferId = `agtx_${crypto.randomUUID()}`;
      const trimmedNote = normalizeRewardNote(note);
      this._appendLedgerSync({
        uid: fromUid,
        entryType: AGENT_TRANSFER_OUT_ENTRY_TYPE,
        bucket: 'POINTS',
        delta: -amount,
        balanceAfter: sender.wallet.pointsBalance,
        idempotencyKey: `agent_transfer_out:${fromUid}:${key}`,
        referenceId: transferId,
        description: `تحويل عملات إلى حساب (+${amount} للمستلم)`,
        metadata: { transferId, toUid, freeCoins: fundedFree, note: trimmedNote }
      });
      this._appendLedgerSync({
        uid: toUid,
        entryType: AGENT_TRANSFER_IN_ENTRY_TYPE,
        bucket: 'POINTS',
        delta: amount,
        balanceAfter: recipientWallet.pointsBalance,
        idempotencyKey: `agent_transfer_in:${fromUid}:${key}`,
        referenceId: transferId,
        description: `عملات محوّلة من وكيل (+${amount} نقطة)`,
        metadata: { transferId, fromUid, freeCoins: fundedFree, note: trimmedNote }
      });

      const transfer = { id: transferId, fromUid, toUid, coins: amount, note: trimmedNote, clientKey: key, createdAtMs: nowMs };
      this.agentCoinTransfers.set(`${fromUid}|${key}`, transfer);
      this._auditSync({
        actorUid: fromUid,
        action: 'AGENT_COINS_TRANSFERRED',
        targetId: toUid,
        details: { transferId, coins: amount, freeCoins: fundedFree }
      });
      return { transfer: publicAgentTransfer(transfer), duplicate: false, senderWallet: { ...sender.wallet } };
    });
  }

  /** An agent passing on a gift the platform gave it. The gift moves; no coin moves. */
  async transferAgentGift({ uid, grantId, recipientUid, idempotencyKey }) {
    return this._withLock(() => {
      this._requireAgentRewardsSync();
      const fromUid = String(uid || '').trim();
      const toUid = String(recipientUid || '').trim();
      const sender = this._ensureUserSync({ uid: fromUid });
      this._assertAgentAccountSync(sender.user);
      const key = String(idempotencyKey || '').trim();
      if (!key) throw new CallEngineError('IDEMPOTENCY_KEY_REQUIRED', 'طلب التحويل يحتاج مفتاح إعادة محاولة', 400);
      const alreadyGrantId = this.agentGiftTransferKeys.get(`${fromUid}|${key}`);
      if (alreadyGrantId) {
        const prior = this.agentGiftGrants.get(alreadyGrantId);
        if (!prior || prior.transferredToUid !== toUid) {
          throw new CallEngineError('IDEMPOTENCY_KEY_REUSED', 'مفتاح إعادة المحاولة استُخدم بتحويل مختلف', 409, { grantId: alreadyGrantId });
        }
        return { grant: publicGiftGrant(prior), duplicate: true };
      }
      if (!toUid) throw new CallEngineError('INVALID_RECIPIENT', 'مستلم الهدية مطلوب', 400);
      if (toUid === fromUid) throw new CallEngineError('INVALID_RECIPIENT', 'لا يمكن إرسال الهدية إلى الحساب نفسه', 400);
      const recipient = this.users.get(toUid);
      if (!recipient || recipient.deletedAt) {
        throw new CallEngineError('RECIPIENT_NOT_FOUND', 'المستلم غير موجود', 404);
      }
      const grant = this.agentGiftGrants.get(String(grantId || '').trim());
      if (!grant || grant.agentUid !== fromUid) {
        throw new CallEngineError('GIFT_GRANT_NOT_FOUND', 'لا توجد هدية بهذا المعرّف في حسابك', 404);
      }
      if (grant.status !== 'HELD') {
        throw new CallEngineError('GIFT_GRANT_ALREADY_TRANSFERRED', 'هذه الهدية أُرسلت بالفعل', 409, { transferredToUid: grant.transferredToUid });
      }
      grant.status = 'TRANSFERRED';
      grant.transferredToUid = toUid;
      grant.transferredAtMs = this.now();
      grant.transferKey = key;
      this.agentGiftTransferKeys.set(`${fromUid}|${key}`, grant.id);
      this._auditSync({
        actorUid: fromUid,
        action: 'AGENT_GIFT_TRANSFERRED',
        targetId: toUid,
        details: { grantId: grant.id, giftId: grant.giftId, issuanceId: grant.issuanceId }
      });
      return { grant: publicGiftGrant(grant), duplicate: false };
    });
  }

  /** What an account's wallet says about the program. Absent while the flag is off. */
  _agentRewardsViewSync(uid, user) {
    if (!this._agentRewardsEnabledSync()) return null;
    const held = [];
    const received = [];
    for (const grant of this.agentGiftGrants.values()) {
      if (grant.agentUid === uid && grant.status === 'HELD') held.push(publicGiftGrant(grant));
      if (grant.status === 'TRANSFERRED' && grant.transferredToUid === uid) received.push(publicGiftGrant(grant));
    }
    const byNewest = (a, b) => (b.transferredAtMs || b.createdAtMs || 0) - (a.transferredAtMs || a.createdAtMs || 0);
    return {
      // Whether this account may pass coins and gifts on. The server refuses either way; this is
      // what the client renders, and it is the account's own state, never the request's.
      canTransfer: user.isAgent === true,
      heldGiftCount: held.length,
      heldGifts: held.sort(byNewest).slice(0, 20),
      receivedGiftCount: received.length,
      receivedGifts: received.sort(byNewest).slice(0, 20)
    };
  }

  async getWalletSummary(uid, limit = 50) {
    return this._withLock(() => {
      const { user, wallet } = this._ensureUserSync({ uid });
      const entries = this.ledger
        .filter((e) => e.uid === uid)
        .slice(0, Math.max(1, Math.min(200, Number(limit) || 50)))
        .map((e) => ({
          ...e,
          type: e.entryType,
          amount: e.delta,
          timestamp: e.createdAtMs
        }));
      const coinTransfer = this._coinTransferOptionSync(uid, user, wallet);
      const badge = resolveAccountBadge(user, { enabled: this._agentRewardsEnabledSync() });
      const agentRewards = this._agentRewardsViewSync(uid, user);
      return {
        user: this._publicUser(user),
        wallet: { ...wallet },
        // Absent, not false: an account without the switch gets no key at all.
        ...(coinTransfer ? { coinTransfer } : {}),
        ...(badge ? { badge } : {}),
        // Absent while the program is off, so an old client sees exactly today's payload.
        ...(agentRewards ? { agentRewards } : {}),
        // The same number createPayoutRequest checks before it accepts a request: earnings that
        // have finished the settlement hold. The buckets alone include earnings that are still
        // settling, which is why the client must not derive "withdrawable" from them alone.
        earningsAvailability: this._earningsAvailabilitySync(uid, wallet),
        transactions: entries,
        subscription: this._subscriptionViewSync(uid)
      };
    });
  }

  async creditPlayPurchase({
    uid,
    displayName = '',
    email = '',
    packageId,
    productId,
    coinsCredited,
    priceUsd = 0,
    purchaseToken,
    orderId = null,
    purchaseState = 0,
    acknowledged = true,
    obfuscatedExternalAccountId = null,
    verificationSource = 'google_play_androidpublisher_v3',
    amountMicros = null,
    currencyCode = null
  }) {
    return this._withLock(() => {
      if (!purchaseToken) {
        throw new CallEngineError('MISSING_PURCHASE_TOKEN', 'رمز شراء Google Play مطلوب', 400);
      }
      if (this.iapTokens.has(purchaseToken)) {
        const existing = this.iapTokens.get(purchaseToken);
        if (existing.uid === uid) {
          const { wallet } = this._ensureUserSync({ uid });
          return {
            wallet: { ...wallet },
            creditedCoins: existing.coinsCredited,
            duplicate: true,
            alreadyCredited: true
          };
        } else {
          throw new CallEngineError('DUPLICATE_PURCHASE_TOKEN_OTHER_USER', 'رمز الشراء مسجل لحساب مستخدم آخر', 409);
        }
      }
      const coins = Number(coinsCredited);
      if (!Number.isInteger(coins) || coins <= 0) {
        throw new CallEngineError('INVALID_COINS_AMOUNT', 'قيمة النقاط غير صالحة', 400);
      }

      const { user, wallet } = this._ensureUserSync({ uid, displayName, email });
      assertAccountActive(user);

      const nowMs = this.now();
      const charge = resolveIapAmount({ priceUsd, amountMicros, currencyCode });
      this.iapTokens.set(purchaseToken, {
        purchaseToken,
        orderId,
        uid,
        packageId,
        productId,
        coinsCredited: coins,
        amountMicros: charge.amountMicros,
        currencyCode: charge.currencyCode,
        amountSource: charge.amountSource,
        purchaseState,
        acknowledged,
        obfuscatedExternalAccountId,
        isVoided: false,
        voidedAtMs: null,
        voidedReason: null,
        verificationSource,
        verifiedAtMs: nowMs
      });

      const currentDebt = wallet.debtCoins || 0;
      const debtSettled = Math.min(currentDebt, coins);
      const coinsToCredit = coins - debtSettled;

      // This token is already in iapTokens, so "first" means no other token for this account.
      const isFirstPurchase = this.firstPurchaseBonusPercent > 0
        && !Array.from(this.iapTokens.values())
          .some((t) => t.uid === uid && t.purchaseToken !== purchaseToken);
      const firstPurchaseBonusCoins = isFirstPurchase
        ? Math.min(
            FIRST_PURCHASE_BONUS_MAX_COINS,
            Math.floor((coins * this.firstPurchaseBonusPercent) / 100)
          )
        : 0;

      wallet.debtCoins = currentDebt - debtSettled;
      wallet.pointsBalance += coinsToCredit;
      wallet.totalAccumulatedPoints += coins;
      wallet.updatedAtMs = nowMs;

      if (debtSettled > 0) {
        this._appendLedgerSync({
          uid,
          entryType: 'PURCHASE_DEBT_SETTLEMENT',
          bucket: 'DEBT',
          delta: -debtSettled,
          balanceAfter: wallet.debtCoins,
          idempotencyKey: `debt_settle_${purchaseToken}`,
          referenceId: orderId || purchaseToken,
          description: `سداد مديونية سابقة من شحن Google Play (-${debtSettled} نقطة دين)`,
          metadata: { purchaseToken, orderId, debtSettled, remainingDebt: wallet.debtCoins }
        });
      }

      const entry = this._appendLedgerSync({
        uid,
        entryType: 'PURCHASE',
        bucket: 'POINTS',
        delta: coinsToCredit,
        balanceAfter: wallet.pointsBalance,
        idempotencyKey: `iap_${purchaseToken}`,
        referenceId: orderId || purchaseToken,
        description: debtSettled > 0
          ? `شحن Google Play (+${coins} نقطة، سُدد منها ${debtSettled} دين، والمضاف ${coinsToCredit})`
          : `شحن Google Play (+${coins} نقطة)`,
        metadata: { packageId, productId, verificationSource, debtSettled, paidCoins: coinsToCredit }
      });

      if (firstPurchaseBonusCoins > 0) {
        // The first-purchase bonus is a reward, not coins the user paid for, so it is free: only paid
        // coins may turn into cash, and leaving it unmarked made it a third category nobody owned.
        wallet.pointsBalance += firstPurchaseBonusCoins;
        wallet.freeCoinsRemaining += firstPurchaseBonusCoins;
        wallet.totalAccumulatedPoints += firstPurchaseBonusCoins;
        this._appendLedgerSync({
          uid,
          entryType: 'FIRST_PURCHASE_BONUS',
          bucket: 'POINTS',
          delta: firstPurchaseBonusCoins,
          balanceAfter: wallet.pointsBalance,
          idempotencyKey: `iap_bonus_${purchaseToken}`,
          referenceId: orderId || purchaseToken,
          description: `مكافأة أول شحنة (+${firstPurchaseBonusCoins} نقطة، ${this.firstPurchaseBonusPercent}%)`,
          metadata: { purchaseToken, orderId, packageId, percent: this.firstPurchaseBonusPercent, freeCoins: firstPurchaseBonusCoins }
        });
      }

      this._auditSync({
        actorUid: uid,
        action: 'IAP_PURCHASE_CREDITED',
        targetId: packageId,
        details: { coinsCredited: coins, debtSettled, orderId, firstPurchaseBonusCoins }
      });

      return {
        wallet: { ...wallet },
        entry,
        creditedCoins: coins,
        debtSettled,
        firstPurchaseBonusCoins,
        duplicate: false,
        alreadyCredited: false
      };
    });
  }

  async holdCoins({ uid, amount, purpose = 'MATCH_HOLD', referenceId = null, idempotencyKey }) {
    return this._withLock(() => {
      const holdAmount = Number(amount);
      if (!Number.isInteger(holdAmount) || holdAmount <= 0) {
        throw new CallEngineError('INVALID_AMOUNT', 'قيمة الحجز يجب أن تكون عدداً صحيحاً موجباً', 400);
      }
      const key = String(idempotencyKey || `hold_${uid}_${crypto.randomUUID()}`);
      const existingHoldId = this.holdIdempotency.get(key);
      if (existingHoldId && this.holds.has(existingHoldId)) {
        const existingHold = this.holds.get(existingHoldId);
        const { wallet } = this._ensureUserSync({ uid: existingHold.uid });
        return { hold: { ...existingHold }, wallet: { ...wallet }, duplicate: true };
      }

      const { user, wallet } = this._ensureUserSync({ uid });
      assertAdultVerified(user);
      if ((wallet.debtCoins || 0) > 0) {
        throw new CallEngineError('ACCOUNT_HAS_DEBT', 'لا يمكن حجز النقاط لوجود مديونية مستردات على الحساب.', 403, {
          debtCoins: wallet.debtCoins
        });
      }
      if (wallet.pointsBalance < holdAmount) {
        throw new CallEngineError('INSUFFICIENT_COINS', 'رصيد النقاط غير كافٍ لحجز العملية', 402, {
          balance: wallet.pointsBalance,
          required: holdAmount
        });
      }

      const nowMs = this.now();
      // Free coins are spent first, and the hold remembers how much of it came from free coins so a
      // release can put it back on the free side even if a purchase happened in between.
      const freeHeld = Math.min(wallet.freeCoinsRemaining || 0, holdAmount);
      wallet.pointsBalance -= holdAmount;
      wallet.freeCoinsRemaining -= freeHeld;
      wallet.heldCoins += holdAmount;
      wallet.updatedAtMs = nowMs;

      const holdId = `hold_${crypto.randomUUID()}`;
      const hold = {
        holdId,
        uid,
        purpose: String(purpose || 'MATCH_HOLD'),
        referenceId,
        amountCoins: holdAmount,
        capturedCoins: 0,
        releasedCoins: 0,
        freeCoinsHeld: freeHeld,
        status: 'ACTIVE',
        idempotencyKey: key,
        createdAtMs: nowMs,
        settledAtMs: null
      };
      this.holds.set(holdId, hold);
      this.holdIdempotency.set(key, holdId);

      this._appendLedgerSync({
        uid,
        entryType: 'HOLD_RESERVE',
        bucket: 'POINTS',
        delta: -holdAmount,
        balanceAfter: wallet.pointsBalance,
        idempotencyKey: `hold_res_${key}`,
        referenceId: holdId,
        description: `حجز مؤقت (${purpose}) (-${holdAmount} نقطة)`,
        // freeCoins is what the hold took out of the free pool, so the reconcile replay can put it
        // back on the right side without trusting the hold's current state.
        metadata: { holdId, purpose, referenceId, freeCoins: freeHeld }
      });

      return { hold: { ...hold }, wallet: { ...wallet }, duplicate: false };
    });
  }

  async captureHold(args) {
    return this._withLock(() => this._captureHoldSync(args));
  }

  _captureHoldSync({
    holdId,
    captureAmount = null,
    entryType = 'MATCH_SPEND',
    description = null,
    creditPlatformRevenue = true,
    idempotencyKey = null
  }) {
    const hold = this.holds.get(holdId);
    if (!hold) {
      throw new CallEngineError('HOLD_NOT_FOUND', 'سجل الحجز غير موجود', 404);
    }
    const capKey = String(idempotencyKey || `capture_${holdId}`);
    if (hold.status !== 'ACTIVE') {
      if (hold.status === 'CAPTURED' && this.idempotencyKeys.has(`cap_mark_${capKey}`)) {
        const { wallet } = this._ensureUserSync({ uid: hold.uid });
        return { hold: { ...hold }, wallet: { ...wallet }, duplicate: true };
      }
      throw new CallEngineError('HOLD_ALREADY_SETTLED', 'تمت تسوية هذا الحجز مسبقاً', 409);
    }

    const remaining = hold.amountCoins - hold.capturedCoins - hold.releasedCoins;
    const toCapture = captureAmount === null || captureAmount === undefined ? remaining : Number(captureAmount);
    if (!Number.isInteger(toCapture) || toCapture < 0 || toCapture > remaining) {
      throw new CallEngineError('INVALID_CAPTURE_AMOUNT', 'مبلغ الالتقاط يتجاوز الرصيد المحجوز', 400);
    }
    const toRelease = remaining - toCapture;

    const { wallet } = this._ensureUserSync({ uid: hold.uid });
    if (wallet.heldCoins < remaining) {
      throw new CallEngineError('HELD_BALANCE_CORRUPT', 'رصيد الحجز غير متطابق', 409);
    }

    const nowMs = this.now();
    // The captured coins are spent, so their free part leaves the hold without coming back; the
    // released part returns to the wallet on the side it was taken from.
    const freeOfCaptured = Math.min(hold.freeCoinsHeld || 0, toCapture);
    const freeOfReleased = Math.min((hold.freeCoinsHeld || 0) - freeOfCaptured, toRelease);
    hold.freeCoinsHeld = (hold.freeCoinsHeld || 0) - freeOfCaptured - freeOfReleased;
    wallet.heldCoins -= remaining;
    wallet.pointsBalance += toRelease;
    wallet.freeCoinsRemaining += freeOfReleased;
    wallet.totalPointsSpent += toCapture;
    wallet.updatedAtMs = nowMs;

    hold.capturedCoins += toCapture;
    hold.releasedCoins += toRelease;
    hold.status = 'CAPTURED';
    hold.settledAtMs = nowMs;
    this.idempotencyKeys.add(`cap_mark_${capKey}`);

    if (toRelease > 0) {
      this._appendLedgerSync({
        uid: hold.uid,
        entryType: 'HOLD_RELEASE',
        bucket: 'POINTS',
        delta: toRelease,
        balanceAfter: wallet.pointsBalance,
        idempotencyKey: `${capKey}_rel`,
        referenceId: holdId,
        description: `فك جزء غير مستخدم من الحجز (+${toRelease} نقطة)`,
        metadata: { holdId, freeCoins: freeOfReleased }
      });
    }

    if (toCapture > 0) {
      this._appendLedgerSync({
        uid: hold.uid,
        entryType,
        bucket: 'HELD_POINTS',
        delta: -toCapture,
        balanceAfter: wallet.heldCoins,
        idempotencyKey: `${capKey}_cap`,
        referenceId: hold.referenceId || holdId,
        description: description || `تأكيد خصم محجوز (${toCapture} نقطة)`,
        metadata: { holdId, purpose: hold.purpose, freeCoins: freeOfCaptured }
      });

      if (creditPlatformRevenue) {
        this._creditPlatformRevenueSync({
          amount: toCapture,
          idempotencyKey: `${capKey}_plat`,
          referenceId: hold.referenceId || holdId,
          description: `إيراد منصة من التزام محجوز (${entryType}) (+${toCapture} نقطة)`,
          metadata: { uid: hold.uid, holdId, entryType }
        });
      }
    }

    return { hold: { ...hold }, wallet: { ...wallet }, duplicate: false };
  }

  /**
   * Give back coins that were already captured for a match that never started.
   * Used when the second capture of a pair fails after the first one took money.
   */
  async refundMatchCapture(args) {
    return this._withLock(() => this._refundMatchCaptureSync(args));
  }

  _refundMatchCaptureSync({ uid, amount, matchId, reason = 'MATCH_FAILED', description = null }) {
    const safeAmount = Number(amount);
    if (!Number.isInteger(safeAmount) || safeAmount <= 0) {
      throw new CallEngineError('INVALID_REFUND_AMOUNT', 'مبلغ الاسترداد غير صالح', 400);
    }
    const key = `match_refund_${matchId}_${uid}`;
    if (this.idempotencyKeys.has(key)) {
      const { wallet } = this._ensureUserSync({ uid });
      return { wallet: { ...wallet }, duplicate: true };
    }
    const { wallet } = this._ensureUserSync({ uid });
    wallet.pointsBalance += safeAmount;
    // A match capture is debited free-first, so its refund comes back on the free side.
    wallet.freeCoinsRemaining += safeAmount;
    wallet.totalPointsSpent = Math.max(0, wallet.totalPointsSpent - safeAmount);
    wallet.updatedAtMs = this.now();
    // _appendLedgerSync registers the key itself; registering it here would make
    // the append a no-op and move the money without a ledger row.
    this._appendLedgerSync({
      uid,
      entryType: 'MATCH_REFUND',
      bucket: 'POINTS',
      delta: safeAmount,
      balanceAfter: wallet.pointsBalance,
      idempotencyKey: key,
      referenceId: matchId,
      description: description || `استرداد نقاط مطابقة لم تبدأ (+${safeAmount} نقطة)`,
      metadata: { matchId, reason, freeCoins: safeAmount }
    });
    // platform_revenue_coins cannot go below zero, so the reversal is clamped to what the treasury
    // holds and the rest is minted as absorbed - the shape a paid-media refund already uses. The
    // old code reversed the full amount with allowNegative and relied on a floor it did not have:
    // on Postgres the CHECK rejected the UPDATE and the whole refund rolled back, leaving a user
    // charged for a match that never started.
    const { wallet: platWallet } = this._ensureUserSync({ uid: PLATFORM_TREASURY_UID });
    const reversable = Math.min(safeAmount, Math.max(0, platWallet.platformRevenueCoins));
    const absorbed = safeAmount - reversable;
    if (reversable > 0) {
      this._creditPlatformRevenueSync({
        amount: -reversable,
        idempotencyKey: `${key}_plat`,
        referenceId: matchId,
        description: `تسوية إيراد منصة بعد استرداد مطابقة (-${reversable} نقطة)`,
        metadata: { uid, matchId, reason, absorbedByPlatform: absorbed },
        allowNegative: true
      });
    }
    if (absorbed > 0) {
      const total = this.ledger
        .filter((e) => e.uid === PLATFORM_TREASURY_UID && e.bucket === 'PLATFORM_ABSORBED_REFUNDS')
        .reduce((a, e) => a + e.delta, 0) + absorbed;
      this._appendLedgerSync({
        uid: PLATFORM_TREASURY_UID,
        entryType: 'PLATFORM_ABSORBED_REFUND',
        bucket: 'PLATFORM_ABSORBED_REFUNDS',
        delta: absorbed,
        balanceAfter: total,
        idempotencyKey: `${key}_absorbed`,
        referenceId: matchId,
        description: `المنصة تحملت فرق استرداد مطابقة (${absorbed} نقطة)`,
        metadata: { uid, matchId, reason, absorbedByPlatform: absorbed }
      });
    }
    return { wallet: { ...wallet }, duplicate: false, absorbedByPlatform: absorbed };
  }

  async settleMatchHolds({ captures, refunds }) {
    return this._withLock(() => {
      // The memory store has no transaction engine. Journal only the objects these operations can
      // change and restore them inside the same lock if either capture or any refund fails.
      const holds = captures.map(({ holdId }) => [holdId, this.holds.get(holdId)]).filter(([, hold]) => hold);
      const holdBefore = holds.map(([holdId, hold]) => [holdId, { ...hold }]);
      const uids = new Set([PLATFORM_TREASURY_UID, ...holds.map(([, hold]) => hold.uid), ...refunds.map(({ uid }) => uid)]);
      const walletBefore = [...uids].map((uid) => {
        const wallet = this.wallets.get(uid);
        return [uid, wallet ? { ...wallet } : null, this.users.has(uid)];
      });
      const oldLength = this.ledger.length;
      const capMarks = captures.map(({ holdId, idempotencyKey }) => `cap_mark_${idempotencyKey || `capture_${holdId}`}`)
        .filter((key) => !this.idempotencyKeys.has(key));
      try {
        let callerCapture;
        for (const capture of captures) callerCapture = this._captureHoldSync(capture);
        const filterRefunds = refunds.map((refund) => this._refundMatchCaptureSync(refund));
        return { callerCapture, filterRefunds };
      } catch (err) {
        for (const [holdId, hold] of holdBefore) this.holds.set(holdId, hold);
        for (const [uid, wallet, hadUser] of walletBefore) {
          if (wallet) this.wallets.set(uid, wallet);
          else this.wallets.delete(uid);
          if (!hadUser) this.users.delete(uid);
        }
        for (const row of this.ledger.splice(0, this.ledger.length - oldLength)) this.idempotencyKeys.delete(row.idempotencyKey);
        for (const mark of capMarks) this.idempotencyKeys.delete(mark);
        throw err;
      }
    });
  }

  async releaseHold({ holdId, reason = 'HOLD_RELEASED', idempotencyKey = null }) {
    return this._withLock(() => {
      const hold = this.holds.get(holdId);
      if (!hold) {
        throw new CallEngineError('HOLD_NOT_FOUND', 'سجل الحجز غير موجود', 404);
      }
      if (hold.status === 'RELEASED') {
        const { wallet } = this._ensureUserSync({ uid: hold.uid });
        return { hold: { ...hold }, wallet: { ...wallet }, duplicate: true };
      }
      if (hold.status !== 'ACTIVE') {
        throw new CallEngineError('HOLD_ALREADY_SETTLED', 'لا يمكن فك حجز تم التقاطه مسبقاً', 409);
      }

      const remaining = hold.amountCoins - hold.capturedCoins - hold.releasedCoins;
      const { wallet } = this._ensureUserSync({ uid: hold.uid });
      const nowMs = this.now();
      const relKey = String(idempotencyKey || `rel_${holdId}`);

      // The ledger row goes in before the wallet moves, and a release key that was already spent
      // leaves the wallet alone. The ledger is append-only: a release that credited the wallet with
      // no row behind it could never be repaired. A hold short of its own release is corruption, not
      // something to forgive with a clamp - captureHold throws for the same state.
      if (wallet.heldCoins < remaining) {
        throw new CallEngineError('HELD_BALANCE_CORRUPT', 'رصيد الحجز غير متطابق', 409);
      }
      // Computed before the row goes in so the row can record which side comes back.
      const freeRestored = Math.min(hold.freeCoinsHeld || 0, remaining);
      const entry = this._appendLedgerSync({
        uid: hold.uid,
        entryType: 'HOLD_RELEASE',
        bucket: 'POINTS',
        delta: remaining,
        balanceAfter: wallet.pointsBalance + remaining,
        idempotencyKey: relKey,
        referenceId: holdId,
        description: `استرجاع حجز غير مستخدم (${reason}) (+${remaining} نقطة)`,
        metadata: { holdId, reason, freeCoins: freeRestored }
      });
      if (!entry) {
        return { hold: { ...hold }, wallet: { ...wallet }, duplicate: true };
      }

      // Restore on the side the hold took from: a hold taken while free coins covered it goes back to
      // free even if a purchase landed while it was held.
      hold.freeCoinsHeld = (hold.freeCoinsHeld || 0) - freeRestored;
      wallet.heldCoins -= remaining;
      wallet.pointsBalance += remaining;
      wallet.freeCoinsRemaining += freeRestored;
      wallet.updatedAtMs = nowMs;

      hold.releasedCoins += remaining;
      hold.status = 'RELEASED';
      hold.settledAtMs = nowMs;

      return { hold: { ...hold }, wallet: { ...wallet }, duplicate: false };
    });
  }

  async spendCoins({ uid, amount, entryType = 'MATCH_SPEND', description, idempotencyKey, referenceId = null, metadata = {}, fromClient = true }) {
    return this._withLock(() => {
      const entryTypeAllowed = fromClient
        ? ALLOWED_CLIENT_SPEND_ENTRY_TYPES.has(entryType)
        : (ALLOWED_CLIENT_SPEND_ENTRY_TYPES.has(entryType) || SERVER_ONLY_SPEND_ENTRY_TYPES.has(entryType));
      if (!entryTypeAllowed) {
        throw new CallEngineError('INVALID_ENTRY_TYPE', 'نوع عملية الخصم غير مسموح به', 400, { entryType });
      }
      const spendAmount = Number(amount);
      if (!Number.isInteger(spendAmount) || spendAmount <= 0) {
        throw new CallEngineError('INVALID_AMOUNT', 'قيمة الخصم يجب أن تكون عدداً صحيحاً موجباً', 400);
      }
      const key = String(idempotencyKey || `spend_${uid}_${crypto.randomUUID()}`);
      if (this.idempotencyKeys.has(key)) {
        const existing = this.ledger.find((e) => e.idempotencyKey === key);
        const { wallet } = this._ensureUserSync({ uid });
        return { wallet: { ...wallet }, entry: existing ? { ...existing } : null, duplicate: true };
      }

      const { user, wallet } = this._ensureUserSync({ uid });
      assertAdultVerified(user);
      if ((wallet.debtCoins || 0) > 0) {
        throw new CallEngineError('ACCOUNT_HAS_DEBT', 'لا يمكن استخدام النقاط لوجود مديونية مستردات على الحساب. يرجى سداد المديونية أولاً.', 403, {
          debtCoins: wallet.debtCoins
        });
      }
      if (wallet.pointsBalance < spendAmount) {
        throw new CallEngineError('INSUFFICIENT_COINS', 'رصيد النقاط غير كافٍ لإتمام العملية', 402, {
          balance: wallet.pointsBalance,
          required: spendAmount
        });
      }

      // Free coins are spent first: the free subset pays as much as it can and the rest is paid coins.
      const freeSpent = Math.min(wallet.freeCoinsRemaining || 0, spendAmount);
      wallet.pointsBalance -= spendAmount;
      wallet.freeCoinsRemaining -= freeSpent;
      wallet.totalPointsSpent += spendAmount;
      wallet.updatedAtMs = this.now();

      const safeDescription = sanitizeSpendDescription(entryType, description);
      const entry = this._appendLedgerSync({
        uid,
        entryType,
        bucket: 'POINTS',
        delta: -spendAmount,
        balanceAfter: wallet.pointsBalance,
        idempotencyKey: key,
        referenceId,
        description: safeDescription,
        metadata: { ...metadata, freeCoins: freeSpent, paidCoins: spendAmount - freeSpent }
      });

      this._creditPlatformRevenueSync({
        amount: spendAmount,
        idempotencyKey: `${key}_plat`,
        referenceId,
        description: `إيراد منصة (${entryType}) (+${spendAmount} نقطة)`,
        metadata: { uid, entryType }
      });

      return { wallet: { ...wallet }, entry, duplicate: false };
    });
  }

  async claimDailyBonus({ uid, deviceId = null }) {
    return this._withLock(() => {
      const { user, wallet } = this._ensureUserSync({ uid });
      assertAccountActive(user);
      const nowMs = this.now();
      if (wallet.lastDailyClaimMs > 0 && nowMs - wallet.lastDailyClaimMs < DAILY_CLAIM_COOLDOWN_MS) {
        throw new CallEngineError('DAILY_BONUS_COOLDOWN', 'تم استلام المكافأة اليومية بالفعل. حاول بعد 24 ساعة.', 429, {
          nextAvailableAtMs: wallet.lastDailyClaimMs + DAILY_CLAIM_COOLDOWN_MS
        });
      }

      const dayKey = new Date(nowMs).toISOString().slice(0, 10);
      const deviceHash = requireDeviceHash(deviceId);
      if (deviceHash) {
        const devRec = this.deviceDailyClaims.get(`${deviceHash}:${dayKey}`) || { lastDailyClaimMs: 0, freeCoinsClaimed: 0 };
        if (devRec.lastDailyClaimMs > 0 && nowMs - devRec.lastDailyClaimMs < DAILY_CLAIM_COOLDOWN_MS) {
          throw new CallEngineError('DAILY_BONUS_DEVICE_COOLDOWN', 'تم استلام المكافأة اليومية على هذا الجهاز بالفعل اليوم.', 429, {
            nextAvailableAtMs: devRec.lastDailyClaimMs + DAILY_CLAIM_COOLDOWN_MS
          });
        }
        if (devRec.freeCoinsClaimed + DAILY_BONUS_COINS > this.economyConfig.dailyFreeRewardCapCoins) {
          throw new CallEngineError('DAILY_REWARD_CAP_REACHED', 'تم بلوغ الحد الأقصى اليومي للنقاط المجانية على هذا الجهاز.', 429);
        }
      }

      const userFreeToday = this.userDailyFreeCoins.get(`${uid}:${dayKey}`) || 0;
      if (userFreeToday + DAILY_BONUS_COINS > this.economyConfig.dailyFreeRewardCapCoins) {
        throw new CallEngineError('DAILY_REWARD_CAP_REACHED', 'تم بلوغ الحد الأقصى اليومي للنقاط المجانية لهذا الحساب.', 429);
      }

      wallet.pointsBalance += DAILY_BONUS_COINS;
      wallet.freeCoinsRemaining += DAILY_BONUS_COINS;
      wallet.totalAccumulatedPoints += DAILY_BONUS_COINS;
      wallet.lastDailyClaimMs = nowMs;
      wallet.updatedAtMs = nowMs;

      this.userDailyFreeCoins.set(`${uid}:${dayKey}`, userFreeToday + DAILY_BONUS_COINS);
      if (deviceHash) {
        const devRec = this.deviceDailyClaims.get(`${deviceHash}:${dayKey}`) || { lastDailyClaimMs: 0, freeCoinsClaimed: 0 };
        this.deviceDailyClaims.set(`${deviceHash}:${dayKey}`, {
          lastDailyClaimMs: nowMs,
          freeCoinsClaimed: devRec.freeCoinsClaimed + DAILY_BONUS_COINS
        });
      }

      const entry = this._appendLedgerSync({
        uid,
        entryType: 'DAILY_FREE',
        bucket: 'POINTS',
        delta: DAILY_BONUS_COINS,
        balanceAfter: wallet.pointsBalance,
        idempotencyKey: `daily_${uid}_${dayKey}_${nowMs}`,
        description: `مكافأة الدخول اليومي (+${DAILY_BONUS_COINS} نقطة)`,
        metadata: { dayKey, freeCoins: DAILY_BONUS_COINS }
      });

      return { wallet: { ...wallet }, entry, creditedCoins: DAILY_BONUS_COINS };
    });
  }

  async claimMissionReward({ uid, missionId, deviceId = null }) {
    return this._withLock(() => {
      const cleanId = String(missionId || '').trim();
      const mission = SERVER_MISSION_CATALOG[cleanId];
      if (!mission) {
        throw new CallEngineError('INVALID_MISSION', 'معرف المهمة غير صالح أو غير موثق من الخادم', 400);
      }
      const { user, wallet } = this._ensureUserSync({ uid });
      assertAccountActive(user);

      const nowMs = this.now();
      const dayKey = new Date(nowMs).toISOString().slice(0, 10);
      const idempotencyKey = `mission_${uid}_${dayKey}_${cleanId}`;
      if (this.idempotencyKeys.has(idempotencyKey)) {
        throw new CallEngineError('MISSION_ALREADY_CLAIMED', 'تم استلام مكافأة هذه المهمة اليوم بالفعل.', 409);
      }

      // A1: Verify authoritative server-side activity occurred today
      const activityCount = this.dailyActivityCounters.get(`${uid}:${dayKey}:${mission.requiredActivity}`) || 0;
      if (activityCount < mission.minCount) {
        throw new CallEngineError(
          'MISSION_NOT_VERIFIED',
          `لم يتم تسجيل نشاط فعلي كافٍ على الخادم لإكمال مهمة (${mission.description}).`,
          403,
          { requiredActivity: mission.requiredActivity, recordedCount: activityCount }
        );
      }

      const rewardCoins = mission.rewardCoins;
      const userFreeToday = this.userDailyFreeCoins.get(`${uid}:${dayKey}`) || 0;
      if (userFreeToday + rewardCoins > this.economyConfig.dailyFreeRewardCapCoins) {
        throw new CallEngineError('DAILY_REWARD_CAP_REACHED', 'تم بلوغ الحد الأقصى اليومي للنقاط المجانية لهذا الحساب.', 429);
      }

      // Required, not optional: the route already refuses a request with no device id, and a store
      // that skipped its own ceiling when the id was missing was the hole the route was covering.
      const deviceHash = requireDeviceHash(deviceId);
      const devRec = this.deviceDailyClaims.get(`${deviceHash}:${dayKey}`) || { lastDailyClaimMs: 0, freeCoinsClaimed: 0 };
      if (devRec.freeCoinsClaimed + rewardCoins > this.economyConfig.dailyFreeRewardCapCoins) {
        throw new CallEngineError('DAILY_REWARD_CAP_REACHED', 'تم بلوغ الحد الأقصى اليومي للنقاط المجانية على هذا الجهاز.', 429);
      }
      this.deviceDailyClaims.set(`${deviceHash}:${dayKey}`, {
        ...devRec,
        freeCoinsClaimed: devRec.freeCoinsClaimed + rewardCoins
      });

      this.userDailyFreeCoins.set(`${uid}:${dayKey}`, userFreeToday + rewardCoins);

      wallet.pointsBalance += rewardCoins;
      wallet.freeCoinsRemaining += rewardCoins;
      wallet.totalAccumulatedPoints += rewardCoins;
      wallet.updatedAtMs = nowMs;

      const entry = this._appendLedgerSync({
        uid,
        entryType: 'MISSION_REWARD',
        bucket: 'POINTS',
        delta: rewardCoins,
        balanceAfter: wallet.pointsBalance,
        idempotencyKey,
        referenceId: cleanId,
        description: `مكافأة مهمة يومية موثقة (${cleanId}) (+${rewardCoins} نقطة)`,
        metadata: { dayKey, missionId: cleanId, freeCoins: rewardCoins }
      });

      return { wallet: { ...wallet }, entry, creditedCoins: rewardCoins };
    });
  }

  /**
   * Move a host onto a sub-agent, or off every sub-agent when `subAgentUid` is null.
   *
   * Only the owner of the agency that sub-agent belongs to, or a platform admin, may do this:
   * reassignment moves commission between two agents, so it is audited with both ends of the move.
   */
  /**
   * The rate that will actually be paid to an agent: the live rate of the primary above it, or its
   * own when it has none. One definition, used by the split and by the three ceiling checks, so the
   * number a check compares and the number the payment uses cannot drift apart.
   */
  _liveAgentRateSync(agentUid) {
    const membership = this.agencyMemberships.get(agentUid);
    const parentUid = membership?.parentAgentUid || '';
    const parentUser = parentUid ? this.users.get(parentUid) : null;
    const holder = parentUser && !parentUser.deletedAt ? parentUser : this.users.get(agentUid);
    return Number(holder?.agentCommissionPercent ?? this.economyConfig.agentCommissionPercent);
  }

  /**
   * Every host rate below an agent, at any depth.
   *
   * A primary's rate applies to the hosts of the agents under it, so the ceiling it has to respect is
   * set by the whole subtree, not by its direct children. A direct-children scan would read no hosts
   * for a primary that works through secondaries and would then let it set any rate it liked.
   */
  _attributedHostRatesSync(agentUid) {
    const children = new Map();
    for (const m of this.agencyMemberships.values()) {
      const parent = m.parentAgentUid || '';
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(m);
    }
    const rates = [];
    const seen = new Set([agentUid]);
    const queue = [agentUid];
    while (queue.length > 0) {
      const uid = queue.shift();
      for (const m of children.get(uid) || []) {
        if (seen.has(m.uid)) continue;
        seen.add(m.uid);
        if (m.role === 'HOST') {
          rates.push(Number(this.users.get(m.uid)?.hostCommissionPercent ?? this.economyConfig.hostCommissionPercent));
        }
        // A HOST is descended into as well as counted. `applyForHost` resolves any user with a
        // membership row whatever its role, so a host who applies with another host's code hangs
        // below a HOST, and its rate clips a gift to it exactly like any other. The Postgres CTE
        // walks every row and filters the role only in the outer WHERE; a walk that stopped at a
        // HOST read fewer rates here than the CTE does, so the same admin call was accepted in this
        // store and refused in that one.
        queue.push(m.uid);
      }
    }
    return rates;
  }

  async assignHostToSubAgent({ actorUid, hostUid, subAgentUid = null, isAdmin = false }) {
    return this._withLock(() => {
      const { user: host } = this._ensureUserSync({ uid: hostUid });
      const membership = subAgentUid ? this.agencyMemberships.get(subAgentUid) : null;
      if (subAgentUid && !membership) {
        throw new CallEngineError('SUB_AGENT_NOT_FOUND', 'الوكيل الفرعي غير موجود', 404);
      }
      // Moving a host onto a sub-agent needs the agency that sub-agent belongs to; moving one off
      // needs the agency they are currently attributed to. Either way it is the owner, or an admin.
      const currentMembership = host.subAgentUid ? this.agencyMemberships.get(host.subAgentUid) : null;
      const ownsAgency = membership
        ? membership.parentAgentUid === actorUid
        : Boolean(currentMembership) && currentMembership.parentAgentUid === actorUid;
      if (!isAdmin && !ownsAgency) {
        throw new CallEngineError('NOT_AGENCY_OWNER', 'إسناد المضيف متاح لمالك الوكالة أو الإدارة فقط', 403);
      }
      // Moment three: attribution is the operation that puts two independently set rates into the
      // same arithmetic, so it is refused here rather than clamped. A silent clamp at attribution is
      // the same silent clip F7 is about, only earlier.
      if (membership && resolveAgenciesEnabled(this.env)) {
        const agentRate = this._liveAgentRateSync(membership.uid);
        const hostRate = Number(host.hostCommissionPercent || this.economyConfig.hostCommissionPercent);
        const ceiling = agentRateCeiling(hostRate, this.economyConfig.minPlatformPercent);
        if (agentRate > ceiling) {
          throw new CallEngineError('ATTRIBUTION_RATES_CLIP',
            `لا يمكن إسناد هذا المضيف: نسبة الوكيل ${agentRate}% مع نسبة المضيف ${hostRate}% تتجاوز الحد ${ceiling}% فتُقتطع عمولته بلا إشعار. عدّل إحدى النسبتين أولاً.`,
            409, { hostUid, agentUid: membership.uid, hostRate, agentRate, ceiling });
        }
      }
      // An agent's own row is not a host row. Moving it would re-home the agency itself, which this
      // route does not do.
      const hostRowBefore = this.agencyMemberships.get(hostUid);
      if (hostRowBefore && hostRowBefore.role === 'AGENT') {
        throw new CallEngineError('NOT_A_HOST', 'هذا الحساب وكيل ولا يمكن إسناده كمضيف', 409);
      }
      const previous = host.subAgentUid || null;
      host.subAgentUid = subAgentUid || null;
      if (membership) host.agencyId = membership.agencyId || host.agencyId;
      // The row follows the profile, because the row is what the split pays on. Only a host row is
      // touched: a sub-agent's row is not this route's to move or delete.
      const hostRow = this.agencyMemberships.get(hostUid);
      if (hostRow && hostRow.role === 'HOST') {
        if (subAgentUid) {
          hostRow.parentAgentUid = subAgentUid;
          if (membership) hostRow.agencyId = membership.agencyId || hostRow.agencyId;
        } else {
          this.agencyMemberships.delete(hostUid);
        }
      } else if (subAgentUid) {
        this._ensureHostMembershipSync(host);
      }
      host.updatedAtMs = this.now();
      this._auditSync({
        actorUid,
        action: 'HOST_SUB_AGENT_REASSIGNED',
        targetId: hostUid,
        details: { from: previous, to: host.subAgentUid }
      });
      // The same view every other read uses: a deleted host must answer DELETED here too, or the
      // memory store and the Postgres half of this call disagree about the same account.
      return { user: this._publicUser(host), previousSubAgentUid: previous };
    });
  }

  async applyForHost({ uid, agencyName = '', agentCode = '' }) {
    return this._withLock(() => {
      const { user } = this._ensureUserSync({ uid });
      assertAdultVerified(user);
      if (!user.isHost && user.hostStatus !== 'APPROVED') {
        user.hostStatus = 'PENDING';
      }
      if (String(agencyName || '').trim()) {
        user.agencyName = String(agencyName).trim();
      }
      // Only a host with no attribution is attributed by a code. Once one exists it was either the
      // recruiting code or the agency owner's decision, and a re-application must not move it.
      const attribution = this._resolveSubAgentAttributionSync(agentCode, user);
      // What the code did, said plainly. A boolean could only say "rejected", which is wrong for a
      // host who already had an attribution: their code was valid and it still changed nothing.
      let agentCodeOutcome;
      if (!String(agentCode || '').trim()) {
        agentCodeOutcome = 'NO_CODE';
      } else if (attribution === undefined) {
        agentCodeOutcome = 'UNKNOWN_CODE';
      } else if (user.subAgentUid) {
        agentCodeOutcome = 'KEPT_EXISTING';
      } else {
        user.subAgentUid = attribution;
        // Same rule as Postgres: a host recruited under a sub-agent joins that sub-agent's agency.
        const recruiterAgencyId = this.agencyMemberships.get(attribution)?.agencyId;
        if (recruiterAgencyId) user.agencyId = recruiterAgencyId;
        agentCodeOutcome = 'APPLIED';
      }
      // The attribution the host kept has to exist as a membership row, because that row is what the
      // gift split reads when the host is paid. Before this, a code set `users.subAgentUid` and
      // nothing else, so the dashboard showed the agent revenue the split never paid them.
      if (user.subAgentUid) this._ensureHostMembershipSync(user);
      user.updatedAtMs = this.now();
      this._auditSync({
        actorUid: uid,
        action: 'HOST_APPLICATION_SUBMITTED',
        targetId: uid,
        details: { agencyName: user.agencyName, subAgentUid: user.subAgentUid || null, agentCode: String(agentCode || '') || null, agentCodeOutcome }
      });
      return { user: this._publicUser(user), agentCodeOutcome };
    });
  }

  /**
   * Which sub-agent a host's recruiting code points at, or undefined when the code changes nothing.
   *
   * A code resolves to the account that owns it, and only counts when that account is a sub-agent
   * of an agency. Anything else - an unknown code, an empty code, a code belonging to somebody who
   * is not a sub-agent, or a code pointing at the host themselves - leaves the attribution exactly
   * as it was. Guessing here would move real commission between agents.
   */
  /**
   * Gives a host an attribution row in `agency_memberships`, which is the one place attribution is
   * read from - by the gift split when the host is paid, and by the agency dashboard.
   *
   * Two rules, both about not moving money silently:
   * - first binding wins: a row that already names a parent agent keeps it, so a second code applied
   *   later cannot take commission away from the agent who recruited the host;
   * - role is not a downgrade: an existing row keeps its role and its rate. Only a host with no row
   *   gets a new `HOST` row, and a sub-agent who becomes a host stays a sub-agent at the rate their
   *   agency set.
   */
  _ensureHostMembershipSync(user) {
    const parentUid = user.subAgentUid;
    if (!parentUid) return;
    const parent = this.agencyMemberships.get(parentUid);
    if (!parent) return;
    const existing = this.agencyMemberships.get(user.uid);
    if (existing) {
      if (!existing.parentAgentUid) existing.parentAgentUid = parentUid;
      return;
    }
    this.agencyMemberships.set(user.uid, {
      id: user.uid,
      uid: user.uid,
      name: user.displayName || '',
      country: user.country || '',
      agencyId: parent.agencyId,
      parentAgentUid: parentUid,
      commissionPercent: parent.commissionPercent ?? null,
      role: 'HOST',
      hostsCount: null,
      monthlyRevenueCoins: null,
      agentCommissionEarned: null,
      status: 'قيد التفعيل'
    });
  }

  _resolveSubAgentAttributionSync(agentCode, hostUser) {
    const code = String(agentCode || '').trim();
    if (!code) return undefined;
    const recruiter = Array.from(this.users.values()).find((u) => u.referralCode === code);
    if (!recruiter || recruiter.uid === hostUser.uid) return undefined;
    const membership = this.agencyMemberships.get(recruiter.uid);
    if (!membership) return undefined;
    return recruiter.uid;
  }

  async sendGiftAtomic({ senderUid, recipientUid, giftId, giftName = null, coinsCost = null, idempotencyKey, streamId = null, allowMediaUnlock = false, mediaRecovery = null }) {
    return this._withLock(() => {
      if (!recipientUid || senderUid === recipientUid) {
        throw new CallEngineError('INVALID_RECIPIENT', 'لا يمكن إرسال الهدية لهذا المستلم', 400);
      }

      const sender = this._ensureUserSync({ uid: senderUid });
      assertAdultVerified(sender.user);
      if ((sender.wallet.debtCoins || 0) > 0) {
        throw new CallEngineError('ACCOUNT_HAS_DEBT', 'لا يمكن إرسال الهدايا لوجود مديونية مستردات على الحساب.', 403, {
          debtCoins: sender.wallet.debtCoins
        });
      }

      const catalogGift = this._resolveGiftForPrice({ giftId, coinsCost, allowMediaUnlock });
      const listCost = catalogGift.coinsCost;
      // Rank is a real benefit: each tier above the first takes 2% off the list price. A paid
      // image is another user's price, so the platform's discount never applies to it.
      const giftDiscountPercent = allowMediaUnlock ? 0 : this._giftDiscountPercentFor(senderUid);
      // The same function the gift list publishes with: the number shown is the number charged.
      const cost = giftPriceForUser({ listCoinsCost: listCost, discountPercent: giftDiscountPercent });
      const authoritativeGiftName = catalogGift.name;

      const key = String(idempotencyKey || `gift_${senderUid}_${crypto.randomUUID()}`);
      if (this.idempotencyKeys.has(key)) {
        const { wallet } = this._ensureUserSync({ uid: senderUid });
        return { senderWallet: { ...wallet }, duplicate: true, coinsCost: cost, listCoinsCost: listCost, giftDiscountPercent };
      }

      // A paid-media unlock is the one charge whose recipient may have no ledger row yet (a seller
      // who has never been paid), so a missing row is not refused there. A *deleted* seller is a
      // different thing: buying from one takes the buyer's coins into an account nobody can sign
      // into, so that is refused before the charge.
      if (allowMediaUnlock) {
        if (this.users.has(recipientUid) && this.users.get(recipientUid).deletedAt) {
          throw new CallEngineError('SELLER_ACCOUNT_DELETED', 'لا يمكن شراء محتوى من حساب محذوف', 409);
        }
      } else if (!this.users.has(recipientUid) || this.users.get(recipientUid).deletedAt) {
        throw new CallEngineError('RECIPIENT_NOT_FOUND', 'المستلم غير موجود', 404);
      }
      const recipient = this._ensureUserSync({ uid: recipientUid });
      assertGiftRecipientEligible({
        recipient: recipient.user,
        blocked: Boolean(this.blocks.get(recipientUid)?.has(senderUid) || this.blocks.get(senderUid)?.has(recipientUid))
      });

      if (sender.wallet.pointsBalance < cost) {
        throw new CallEngineError('INSUFFICIENT_COINS', 'رصيد النقاط غير كافٍ لإرسال هذه الهدية', 402);
      }

      const membership = this.agencyMemberships.get(recipientUid);
      // A deleted agent earns nothing. The membership row is the contract and stays as the record of
      // who recruited whom, but paying commission into an account nobody can sign into is money that
      // leaves the host's sale and reaches no one. The host's share is untouched: the agent's cut
      // goes where it goes when there is no agent at all.
      const parentUidForSplit = membership?.parentAgentUid || '';
      const parentIsGone = Boolean(parentUidForSplit && this.users.get(parentUidForSplit)?.deletedAt);
      const hasAgent = Boolean(parentUidForSplit && this.users.has(parentUidForSplit) && !parentIsGone);
      const agent = hasAgent ? this._ensureUserSync({ uid: membership.parentAgentUid }) : null;

      // The rate that pays is read live, from the primary above this host's agent, not from the copy
      // taken when the host was attributed. Sam's model is one rate per primary agent, set in that
      // primary's admin settings and applying to every agent under him, so a rate change has to
      // reach the next gift. The frozen copy on the host's membership row stays as the record of
      // what was set at attribution and is never the paid rate.
      const agenciesOn = resolveAgenciesEnabled(this.env);
      const agentParentUid = agenciesOn && agent
        ? (this.agencyMemberships.get(agent.user.uid)?.parentAgentUid || '')
        : '';
      const primary = agentParentUid && this.users.has(agentParentUid) && !this.users.get(agentParentUid).deletedAt
        ? this._ensureUserSync({ uid: agentParentUid })
        : null;
      // Flag off: the frozen rate off the host's membership row, which is the arithmetic that shipped.
      // Flag on: the primary's live rate, because one rate per primary is the product's model.
      const liveAgentRate = agent
        ? (agenciesOn
          ? Number((primary ? primary.user : agent.user).agentCommissionPercent
            ?? this.economyConfig.agentCommissionPercent)
          : Number(membership.commissionPercent ?? agent.user.agentCommissionPercent
            ?? this.economyConfig.agentCommissionPercent))
        : 0;
      const split = computeRevenueSplit({
        cost,
        hostCommissionPercent: recipient.user.hostCommissionPercent || this.economyConfig.hostCommissionPercent,
        agentCommissionPercent: liveAgentRate,
        hasAgent,
        minPlatformPercent: this.economyConfig.minPlatformPercent
      });
      // A paid image is a direct sale between two users, not a stream gift: the seller
      // receives the whole price and the platform takes no cut.
      const hostShare = allowMediaUnlock ? cost : split.hostShare;
      const agentShare = allowMediaUnlock ? 0 : split.agentShare;
      const platformShare = allowMediaUnlock ? 0 : split.platformShare;

      // Free-first: the sender pays from the free subset as far as it goes. The recipient's
      // withdrawable share is proportional to the paid part of the payment, floored on the
      // withdrawable side, so the two sides always sum to the share and rounding can never
      // over-credit the money side. Platform revenue is never paid out, so it needs no split.
      const fundedFreeCoins = Math.min(sender.wallet.freeCoinsRemaining || 0, cost);
      const fundedPaidCoins = cost - fundedFreeCoins;
      const hostWithdrawable = cost > 0 ? Math.floor((hostShare * fundedPaidCoins) / cost) : 0;
      const agentWithdrawable = cost > 0 ? Math.floor((agentShare * fundedPaidCoins) / cost) : 0;
      // The agent's share is split once more when there is a primary above the agent: the primary
      // takes its cut and the agent keeps the remainder, so the two ledger rows sum to the share.
      const primarySplit = primary
        ? splitAgentShare({
          agentShare,
          withdrawableShare: agentWithdrawable,
          primaryCutPercent: primary.user.primaryCutPercent
        })
        : null;

      const nowMs = this.now();
      // A pair that clips is recorded, not hidden: the arithmetic below pays the ceiling's rate, and
      // this row says which two rates produced that and by how much. Only reachable when the pair was
      // written before the three checks existed, or by a path that does not check.
      if (split.clipped) {
        this._auditSync({
          actorUid: senderUid,
          action: 'AGENCY_RATE_CLIPPED',
          targetId: recipientUid,
          details: {
            hostUid: recipientUid,
            agentUid: agent ? agent.user.uid : null,
            primaryUid: primary ? primary.user.uid : null,
            hostRate: Number(recipient.user.hostCommissionPercent || this.economyConfig.hostCommissionPercent),
            agentRateRequested: split.agentRateRequested,
            agentRateApplied: split.agentRateApplied,
            minPlatformPercent: this.economyConfig.minPlatformPercent
          }
        });
      }
      sender.wallet.pointsBalance -= cost;
      sender.wallet.freeCoinsRemaining -= fundedFreeCoins;
      sender.wallet.totalPointsSpent += cost;
      sender.wallet.updatedAtMs = nowMs;

      recipient.wallet.hostEarningsCoins += hostShare;
      recipient.wallet.hostEarningsWithdrawableCoins += hostWithdrawable;
      recipient.wallet.updatedAtMs = nowMs;

      const spendEntry = this._appendLedgerSync({
        uid: senderUid,
        entryType: 'GIFT_SENT',
        bucket: 'POINTS',
        delta: -cost,
        balanceAfter: sender.wallet.pointsBalance,
        idempotencyKey: key,
        referenceId: streamId || recipientUid,
        description: giftDiscountPercent > 0
          ? `إرسال هدية ${authoritativeGiftName} (-${cost} نقطة، خصم رتبة ${giftDiscountPercent}% من ${listCost})`
          : `إرسال هدية ${authoritativeGiftName} (-${cost} نقطة)`,
        metadata: { recipientUid, giftId: catalogGift.giftId, streamId, listCoinsCost: listCost, giftDiscountPercent, fundedFreeCoins, fundedPaidCoins, ...(allowMediaUnlock && mediaRecovery ? { mediaRecovery } : {}) }
      });

      this._appendLedgerSync({
        uid: recipientUid,
        entryType: 'GIFT_RECEIVE',
        bucket: 'HOST_EARNINGS',
        delta: hostShare,
        balanceAfter: recipient.wallet.hostEarningsCoins,
        idempotencyKey: `${key}_rx`,
        referenceId: streamId || senderUid,
        description: `أرباح هدية ${authoritativeGiftName} (+${hostShare} نقطة أرباح)`,
        metadata: { senderUid, giftId: catalogGift.giftId, streamId, withdrawableCoins: hostWithdrawable }
      });

      if (agent && agentShare > 0) {
        const agentDelta = primarySplit ? primarySplit.agentShare : agentShare;
        const agentPaidWithdrawable = primarySplit ? primarySplit.agentWithdrawable : agentWithdrawable;
        agent.wallet.subAgentsEarningsCoins += agentDelta;
        agent.wallet.subAgentsEarningsWithdrawableCoins += agentPaidWithdrawable;
        agent.wallet.updatedAtMs = nowMs;
        this._appendLedgerSync({
          uid: agent.user.uid,
          entryType: 'AGENT_COMMISSION',
          bucket: 'AGENCY_EARNINGS',
          delta: agentDelta,
          balanceAfter: agent.wallet.subAgentsEarningsCoins,
          idempotencyKey: `${key}_ag`,
          referenceId: recipientUid,
          description: `عمولة وكالة على هدية مضيف (+${agentDelta} نقطة)`,
          metadata: {
            hostUid: recipientUid,
            giftId: catalogGift.giftId,
            giftKey: key,
            commissionRole: 'AGENT',
            agentRateRequested: split.agentRateRequested,
            agentRateApplied: split.agentRateApplied,
            clipped: split.clipped,
            primaryCutPercent: primarySplit ? readPrimaryCutPercent(primary.user.primaryCutPercent) : null,
            withdrawableCoins: agentPaidWithdrawable
          }
        });
        // The primary's cut, as its own row: the ledger has to show both sides of the split, or the
        // primary's money exists only as the difference between what a gift paid and what an agent
        // was credited.
        if (primarySplit && primarySplit.primaryShare > 0) {
          primary.wallet.subAgentsEarningsCoins += primarySplit.primaryShare;
          primary.wallet.subAgentsEarningsWithdrawableCoins += primarySplit.primaryWithdrawable;
          primary.wallet.updatedAtMs = nowMs;
          this._appendLedgerSync({
            uid: primary.user.uid,
            entryType: 'AGENT_COMMISSION',
            bucket: 'AGENCY_EARNINGS',
            delta: primarySplit.primaryShare,
            balanceAfter: primary.wallet.subAgentsEarningsCoins,
            idempotencyKey: `${key}_agp`,
            referenceId: recipientUid,
            description: `حصة الوكيل الأول من عمولة وكيل تابع (+${primarySplit.primaryShare} نقطة)`,
            metadata: {
              hostUid: recipientUid,
              giftId: catalogGift.giftId,
              giftKey: key,
              commissionRole: 'PRIMARY',
              agentUid: agent.user.uid,
              primaryCutPercent: readPrimaryCutPercent(primary.user.primaryCutPercent),
              withdrawableCoins: primarySplit.primaryWithdrawable
            }
          });
        }
      }

      if (platformShare > 0) {
        this._creditPlatformRevenueSync({
          amount: platformShare,
          idempotencyKey: `${key}_plat`,
          referenceId: streamId || recipientUid,
          description: `حصة المنصة من هدية ${authoritativeGiftName} (+${platformShare} نقطة)`,
          metadata: { senderUid, recipientUid, giftId: catalogGift.giftId }
        });
      }

      // Record server-side gift activity for A1 missions and for the account rank, plus the
      // public gift event the feed and the recipient's profile read.
      //
      // A private paid-content unlock is not a gift. It is a purchase, and it already has its own
      // ledger rows, so recording it here published the buyer and the seller by name in the public
      // feed and on the seller's profile, and pushed both of them up the rank ladder - the seller on
      // giftsReceived - on money that was never a gift.
      if (!allowMediaUnlock) {
        this._recordActivitySync({ uid: senderUid, activityType: 'GIFT_SENT', count: 1 });
        this._recordActivitySync({ uid: recipientUid, activityType: 'GIFT_RECEIVED', count: 1 });
        // Named, because the parameter default is private: a gift the sender sent with no visibility
        // asked for is a public gift, and that has to be said here rather than left to a default that
        // now leans the other way.
        this._recordGiftEventSync({
          senderUid,
          recipientUid,
          giftId: catalogGift.giftId,
          giftName: authoritativeGiftName,
          coinsCost: cost,
          streamId,
          isPublic: true
        });
      }

      return {
        senderWallet: { ...sender.wallet },
        recipientEarningsAdded: hostShare,
        agentCommissionAdded: agentShare,
        platformRevenueAdded: platformShare,
        coinsCost: cost,
        listCoinsCost: listCost,
        giftDiscountPercent,
        giftName: authoritativeGiftName,
        entry: spendEntry,
        duplicate: false
      };
    });
  }

  /**
   * One open submission per account, and a cooldown after a rejection. A resubmission used to
   * overwrite the row and set the account back to PENDING_REVIEW, which wiped an approval and let
   * a rejected applicant resubmit in a loop until a reviewer approved out of fatigue.
   *
   * It is called twice on purpose: once before the provider call, which answers a request that
   * arrives after a submission already exists, and once inside the write, which answers two requests
   * that arrived together. Both pass the first check before either has written, so without the second
   * one the later write replaces the earlier and nothing says a submission was replaced. The database
   * twin settles this in the row itself; this is the memory half of the same rule.
   */
  /**
   * A correction is free, but not unlimited: see AGE_CORRECTION_MAX_ATTEMPTS_PER_WINDOW.
   *
   * Attempts are counted from the audit rows the refusal already writes, so the bound needs no new
   * storage and the same rows explain it after the fact.
   */
  _assertUnderageCorrectionAllowed(uid, nowMs) {
    const windowStart = nowMs - AGE_CORRECTION_WINDOW_MS;
    const attempts = this.auditLogs
      .filter((e) => e.action === 'UNDERAGE_ATTEMPT_LOCKED'
        && e.targetId === uid
        && Number(e.createdAtMs || 0) > windowStart)
      .map((e) => Number(e.createdAtMs || 0))
      .sort((a, b) => a - b);
    if (attempts.length < AGE_CORRECTION_MAX_ATTEMPTS_PER_WINDOW) return;
    throw new CallEngineError(
      'AGE_CORRECTION_RATE_LIMITED',
      ageCorrectionLimitedSentence(attempts[0] + AGE_CORRECTION_WINDOW_MS - nowMs),
      429,
      { nextAvailableAtMs: attempts[0] + AGE_CORRECTION_WINDOW_MS }
    );
  }

  // Kept apart from the correction limit above, which counts the refusals an under-18 submission
  // leaves behind: a retry that gets past the pre-check writes none of those, so that limit never
  // sees it. This one counts every provider call, and the row is written before the call, so a
  // provider that throws is still counted - a row written after the call would leave the loop open.
  _ageProviderAttemptTimes(uid, windowStart) {
    return this.auditLogs
      .filter((e) => e.action === 'AGE_PROVIDER_ATTEMPT'
        && e.targetId === uid
        && Number(e.createdAtMs || 0) > windowStart)
      .map((e) => Number(e.createdAtMs || 0))
      .sort((a, b) => a - b);
  }

  // Two windows: short and forgiving, then long and absolute. When both are full the answer is the
  // later of the two times, so a client is never told to come back at a moment that refuses it again.
  _assertAgeProviderAttemptAllowed(uid, nowMs) {
    const shortAttempts = this._ageProviderAttemptTimes(uid, nowMs - AGE_PROVIDER_ATTEMPT_WINDOW_MS);
    const dayAttempts = this._ageProviderAttemptTimes(uid, nowMs - AGE_PROVIDER_ATTEMPT_DAY_MS);
    const shortFull = shortAttempts.length >= AGE_PROVIDER_MAX_ATTEMPTS_PER_WINDOW;
    const dayFull = dayAttempts.length >= AGE_PROVIDER_MAX_ATTEMPTS_PER_DAY;
    if (!shortFull && !dayFull) return;
    const nextAvailableAtMs = Math.max(
      shortFull ? shortAttempts[0] + AGE_PROVIDER_ATTEMPT_WINDOW_MS : 0,
      dayFull ? dayAttempts[0] + AGE_PROVIDER_ATTEMPT_DAY_MS : 0
    );
    throw new CallEngineError(
      'AGE_VERIFICATION_RATE_LIMITED',
      ageRateLimitedSentence(nextAvailableAtMs - nowMs),
      429,
      { nextAvailableAtMs }
    );
  }

  _assertAgeSubmissionAllowed(uid, nowMs) {
    const existing = this.ageVerifications.get(uid);
    if (!existing) return;
    const existingStatus = String(existing.status || '').toUpperCase();
    if (existingStatus === 'PENDING_REVIEW') {
      throw new CallEngineError('AGE_VERIFICATION_PENDING', 'يوجد طلب تحقق قيد المراجعة بالفعل.', 409, {
        submittedAtMs: existing.submittedAtMs == null ? null : Number(existing.submittedAtMs)
      });
    }
    if (existingStatus === 'APPROVED') {
      throw new CallEngineError('AGE_ALREADY_VERIFIED', 'هذا الحساب موثّق بالفعل.', 409);
    }
    if (existingStatus === 'REJECTED') {
      const nextAvailableAtMs = Number(existing.reviewedAtMs || 0) + AGE_VERIFICATION_RESUBMIT_COOLDOWN_MS;
      if (nextAvailableAtMs > nowMs) {
        throw new CallEngineError('AGE_VERIFICATION_COOLDOWN', ageCooldownSentence(nextAvailableAtMs - nowMs), 429, {
          nextAvailableAtMs
        });
      }
    }
  }

  async submitAgeVerification({ uid, displayName = '', email = '', dob, acceptedTermsAt, acceptedPrivacyAt, deviceId = null }) {
    const nowMs = this.now();
    // `deviceId` stays in the signature because callers pass it, and it is deliberately unused: a
    // birth-date error never touches a device. The device lock belongs to an admin ban and to the
    // report threshold, so the age path neither writes one nor is refused by one.
    void deviceId;

    // The ban is the more important fact and costs nothing to establish, so it comes first: a banned
    // account hears ACCOUNT_BANNED, never a rate limit it should not be able to probe. This only
    // reads; phase 1 still runs the same check on the row it reads, and creates nothing here.
    const knownUser = this.users.get(String(uid || '').trim());
    if (knownUser) assertAccountActive(knownUser);

    // The submission rules and the date itself are read before the paid-call bound, so a user inside
    // the resubmit cooldown - whose wait can be most of a day - hears the cooldown and not a provider
    // 429 whose time is at most ten minutes out. Both are read-only, so neither can move the clear.
    // A corrected date on a locked account carries REJECTED_UNDERAGE, which this rule ignores, so the
    // correction path is not caught by the cooldown.
    this._assertAgeSubmissionAllowed(uid, nowMs);
    computeExactAgeFromDob(dob, nowMs);

    // Before phase 1, so a rate-limited attempt clears nothing: the lock stays exactly as it was and
    // the only partial state this path can leave is the provider throw below, which is deliberate.
    if (this.ageVerificationProvider && typeof this.ageVerificationProvider.verify === 'function') {
      this._assertAgeProviderAttemptAllowed(uid, nowMs);
    }

    const preCheck = await this._withLock(() => {
      const { user } = this._ensureUserSync({ uid, displayName, email });
      assertAccountActive(user);
      // The birth-date lock is neither permanent nor a device rule. An account locked for an underage
      // submission may correct the date, and no device is locked for a birth-date error - the device
      // lock belongs to an admin ban and to the report threshold, never to this. A lock set for any
      // other reason is still a wall.
      const lockedForAge = Boolean(user.underageLocked)
        && String(user.underageLockedReason || '') === 'UNDERAGE_SUBMISSION';
      if (user.underageLocked && !lockedForAge) {
        throw new CallEngineError(
          'UNDERAGE_LOCKED',
          'عذراً، هذا الحساب مقيد لعدم استيفاء شرط العمر (+18 سنة).',
          403
        );
      }
      if (lockedForAge) this._assertUnderageCorrectionAllowed(uid, nowMs);
      const ageCheck = computeExactAgeFromDob(dob, nowMs);
      if (!ageCheck.isAdult) {
        user.underageLocked = true;
        user.underageLockedReason = 'UNDERAGE_SUBMISSION';
        user.underageLockedAtMs = nowMs;
        user.ageVerified = false;
        user.ageVerificationStatus = 'REJECTED_UNDERAGE';
        user.dob = ageCheck.normalizedDob;
        user.ageYears = ageCheck.ageYears;
        user.updatedAtMs = nowMs;

        this.ageVerifications.set(uid, {
          uid,
          displayName: user.displayName,
          email: user.email,
          dob: ageCheck.normalizedDob,
          ageYears: ageCheck.ageYears,
          status: 'REJECTED_UNDERAGE',
          reviewerUid: 'system_age_gate',
          rejectionReason: 'العمر المحسوب أقل من 18 عاماً',
          acceptedTermsAt: Number(acceptedTermsAt || nowMs),
          acceptedPrivacyAt: Number(acceptedPrivacyAt || nowMs),
          submittedAtMs: nowMs,
          reviewedAtMs: nowMs
        });
        // The date of birth stays out of this row. Nothing purges audit_logs, so the row outlives the
        // deletion that blanks users.dob and drops age_verifications: a birth date written here would
        // be the one copy of it that survives the account. The age in years and the lock flag are
        // what the row is for - they say which decision was taken and on which rule - and the date
        // itself is on the submission row for as long as that row exists.
        this._auditSync({
          actorUid: uid,
          action: 'UNDERAGE_ATTEMPT_LOCKED',
          targetId: uid,
          details: { ageYears: ageCheck.ageYears, deviceLocked: false }
        });
        return { underageLockedNow: true, ageYears: ageCheck.ageYears };
      }
      if (!acceptedTermsAt || !acceptedPrivacyAt) {
        throw new CallEngineError('LEGAL_CONSENT_REQUIRED', 'الموافقة على الشروط وسياسة الخصوصية مطلوبة', 400);
      }
      this._assertAgeSubmissionAllowed(uid, nowMs);
      // Every refusal is above this line: the store has no rollback, so a clear followed by a refusal sticks.
      // A corrected date that makes the person 18 or over clears the birth-date lock, and nothing about
      // the mistake stays on the account except the audit trail.
      if (lockedForAge) {
        user.underageLocked = false;
        user.underageLockedReason = null;
        user.underageLockedAtMs = null;
        // Same rule as the lock row above: the correction is on the trail as the age it produced,
        // not as the date that was typed.
        this._auditSync({
          actorUid: uid,
          action: 'UNDERAGE_LOCK_CLEARED_BY_CORRECTION',
          targetId: uid,
          details: { ageYears: ageCheck.ageYears }
        });
      }
      return { underageLockedNow: false, ageCheck };
    });

    if (preCheck.underageLockedNow) {
      throw new CallEngineError(
        'UNDERAGE_FORBIDDEN',
        'التطبيق مخصص للبالغين (+18) فقط. إذا كان تاريخ الميلاد غير صحيح يمكنك تصحيحه ثم المحاولة مرة أخرى.',
        403,
        { underageLocked: true, ageYears: preCheck.ageYears }
      );
    }

    const { ageCheck } = preCheck;
    let providerOutcome = { status: 'PENDING_REVIEW', provider: 'manual_admin_review', rejectionReason: null };
    if (this.ageVerificationProvider && typeof this.ageVerificationProvider.verify === 'function') {
      // Written before the call, so an attempt that throws is counted and the bound above advances.
      this._auditSync({
        actorUid: uid,
        action: 'AGE_PROVIDER_ATTEMPT',
        targetId: uid,
        details: { ageYears: ageCheck.ageYears }
      });
      let ext;
      try {
        ext = await this.ageVerificationProvider.verify({
          uid,
          dob: ageCheck.normalizedDob,
          ageYears: ageCheck.ageYears
        });
      } catch (providerError) {
        // A provider that is down is not the applicant's mistake. The code says so, so the client can
        // say verification is unavailable instead of refusing the person as underage. The provider's
        // own words stay on this side: they are not the client's to read.
        console.error(`[ledger] age verification provider failed for ${uid}: ${providerError?.message || providerError}`);
        throw new CallEngineError(
          'AGE_VERIFICATION_UNAVAILABLE',
          'تعذر إكمال التحقق من العمر الآن. يمكنك المحاولة مرة أخرى بعد قليل.',
          503
        );
      }
      if (ext?.status) {
        providerOutcome = {
          status: String(ext.status).toUpperCase(),
          provider: ext.provider || 'external_idv',
          rejectionReason: ext.rejectionReason || null
        };
      }
    }

    return this._withLock(() => {
      // The provider call above is an await: another submission may have written while this one was
      // waiting. Re-check inside the lock, so the second submission is refused instead of replacing it.
      this._assertAgeSubmissionAllowed(uid, this.now());
      const { user } = this._ensureUserSync({ uid, displayName, email });
      user.dob = ageCheck.normalizedDob;
      user.ageYears = ageCheck.ageYears;
      user.acceptedTermsAt = Number(acceptedTermsAt);
      user.acceptedPrivacyAt = Number(acceptedPrivacyAt);
      user.ageVerified = providerOutcome.status === 'APPROVED';
      user.ageVerificationStatus = providerOutcome.status;
      user.updatedAtMs = nowMs;

      const submission = {
        uid,
        displayName: user.displayName,
        email: user.email,
        dob: ageCheck.normalizedDob,
        ageYears: ageCheck.ageYears,
        status: providerOutcome.status,
        provider: providerOutcome.provider,
        reviewerUid: providerOutcome.status === 'PENDING_REVIEW' ? null : `provider:${providerOutcome.provider}`,
        rejectionReason: providerOutcome.rejectionReason,
        acceptedTermsAt: Number(acceptedTermsAt),
        acceptedPrivacyAt: Number(acceptedPrivacyAt),
        submittedAtMs: nowMs,
        reviewedAtMs: providerOutcome.status === 'PENDING_REVIEW' ? null : nowMs
      };
      this.ageVerifications.set(uid, submission);
      return { ...submission };
    });
  }

  async listAgeVerifications(status = 'PENDING_REVIEW', { limit = ADMIN_PAGE_DEFAULT, cursor = null } = {}) {
    return this._withLock(() => {
      const target = String(status || '').toUpperCase();
      const rows = Array.from(this.ageVerifications.values())
        .filter((s) => !target || target === 'ALL' || s.status === target)
        .map((s) => ({ ...s }));
      return pageInMemory(rows, { limit, cursor, tsOf: (s) => s.submittedAtMs, idOf: (s) => s.uid });
    });
  }

  async reviewAgeVerification({ reviewerUid, targetUid, decision, reason = null }) {
    return this._withLock(() => {
      const normalized = String(decision || '').toUpperCase();
      if (normalized !== 'APPROVED' && normalized !== 'REJECTED') {
        throw new CallEngineError('INVALID_DECISION', 'القرار يجب أن يكون APPROVED أو REJECTED', 400);
      }
      const sub = this.ageVerifications.get(targetUid);
      if (!sub) {
        throw new CallEngineError('SUBMISSION_NOT_FOUND', 'طلب التحقق من العمر غير موجود', 404);
      }
      const { user } = this._ensureUserSync({ uid: targetUid });
      const nowMs = this.now();
      sub.status = normalized;
      sub.reviewerUid = reviewerUid;
      sub.rejectionReason = normalized === 'REJECTED' ? (reason || 'يرجى مراجعة تاريخ الميلاد المدخل') : null;
      sub.reviewedAtMs = nowMs;

      user.ageVerified = normalized === 'APPROVED';
      user.ageVerificationStatus = normalized;
      user.updatedAtMs = nowMs;

      this._auditSync({
        actorUid: reviewerUid,
        action: 'REVIEW_AGE_VERIFICATION',
        targetId: targetUid,
        details: { decision: normalized, reason: sub.rejectionReason }
      });

      return { submission: { ...sub }, user: this._publicUser(user) };
    });
  }

  /**
   * Earnings that are out of the settlement hold, which is what a payout request can actually use.
   *
   * `reservedPayoutCoins` is deliberately not subtracted here: creating a request already moves the
   * coins out of the earnings buckets and into that field, so the buckets never contain them.
   */
  /** The hold in force right now: an operator override, else the env setting. */
  _payoutHoldMs() {
    return resolvePayoutHoldMs({ overrideHours: this.payoutHoldHoursOverride, env: this.env });
  }

  _earningsAvailabilitySync(uid, wallet) {
    // Only the withdrawable part of each earnings bucket is money. The unsettled subtraction counts
    // only the withdrawable part of a recent credit as well: subtracting a non-withdrawable credit
    // from a withdrawable total would under-report what the host can actually take.
    const totalEarnings = (wallet.hostEarningsWithdrawableCoins || 0) + (wallet.subAgentsEarningsWithdrawableCoins || 0);
    const holdMs = this._payoutHoldMs();
    let unsettledCoins = 0;
    if (holdMs > 0) {
      const cutoff = this.now() - holdMs;
      for (const e of this.ledger) {
        if (e.uid === uid && (e.bucket === 'HOST_EARNINGS' || e.bucket === 'AGENCY_EARNINGS') &&
            e.delta > 0 && e.entryType !== 'WITHDRAWAL_REFUND' && e.createdAtMs > cutoff) {
          unsettledCoins += Number(e.metadata?.withdrawableCoins || 0);
        }
      }
    }
    return {
      availableEarningsCoins: Math.max(0, totalEarnings - unsettledCoins),
      unsettledCoins,
      settlementHoldHours: Math.round(holdMs / 3600000)
    };
  }

  async createPayoutRequest({ uid, amountCoins, payoutMethod = 'BANK_TRANSFER', idempotencyKey = null }) {
    return this._withLock(() => {
      // The second layer. The route refuses first (server.js), but this method has callers that
      // never pass through the route - an admin tool, a repair script, a future endpoint - and on a
      // money path the bypass is the risk. Read inside the lock, from the user record the lock owns.
      if (this._ensureUserSync({ uid }).user.coinTransferEnabled === true) {
        throw new CallEngineError(
          'PAYOUT_MOVED_TO_COIN_TRANSFER',
          'سحب الأرباح لهذا الحساب صار عبر تحويل العملات داخل التطبيق. استخدم خيار تحويل العملات.',
          409
        );
      }
      // The key the client minted for this attempt, checked before anything else. A resend whose
      // first answer never reached the app must answer with the request the server already has,
      // whatever state that request is now in - the key identifies the attempt, not the outcome -
      // and only when it carries the same money, or it is a second attempt wearing the first's key.
      const clientKey = idempotencyKey ? String(idempotencyKey) : null;
      if (clientKey) {
        for (const existing of this.payoutRequests.values()) {
          if (existing.uid === uid && existing.clientRequestKey === clientKey) {
            assertSamePayoutAttempt({
              same: Number(amountCoins) === existing.amountCoins &&
                String(payoutMethod) === existing.payoutMethod
            });
            const { wallet } = this._ensureUserSync({ uid });
            return { request: this._publicPayoutView(existing), wallet: { ...wallet }, duplicate: true };
          }
        }
      }
      const coins = Number(amountCoins);
      const terms = payoutTerms(this.economyConfig);
      if (!Number.isInteger(coins) || coins < terms.minPayoutCoins) {
        throw new CallEngineError('MIN_PAYOUT_NOT_MET', `الحد الأدنى لسحب الأرباح هو ${terms.minPayoutCoins} نقطة`, 400);
      }
      const { user, wallet } = this._ensureUserSync({ uid });
      assertAdultVerified(user);
      if ((wallet.debtCoins || 0) > 0) {
        throw new CallEngineError('ACCOUNT_HAS_DEBT', 'لا يمكن طلب سحب الأرباح لوجود مديونية مستردات على الحساب.', 403, {
          debtCoins: wallet.debtCoins
        });
      }
      if (!user.isAgent && !user.isHost) {
        throw new CallEngineError('PAYOUT_ROLE_REQUIRED', 'سحب الأرباح متاح للمضيفين والوكلاء المعتمدين فقط', 403);
      }

      // A6 Velocity check: max 1 active payout request per user
      const hasActive = Array.from(this.payoutRequests.values()).some(
        (r) => r.uid === uid && (r.status === 'PENDING_REVIEW' || r.status === 'APPROVED')
      );
      if (hasActive) {
        throw new CallEngineError('ACTIVE_PAYOUT_EXISTS', 'لديك طلب سحب نشط قيد المراجعة بالفعل. انتظر البت فيه أولاً.', 409);
      }

      const totalEarnings = wallet.hostEarningsCoins + wallet.subAgentsEarningsCoins;
      const availability = this._earningsAvailabilitySync(uid, wallet);
      const availableEarnings = availability.availableEarningsCoins;
      const unsettled = availability.unsettledCoins;
      if (availableEarnings < coins) {
        throw new CallEngineError(unsettled > 0 && totalEarnings >= coins ? 'EARNINGS_SETTLING' : 'INSUFFICIENT_EARNINGS',
          unsettled > 0 && totalEarnings >= coins
            ? `جزء من أرباحك لا يزال في فترة التسوية (${availability.settlementHoldHours} ساعة). المتاح للسحب الآن أقل من المطلوب.`
            : 'رصيد الأرباح القابل للسحب غير كافٍ', 402, {
          availableEarnings,
          unsettledCoins: unsettled,
          settlementHoldHours: availability.settlementHoldHours,
          requested: coins
        });
      }

      // Draw only from the withdrawable subsets, and take the same amount out of the bucket so the
      // two stay consistent. A rejection puts it back on the same side.
      let remaining = coins;
      const fromSubAgents = Math.min(wallet.subAgentsEarningsWithdrawableCoins || 0, remaining);
      wallet.subAgentsEarningsWithdrawableCoins -= fromSubAgents;
      wallet.subAgentsEarningsCoins -= fromSubAgents;
      remaining -= fromSubAgents;
      wallet.hostEarningsWithdrawableCoins -= remaining;
      wallet.hostEarningsCoins -= remaining;
      wallet.reservedPayoutCoins += coins;
      const nowMs = this.now();
      wallet.updatedAtMs = nowMs;

      const reqId = `payout_${crypto.randomUUID()}`;
      const usdCents = Math.floor((coins * 100) / terms.coinsPerUsd);

      const request = {
        id: reqId,
        uid,
        displayName: user.displayName,
        amountCoins: coins,
        usdEquivalentCents: usdCents,
        payoutMethod,
        fromSubAgentsCoins: fromSubAgents,
        fromHostCoins: remaining,
        earliestReviewAtMs: nowMs + this.payoutHoldMs,
        status: 'PENDING_REVIEW',
        reviewerUid: null,
        reviewerNote: null,
        paymentReference: null,
        createdAtMs: nowMs,
        reviewedAtMs: null,
        clientRequestKey: clientKey
      };
      this.payoutRequests.set(reqId, request);

      this._appendLedgerSync({
        uid,
        entryType: 'WITHDRAWAL_RESERVE',
        bucket: 'RESERVED_PAYOUT',
        delta: coins,
        balanceAfter: wallet.reservedPayoutCoins,
        idempotencyKey: `payout_req_${reqId}`,
        referenceId: reqId,
        description: `طلب سحب أرباح قيد المراجعة (-${coins} نقطة أرباح)`,
        metadata: { withdrawableCoins: coins }
      });

      this._auditSync({
        actorUid: uid,
        action: 'CREATE_PAYOUT_REQUEST',
        targetId: reqId,
        // Where the money goes is not on this row, because the platform does not hold it. The row
        // records the request: how much, at what rate, and who asked.
        details: { amountCoins: coins, usdEquivalentCents: usdCents }
      });

      return { request: this._publicPayoutView(request), wallet: { ...wallet } };
    });
  }

  async listLedgerEntriesSince({ sinceMs, entryTypes, limit = 20000 } = {}) {
    const types = new Set(entryTypes || []);
    const out = [];
    for (const e of this.ledger) {
      if (e.createdAtMs < sinceMs) continue;
      if (types.size && !types.has(e.entryType)) continue;
      out.push({ uid: e.uid, entryType: e.entryType, delta: e.delta, createdAtMs: e.createdAtMs, metadata: e.metadata || {} });
      if (out.length >= limit) break;
    }
    return out;
  }

  async listPayoutRequests({ uid, isAdmin = false, status = null, limit = ADMIN_PAGE_DEFAULT, cursor = null } = {}) {
    return this._withLock(() => {
      const targetStatus = status ? String(status).toUpperCase() : null;
      const rows = Array.from(this.payoutRequests.values())
        .filter((r) => (isAdmin || r.uid === uid))
        .filter((r) => !targetStatus || targetStatus === 'ALL' || r.status === targetStatus)
        .map((r) => this._publicPayoutView(r));
      return pageInMemory(rows, { limit, cursor, tsOf: (r) => r.createdAtMs, idOf: (r) => r.id });
    });
  }

  async reviewPayoutRequest({ reviewerUid, requestId, decision, note = null, paymentReference = null }) {
    return this._withLock(() => {
      const normalized = String(decision || '').toUpperCase();
      if (!['APPROVED', 'PAID', 'REJECTED'].includes(normalized)) {
        throw new CallEngineError('INVALID_DECISION', 'القرار يجب أن يكون APPROVED أو PAID أو REJECTED', 400);
      }
      const reqItem = this.payoutRequests.get(requestId);
      if (!reqItem) {
        throw new CallEngineError('PAYOUT_NOT_FOUND', 'طلب السحب غير موجود', 404);
      }
      if (reviewerUid === reqItem.uid) {
        throw new CallEngineError('SELF_APPROVAL_FORBIDDEN', 'لا يمكن للمستخدم مراجعة أو اعتماد طلب السحب الخاص به', 403);
      }
      if (reqItem.status === 'PAID' || reqItem.status === 'REJECTED') {
        throw new CallEngineError('PAYOUT_ALREADY_FINALIZED', 'تم البت في طلب السحب هذا مسبقاً', 409);
      }
      if (reqItem.status === 'APPROVED' && normalized === 'APPROVED') {
        const { wallet } = this._ensureUserSync({ uid: reqItem.uid });
        return { request: this._publicPayoutView(reqItem), wallet, duplicate: true };
      }

      const nowMs = this.now();
      if ((normalized === 'APPROVED' || normalized === 'PAID') && nowMs < reqItem.earliestReviewAtMs) {
        throw new CallEngineError('PAYOUT_HOLD_ACTIVE', 'طلب السحب لا يزال ضمن فترة الحجز الأمني (24 ساعة) قبل الاعتماد أو الصرف.', 409, {
          earliestReviewAtMs: reqItem.earliestReviewAtMs
        });
      }
      // PAID is a claim that money left the platform. It has to carry the bank's reference; the
      // client used to invent one when the operator left the field empty, so the record of the
      // transfer was a string nothing external ever confirmed. The security hold is checked first:
      // an approval inside the hold is refused for the hold, whatever the reference says.
      if (normalized === 'PAID' && !String(paymentReference || '').trim()) {
        throw new CallEngineError('PAYMENT_REFERENCE_REQUIRED', 'لا يمكن تسجيل السحب كمدفوع بدون رقم مرجعي للتحويل.', 400);
      }

      // Money leaves only from an approved request. PAID straight from PENDING_REVIEW would skip the
      // approval decision, the person who made it and the audit row that records it, which is the
      // order the owner set: approve, then pay. It sits after the hold and the reference check so
      // those keep the precedence they had; this one holds whatever the clock says.
      if (normalized === 'PAID' && reqItem.status !== 'APPROVED') {
        throw new CallEngineError('PAYOUT_NOT_APPROVED', 'لا يمكن تسجيل السحب كمدفوع قبل اعتماده', 409);
      }

      // Two people, or the control is one person signing twice. The reviewer who records the money
      // as sent must not be the reviewer who approved it: the approval names its actor on the row
      // (approvedByUid), so this reads a recorded fact rather than assuming the pair differs.
      // A row approved before the field existed has no approvedByUid, and on an APPROVED row the last
      // decision was the approval, so reviewerUid is the approver. Falling back to it closes the
      // population this column is meant to protect instead of grandfathering it.
      const approverUid = reqItem.approvedByUid || (reqItem.status === 'APPROVED' ? reqItem.reviewerUid : null);
      // A PAID row that names no approver at all has broken provenance. Skipping the comparison
      // because one side is missing is the same fail-open shape as the self-approval this rule
      // exists to stop: absence read as permission. Paying it is exactly what the control is for, so
      // the missing approver is a refusal of its own, checked before the comparison.
      if (normalized === 'PAID' && !approverUid) {
        throw new CallEngineError(
          'PAYOUT_TWO_PERSON_REQUIRED',
          'طلب السحب لا يحمل اسم من اعتمده، فلا يمكن تأكيد صرفه: يلزم اعتماد مسجل باسم معتمده أولاً.',
          409,
          { approvedByUid: null }
        );
      }
      if (normalized === 'PAID' && approverUid === reviewerUid) {
        throw new CallEngineError(
          'PAYOUT_TWO_PERSON_REQUIRED',
          'لا يمكن اعتماد طلب السحب وتأكيد صرفه من نفس المراجع: يلزم مراجع آخر لتأكيد التحويل.',
          409,
          // What the row holds, not the derived approver. A legacy row's approver comes from
          // reviewerUid by inference, and an audit-shaped field must not name a person the record
          // does not.
          { approvedByUid: reqItem.approvedByUid || null }
        );
      }

      const { wallet } = this._ensureUserSync({ uid: reqItem.uid });

      // The debt is read here, not only where the request was created: a refund can land while the
      // request waits for review, and paying earnings out to someone who owes the platform moves
      // money the wrong way. Rejecting stays allowed, because that is how a request is unwound.
      if (normalized !== 'REJECTED' && (wallet.debtCoins || 0) > 0) {
        throw new CallEngineError('PAYOUT_BLOCKED_BY_DEBT', 'لا يمكن اعتماد أو صرف طلب السحب لوجود مديونية مستردات على الحساب.', 409, {
          debtCoins: wallet.debtCoins
        });
      }

      // One bank transfer cannot be recorded against two requests: the reference is the only thing
      // tying a PAID row to money that actually left the bank.
      if (normalized === 'PAID') {
        const ref = String(paymentReference || '').trim();
        const clash = Array.from(this.payoutRequests.values())
          .find((r) => r.id !== requestId && r.status === 'PAID' && String(r.paymentReference || '').trim() === ref);
        if (clash) {
          throw new CallEngineError('PAYMENT_REFERENCE_ALREADY_USED', 'رقم المرجع التحويلي مسجل على طلب سحب آخر', 409, {
            requestId: clash.id
          });
        }
      }

      if (normalized === 'REJECTED') {
        wallet.reservedPayoutCoins = Math.max(0, wallet.reservedPayoutCoins - reqItem.amountCoins);
        // The draw came out of the withdrawable subsets, so the restore goes back there: a rejection
        // must not launder non-withdrawable earnings into a payable balance.
        //
        // What comes back is what the request still holds, not the split it was created with: a
        // refund clawback shrinks amountCoins and leaves fromSubAgentsCoins/fromHostCoins at their
        // original figures, so restoring the original split hands the host back the coins the
        // platform already paid a buyer. Sub-agents first, the order creation draws in.
        const held = Number(reqItem.amountCoins) || 0;
        const backToSubAgents = Math.min(Number(reqItem.fromSubAgentsCoins) || 0, held);
        const backToHost = held - backToSubAgents;
        wallet.subAgentsEarningsCoins += backToSubAgents;
        wallet.subAgentsEarningsWithdrawableCoins += backToSubAgents;
        wallet.hostEarningsCoins += backToHost;
        wallet.hostEarningsWithdrawableCoins += backToHost;
        wallet.updatedAtMs = nowMs;

        if (backToSubAgents > 0) {
          this._appendLedgerSync({
            uid: reqItem.uid,
            entryType: 'WITHDRAWAL_REFUND',
            bucket: 'AGENCY_EARNINGS',
            delta: backToSubAgents,
            balanceAfter: wallet.subAgentsEarningsCoins,
            idempotencyKey: `payout_refund_ag_${requestId}`,
            referenceId: requestId,
            description: `استرداد طلب سحب مرفوض إلى أرباح الوكالة (+${backToSubAgents} نقطة)`,
            metadata: { withdrawableCoins: backToSubAgents }
          });
        }
        if (backToHost > 0) {
          this._appendLedgerSync({
            uid: reqItem.uid,
            entryType: 'WITHDRAWAL_REFUND',
            bucket: 'HOST_EARNINGS',
            delta: backToHost,
            balanceAfter: wallet.hostEarningsCoins,
            idempotencyKey: `payout_refund_host_${requestId}`,
            referenceId: requestId,
            description: `استرداد طلب سحب مرفوض إلى أرباح المضيف (+${backToHost} نقطة)`,
            metadata: { withdrawableCoins: backToHost }
          });
        }
      } else if (normalized === 'PAID') {
        wallet.reservedPayoutCoins = Math.max(0, wallet.reservedPayoutCoins - reqItem.amountCoins);
        wallet.updatedAtMs = nowMs;

        this._appendLedgerSync({
          uid: reqItem.uid,
          entryType: 'WITHDRAWAL',
          bucket: 'RESERVED_PAYOUT',
          delta: -reqItem.amountCoins,
          balanceAfter: wallet.reservedPayoutCoins,
          idempotencyKey: `payout_paid_${requestId}`,
          referenceId: paymentReference || requestId,
          description: `صرف أرباح معتمد (${reqItem.amountCoins} نقطة = $${(reqItem.usdEquivalentCents / 100).toFixed(2)})`
        });
      }

      reqItem.status = normalized;
      if (normalized === 'APPROVED') reqItem.approvedByUid = reviewerUid;
      reqItem.reviewerUid = reviewerUid;
      reqItem.reviewerNote = note;
      reqItem.paymentReference = paymentReference || reqItem.paymentReference;
      reqItem.reviewedAtMs = nowMs;

      this._auditSync({
        actorUid: reviewerUid,
        action: `PAYOUT_${normalized}`,
        targetId: requestId,
        details: { uid: reqItem.uid, amountCoins: reqItem.amountCoins, note, paymentReference }
      });

      return { request: this._publicPayoutView(reqItem), wallet: { ...wallet } };
    });
  }

  /**
   * The host withdraws their own request before the money leaves. An approved request that has not
   * been paid yet is still the host's: the approval decides it may be paid, not that it will be.
   * The restore is the rejection restore, capped the same way, so a refund clawback that shrank the
   * request cannot hand the host back coins the platform already paid a buyer.
   */
  async cancelPayoutRequest({ uid, requestId }) {
    return this._withLock(() => {
      const reqItem = this.payoutRequests.get(requestId);
      // Not "forbidden": a host must not be able to probe which request ids exist.
      if (!reqItem || reqItem.uid !== uid) {
        throw new CallEngineError('PAYOUT_NOT_FOUND', 'طلب السحب غير موجود', 404);
      }
      if (reqItem.status !== 'PENDING_REVIEW' && reqItem.status !== 'APPROVED') {
        throw new CallEngineError('PAYOUT_ALREADY_FINALIZED', 'تم البت في طلب السحب هذا مسبقاً', 409);
      }
      const { wallet } = this._ensureUserSync({ uid });
      const nowMs = this.now();
      const held = Number(reqItem.amountCoins) || 0;
      // The request's figure, floored by what the wallet actually has reserved. Every state reachable
      // today keeps the two equal, but if a reservation ever fell short, crediting the request's
      // amount while debiting less would mint the difference. Restore what is there, not what is owed.
      const restore = Math.min(held, Math.max(0, Number(wallet.reservedPayoutCoins) || 0));
      const backToSubAgents = Math.min(Number(reqItem.fromSubAgentsCoins) || 0, restore);
      const backToHost = restore - backToSubAgents;

      wallet.reservedPayoutCoins = Math.max(0, wallet.reservedPayoutCoins - restore);
      wallet.subAgentsEarningsCoins += backToSubAgents;
      wallet.subAgentsEarningsWithdrawableCoins += backToSubAgents;
      wallet.hostEarningsCoins += backToHost;
      wallet.hostEarningsWithdrawableCoins += backToHost;
      wallet.updatedAtMs = nowMs;

      if (backToSubAgents > 0) {
        this._appendLedgerSync({
          uid,
          entryType: 'WITHDRAWAL_REFUND',
          bucket: 'AGENCY_EARNINGS',
          delta: backToSubAgents,
          balanceAfter: wallet.subAgentsEarningsCoins,
          idempotencyKey: `payout_cancel_ag_${requestId}`,
          referenceId: requestId,
          description: `إلغاء طلب سحب من صاحبه: عودة أرباح الوكالة (+${backToSubAgents} نقطة)`,
          metadata: { withdrawableCoins: backToSubAgents }
        });
      }
      if (backToHost > 0) {
        this._appendLedgerSync({
          uid,
          entryType: 'WITHDRAWAL_REFUND',
          bucket: 'HOST_EARNINGS',
          delta: backToHost,
          balanceAfter: wallet.hostEarningsCoins,
          idempotencyKey: `payout_cancel_host_${requestId}`,
          referenceId: requestId,
          description: `إلغاء طلب سحب من صاحبه: عودة أرباح المضيف (+${backToHost} نقطة)`,
          metadata: { withdrawableCoins: backToHost }
        });
      }

      reqItem.status = 'CANCELLED';
      reqItem.cancelledAtMs = nowMs;

      this._auditSync({
        actorUid: uid,
        action: 'PAYOUT_CANCELLED',
        targetId: requestId,
        details: { uid, amountCoins: restore }
      });

      return { request: this._publicPayoutView(reqItem), wallet: { ...wallet } };
    });
  }

  async setUserStatus({ reviewerUid, targetUid, status, reason = '' }) {
    return this._withLock(() => {
      const normalized = String(status || '').trim().toUpperCase();
      if (!VALID_USER_STATUSES.has(normalized)) {
        throw new CallEngineError('INVALID_STATUS', 'الحالة يجب أن تكون ACTIVE أو SUSPENDED أو BANNED', 400);
      }
      return this._applyUserStatusSync({ reviewerUid, targetUid, status: normalized, reason });
    });
  }

  /**
   * The one place a user's status changes. The moderation report path comes through here too, so
   * "banned" means the same thing whichever route produced it, and both routes meet the same guard:
   * a reviewer cannot act on themselves, or on an admin at or above their own authority.
   */
  _applyUserStatusSync({ reviewerUid, targetUid, status, reason = '' }) {
    {
      const { user } = this._ensureUserSync({ uid: targetUid });
      // Read, never create: a status change is not how an account is born, and the reviewer it
      // named could not have been one. The automatic report threshold is not a person, so it
      // resolves to a reviewer with no authority instead of to a row.
      const reviewer = isSystemReviewer(reviewerUid)
        ? { uid: String(reviewerUid).trim(), adminRole: 'NONE' }
        : requireUserRow(this.users, reviewerUid);
      assertCanChangeUserStatus({
        reviewerUid,
        reviewerAdminRole: reviewer.adminRole,
        targetUid,
        targetAdminRole: user.adminRole
      });
      const normalized = status;
      const nowMs = this.now();
      // An account whose status was never recorded is not ACTIVE: the audit row says unknown
      // rather than filling in the status the change is meant to be measured against.
      const prevStatus = user.status ? String(user.status).toUpperCase() : null;
      user.status = normalized;
      user.statusReason = normalized === 'ACTIVE' ? null : (String(reason || '').trim() || 'إجراء إداري');
      user.statusUpdatedAtMs = nowMs;
      user.statusUpdatedBy = reviewerUid;
      user.updatedAtMs = nowMs;

      this._auditSync({
        actorUid: reviewerUid,
        action: 'USER_STATUS_UPDATED',
        targetId: targetUid,
        // `actorKind: 'SYSTEM'` is the machine's own mark on its own row. The uid already reads as
        // one and the reason says AUTO_REPORT_THRESHOLD, but a reader who opens the trail months
        // later should not have to know the naming convention to see that no person did this.
        details: {
          previousStatus: prevStatus,
          status: normalized,
          reason: user.statusReason,
          ...(isSystemReviewer(reviewerUid) ? { actorKind: 'SYSTEM' } : {})
        }
      });

      return { user: this._publicUser(user) };
    }
  }

  async listHostApplications(status = 'PENDING', { limit = ADMIN_PAGE_DEFAULT, cursor = null } = {}) {
    return this._withLock(() => {
      const target = String(status || 'PENDING').toUpperCase();
      const rows = Array.from(this.users.values())
        .filter((u) => !u.deletedAt)
        .filter((u) => (target === 'ALL' ? u.hostStatus !== 'NONE' : u.hostStatus === target))
        .map((u) => ({ ...u }));
      return pageInMemory(rows, { limit, cursor, tsOf: (u) => u.updatedAtMs || 0, idOf: (u) => u.uid });
    });
  }

  async reviewHostApplication({ reviewerUid, targetUid, decision, hostCommissionPercent = null, reason = null }) {
    return this._withLock(() => {
      const normalized = String(decision || '').trim().toUpperCase();
      if (normalized !== 'APPROVED' && normalized !== 'REJECTED') {
        throw new CallEngineError('INVALID_DECISION', 'القرار يجب أن يكون APPROVED أو REJECTED', 400);
      }
      const { user } = this._ensureUserSync({ uid: targetUid });
      if (hostCommissionPercent !== null && hostCommissionPercent !== undefined) {
        validateCommissionPair(hostCommissionPercent, user.agentCommissionPercent, this.economyConfig.minPlatformPercent);
        user.hostCommissionPercent = Number(hostCommissionPercent);
      }
      user.isHost = normalized === 'APPROVED';
      user.hostStatus = normalized;
      user.updatedAtMs = this.now();

      this._auditSync({
        actorUid: reviewerUid,
        action: 'REVIEW_HOST_APPLICATION',
        targetId: targetUid,
        details: {
          decision: normalized,
          hostCommissionPercent: user.hostCommissionPercent,
          agencyName: user.agencyName,
          reason: reason || null
        }
      });

      return { user: this._publicUser(user) };
    });
  }

  /**
   * The one path that gives an account an admin role without a reviewer: the role the deployment's
   * configuration names for it, adopted once when the ledger has none. That is how a fresh deploy
   * gets its first admin without a reviewer to appoint one. It never raises, lowers or replaces a
   * role that already exists - changing an admin role is an admin action and is audited as one - and
   * the audit row names the source, so a first admin never appears out of nowhere.
   */
  async adoptConfiguredAdminRole({ uid, adminRole, source = 'ADMIN_ROLE_MAP' }) {
    return this._withLock(() => {
      const normalized = resolveAdminRoleSync(adminRole);
      if (normalized === 'NONE') return { adopted: false, user: null };
      const { user } = this._ensureUserSync({ uid });
      if (String(user.adminRole || 'NONE') !== 'NONE') return { adopted: false, user: this._publicUser(user) };
      // Once per account, and the audit row is the record. A role taken away later stays away:
      // restoring one is an admin action with a reviewer, not a side effect of a login.
      if (this.auditLogs.some((e) => e.action === 'ADMIN_ROLE_ADOPTED_FROM_CONFIGURATION' && e.targetId === uid)) {
        return { adopted: false, user: this._publicUser(user) };
      }
      user.adminRole = normalized;
      user.isAdmin = true;
      user.updatedAtMs = this.now();
      this._auditSync({
        actorUid: 'system_role_bootstrap',
        action: 'ADMIN_ROLE_ADOPTED_FROM_CONFIGURATION',
        targetId: uid,
        details: { role: normalized, source, note: 'configuration bootstrap, not a reviewer action' }
      });
      return { adopted: true, user: this._publicUser(user) };
    });
  }

  async adminSetUserRolesAndCommission({
    reviewerUid,
    // Required: a default here made a caller that forgot it an admin by omission.
    reviewerAdminRole,
    targetUid,
    isAgent,
    isHost,
    isAdmin,
    adminRole,
    agentCommissionPercent,
    hostCommissionPercent,
    primaryCutPercent,
    agencyName
  }) {
    return this._withLock(() => {
      const isModifyingAdminPrivileges = typeof isAdmin === 'boolean' || adminRole !== undefined;
      if (isModifyingAdminPrivileges && reviewerAdminRole !== 'SUPER_ADMIN') {
        throw new CallEngineError(
          'FORBIDDEN_SUPER_ADMIN_REQUIRED',
          'تعيين أو تعديل الأدوار الإدارية محصور بالمشرف الأعلى (SUPER_ADMIN) فقط.',
          403
        );
      }

      const target = adminTargetRow(this, targetUid); // the stored row, or the defaults a new one starts with
      // Two refusals before any write, because this store has no rollback and no route back: an
      // account that loses SUPER_ADMIN cannot be given it again through the app (the env map only
      // adopts a row that is still NONE), so the last admin and one's own demotion are refused here.
      // The platform treasury is excluded from the count: it is a system row with no sign-in, so it
      // can never be the admin that is left.
      const losesSuperAdmin = target.adminRole === 'SUPER_ADMIN'
        && ((adminRole !== undefined && String(adminRole).toUpperCase() !== 'SUPER_ADMIN') || isAdmin === false);
      if (losesSuperAdmin) {
        if (String(targetUid).trim() === String(reviewerUid).trim()) {
          throw new CallEngineError(
            'ADMIN_SELF_DEMOTION_REFUSED',
            'لا يمكنك إزالة صلاحية المشرف الأعلى عن حسابك: اطلب من مشرف أعلى آخر أن يغيّرها.',
            409
          );
        }
        const otherAdmins = [...this.users.values()].filter((u) => u
          && u.adminRole === 'SUPER_ADMIN' && u.uid !== target.uid && u.uid !== PLATFORM_TREASURY_UID).length;
        if (otherAdmins === 0) {
          throw new CallEngineError(
            'LAST_ADMIN_REFUSED',
            'لا يمكن إزالة صلاحية المشرف الأعلى عن آخر حساب يحملها: عيّن مشرفًا أعلى آخر أولًا.',
            409
          );
        }
      }
      const previous = roleAuditSnapshot(target); // before the mutations below, so the row says what changed
      // A commission, a host approval and an agency name are terms of a contract with one agency.
      // The permission says an agency manager may do agency bookkeeping; it says nothing about
      // whose book, so the book is compared here. The permission was not the control.
      const isOwnershipSensitive = agentCommissionPercent !== undefined || hostCommissionPercent !== undefined
        || primaryCutPercent !== undefined || typeof isHost === 'boolean' || agencyName !== undefined;
      if (isOwnershipSensitive && reviewerAdminRole !== 'SUPER_ADMIN') {
        const reviewer = requireUserRow(this.users, reviewerUid);
        if (!reviewer.agencyId || !target.agencyId || reviewer.agencyId !== target.agencyId) {
          throw new CallEngineError(
            'FORBIDDEN_AGENCY_SCOPE',
            'لا يمكن تعديل شروط وكالة أخرى: الحساب المستهدف ليس داخل وكالتك.',
            403,
            { reviewerAgencyId: reviewer.agencyId || null, targetAgencyId: target.agencyId || null }
          );
        }
      }
      if (agentCommissionPercent !== undefined || hostCommissionPercent !== undefined) {
        const nextHost = hostCommissionPercent !== undefined ? hostCommissionPercent : target.hostCommissionPercent;
        const nextAgent = agentCommissionPercent !== undefined ? agentCommissionPercent : target.agentCommissionPercent;
        validateCommissionPair(nextHost, nextAgent, this.economyConfig.minPlatformPercent);
      }
      // Moments one and two of the ceiling, and they run BEFORE the writes below: this store has no
      // rollback, so a check that threw after the mutation would leave the rate it refused in place.
      // The pair check above compares two rates on ONE account;
      // the split compares this account's rate with a different account's, so a rate that passes
      // there can still be clipped at split time. Both are refused here, where an admin can act.
      if (resolveAgenciesEnabled(this.env)) {
        if (agentCommissionPercent !== undefined) {
          const attributed = this._attributedHostRatesSync(targetUid);
          // With no hosts yet the economy default stands in, so a rate set before attribution cannot
          // be the one that clips later: moment three catches the pair when the host arrives.
          const maxHostRate = attributed.length > 0
            ? Math.max(...attributed)
            : this.economyConfig.hostCommissionPercent;
          const ceiling = agentRateCeiling(maxHostRate, this.economyConfig.minPlatformPercent);
          if (Number(agentCommissionPercent) > ceiling) {
            throw new CallEngineError('AGENT_RATE_EXCEEDS_HOST_CEILING',
              `نسبة الوكيل ${agentCommissionPercent}% تتجاوز الحد ${ceiling}% لمضيف بنسبة ${maxHostRate}%، فتُقتطع بلا إشعار.`,
              409, { agentCommissionPercent: Number(agentCommissionPercent), maxHostRate, ceiling });
          }
        }
        if (hostCommissionPercent !== undefined) {
          const hostMembership = this.agencyMemberships.get(targetUid);
          const agentUid = hostMembership?.parentAgentUid || '';
          if (agentUid) {
            const agentRate = this._liveAgentRateSync(agentUid);
            const ceiling = 100 - normalizeMinPlatformPercent(this.economyConfig.minPlatformPercent) - agentRate;
            if (Number(hostCommissionPercent) > ceiling) {
              throw new CallEngineError('HOST_RATE_EXCEEDS_AGENT_CEILING',
                `نسبة المضيف ${hostCommissionPercent}% مع نسبة الوكيل ${agentRate}% تتجاوز الحد ${ceiling}%، فتُقتطع عمولة الوكيل بلا إشعار.`,
                409, { hostCommissionPercent: Number(hostCommissionPercent), agentRate, ceiling });
            }
          }
        }
      }

      let nextPrimaryCut = null;
      if (primaryCutPercent !== undefined) {
        const cut = Number(primaryCutPercent);
        if (!Number.isInteger(cut) || cut < 0 || cut > MAX_PRIMARY_CUT_PERCENT) {
          throw new CallEngineError('INVALID_PRIMARY_CUT',
            `حصة الوكيل الأول يجب أن تكون بين 0% و ${MAX_PRIMARY_CUT_PERCENT}%`, 400);
        }
        nextPrimaryCut = cut;
      }
      // The role is validated before anything is written: an unknown role used to throw after
      // isHost and the commission fields had already been applied, so a refused call left the
      // account changed - the same shape as the rate that stayed applied, in the same method.
      // The bare boolean is the second refusal here, and it threw after those same writes.
      let upperRole = null;
      if (adminRole !== undefined) {
        upperRole = String(adminRole || 'NONE').trim().toUpperCase();
        if (!VALID_ADMIN_ROLES.has(upperRole)) {
          throw new CallEngineError('INVALID_ADMIN_ROLE', 'الدور الإداري غير معروف', 400);
        }
      } else if (isAdmin === true && (!target.adminRole || target.adminRole === 'NONE')) {
        // The boolean can take a role away; it cannot grant one, so an admin needs an explicit role.
        throw new CallEngineError('INVALID_ADMIN_ROLE', 'منح صلاحية إدارية يتطلب دوراً محدداً', 400);
      } if (isModifyingAdminPrivileges && String(targetUid).trim() !== PLATFORM_TREASURY_UID && !this.users.has(String(targetUid).trim())) throw new CallEngineError('USER_NOT_FOUND', 'لا يوجد حساب بهذا المعرّف.', 404); // a role change names an account that exists; it does not mint one. The treasury is the single exception: a fixed system uid whose row is created lazily and belongs to the platform, not to a person
      const { user } = this._ensureUserSync({ uid: target.uid }); // created here: every refusal above has had its chance
      if (agentCommissionPercent !== undefined) user.agentCommissionPercent = Number(agentCommissionPercent);
      if (hostCommissionPercent !== undefined) user.hostCommissionPercent = Number(hostCommissionPercent);
      if (nextPrimaryCut !== null) user.primaryCutPercent = nextPrimaryCut;
      if (typeof isAgent === 'boolean') user.isAgent = isAgent;
      if (typeof isHost === 'boolean') {
        user.isHost = isHost;
        user.hostStatus = isHost ? 'APPROVED' : 'NONE';
      }
      if (upperRole !== null) {
        if (user.adminRole !== upperRole) user.adminPermissions = null; user.adminRole = upperRole; // a role change means the preset applies
        user.isAdmin = upperRole !== 'NONE';
      } else if (typeof isAdmin === 'boolean') {
        user.isAdmin = isAdmin;
        user.adminRole = isAdmin ? user.adminRole : 'NONE'; if (!isAdmin) user.adminPermissions = null;
      }
      if (agencyName !== undefined) {
        user.agencyName = String(agencyName).trim();
      }
      user.updatedAtMs = this.now();

      if (user.isAgent && !user.agencyId) {
        const agencyId = `ag_${targetUid.slice(0, 8)}`;
        user.agencyId = agencyId;
        user.agencyName = user.agencyName || `وكالة ${user.displayName}`;
        this.agencies.set(agencyId, {
          id: agencyId,
          ownerUid: targetUid,
          name: user.agencyName,
          country: user.country,
          commissionPercent: user.agentCommissionPercent,
          status: 'ACTIVE',
          createdAtMs: this.now()
        });
      }

      // A top-level agent recruits hosts with their own code, so their code has to resolve to a
      // membership row the way a sub-agent's does. The row is theirs: no parent, role AGENT, and the
      // rate their agency earns on the hosts attributed to them. An existing row is left alone, so a
      // sub-agent who is promoted to agent keeps the row they were recruited on and its parent.
      if (user.isAgent && !this.agencyMemberships.get(targetUid)) {
        this.agencyMemberships.set(targetUid, {
          id: targetUid,
          uid: targetUid,
          name: user.displayName || '',
          country: user.country || '',
          agencyId: user.agencyId || `ag_${targetUid}`,
          parentAgentUid: null,
          commissionPercent: user.agentCommissionPercent ?? null,
          role: 'AGENT',
          hostsCount: null,
          monthlyRevenueCoins: null,
          agentCommissionEarned: null,
          status: 'قيد التفعيل'
        });
      }

      this._auditSync({
        actorUid: reviewerUid,
        action: 'ADMIN_UPDATE_USER_ROLES',
        targetId: targetUid,
        details: {
          previous, isAgent: user.isAgent,
          isHost: user.isHost,
          isAdmin: user.isAdmin,
          adminRole: user.adminRole,
          agentCommissionPercent: user.agentCommissionPercent,
          hostCommissionPercent: user.hostCommissionPercent,
          agencyName: user.agencyName
        }
      });

      return this._publicUser(user);
    });
  }

  /**
   * What one sub-agent has actually earned its agency this month.
   *
   * Both figures come from hosts attributed to that sub-agent through `users.subAgentUid` and from
   * the ledger entries those hosts produced since the start of the current month, times the
   * commission rate captured on the membership when the sub-agent was recruited. When nothing is
   * attributed the figures are null, not zero: a card that says "+0 commission" is a claim, and
   * there is no number behind it.
   */
  _subAgentFiguresSync(membership) {
    const nowDate = new Date(this.now());
    const monthStartMs = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), 1);
    // Attribution is the membership row, not `users.subAgentUid`: that field is a cache written from
    // the row, and a dashboard that read the cache while the split read the table could show one
    // agent's revenue and pay another.
    const attributed = Array.from(this.users.values())
      .filter((u) => this.agencyMemberships.get(u.uid)?.parentAgentUid === membership.uid);
    const rawRate = membership.commissionPercent ?? membership.commission_percent;
    // A membership with no rate has no commission figure. 0 is a number somebody could act on.
    const frozenRate = rawRate === null || rawRate === undefined || rawRate === '' ? null : Number(rawRate);
    // The rate the card shows is the rate the split pays. With the flag on and a primary above this
    // agent, the split pays the primary's live rate (see sendGiftAtomic), so the frozen copy on the
    // membership row would label a payment the ledger did not make: a rate change after attribution
    // moved the money and left the label behind.
    const livePaidRate = resolveAgenciesEnabled(this.env) && membership.parentAgentUid
      ? this._liveAgentRateSync(membership.uid)
      : null;
    const rate = livePaidRate !== null && Number.isFinite(livePaidRate) ? livePaidRate : frozenRate;
    // What the agent was actually credited, not what the rate would have paid on this month's
    // revenue: the rate can change mid-month, a sale can be refunded, and a commission is skipped
    // when the agent's account is gone. A dashboard that multiplied the current rate by the month's
    // revenue showed an agent a number the ledger never paid them.
    //
    // This figure is read from the ledger and from nothing else, so it survives the roster: a host
    // that moves to another agent leaves its commission entries behind, and those entries are still
    // money this agent was paid. Computing it after the roster check made the card answer "no hosts"
    // by also answering "no commission", which hid a paid figure on the one screen an owner
    // reconciles the agency with.
    let credited = 0;
    let creditedCount = 0;
    for (const e of this.ledger) {
      if (e.uid !== membership.uid || e.entryType !== 'AGENT_COMMISSION') continue;
      if (e.createdAtMs < monthStartMs) continue;
      credited += Number(e.delta) || 0;
      creditedCount += 1;
    }
    const agentCommissionEarned = creditedCount > 0 ? credited : null;
    // The revenue base is the current roster, and there is no attribution history to read instead:
    // a membership row carries one parent and no `from` date, so a host that moves mid-month takes
    // its whole month with it. Recording the base on each commission entry is the fix, and it
    // belongs with the attribution change that rewrites the split rather than here.
    if (attributed.length === 0) {
      return { ...membership, commissionPercent: rate, hostsCount: null, monthlyRevenueCoins: null, agentCommissionEarned };
    }
    const hostUids = new Set(attributed.map((u) => u.uid));
    let revenue = 0;
    for (const e of this.ledger) {
      // A refunded withdrawal puts earnings back into the bucket as a positive entry. It is the same
      // money that was already counted, so counting it again would pay commission on it twice.
      if (hostUids.has(e.uid) && e.delta > 0 && e.createdAtMs >= monthStartMs &&
          e.entryType !== 'WITHDRAWAL_REFUND' &&
          (e.bucket === 'HOST_EARNINGS' || e.bucket === 'AGENCY_EARNINGS')) revenue += e.delta;
    }
    return {
      ...membership,
      commissionPercent: rate,
      hostsCount: attributed.length,
      monthlyRevenueCoins: revenue,
      agentCommissionEarned
    };
  }

  async getAgencyDashboard(uid) {
    return this._withLock(() => {
      const { user, wallet } = this._ensureUserSync({ uid });
      const subAgents = Array.from(this.agencyMemberships.values())
        // A host attributed to a sub-agent carries a row in the same table. The agency's list is its
        // sub-agents; a host that appeared here would be a colleague it could re-price.
        .filter((m) => m.parentAgentUid === uid && !['HOST', 'AGENT'].includes(m.role))
        // A row this server minted is an attribution record, and the card says so: it has no account
        // behind it, so nothing on the screen may offer to sign in, notify or pay it.
        .map((m) => ({ ...this._subAgentFiguresSync(m), legacyMinted: isLegacyMintedUid(m.uid) }));
      const payouts = Array.from(this.payoutRequests.values())
        .filter((r) => r.uid === uid)
        .sort((a, b) => b.createdAtMs - a.createdAtMs)
        .map((r) => this._publicPayoutView(r));
      return {
        user: this._publicUser(user),
        wallet: { ...wallet },
        subAgents,
        // The hosts this account recruited itself, which the card list above never shows: it is the
        // list of sub-agents, and a host attributed straight to the caller is not one. An agent whose
        // whole book is its own hosts therefore saw an empty dashboard while the ledger paid it every
        // gift those hosts received, so the same figures are answered for the caller too.
        ownHosts: (({ hostsCount, monthlyRevenueCoins, agentCommissionEarned }) => ({ hostsCount, monthlyRevenueCoins, agentCommissionEarned }))(
          this._subAgentFiguresSync({ uid, commissionPercent: null })
        ),
        // The offers still standing, so the primary's screen shows what it is waiting on without a
        // second request. Expiry is applied here too, on the read that notices it.
        invites: Array.from(this.agencyInvites.values())
          .filter((i) => i.inviterUid === uid)
          .map((i) => this._expireInviteIfStaleSync(i))
          .sort((a, b) => b.createdAtMs - a.createdAtMs)
          .map(publicAgencyInvite),
        payouts
      };
    });
  }

  /**
   * DEPRECATED: the mint path this defect was about.
   *
   * It creates a uid nothing can sign in as, so the account it attributes commission to can never set
   * a payout destination, withdraw, be notified, or have agreed to anything. No route calls it any
   * more: `POST /api/agency/sub-agents` creates an invite, and the invite is accepted by a real
   * account. It is kept only because the split fixtures build their attribution through it, and the
   * rows it writes are marked legacy so nothing downstream treats one as an account.
   *
   * Every new sub-agent comes from `createSubAgentInvite` + `acceptSubAgentInvite`.
   */
  async recruitSubAgent({ agentUid, subAgentName, country = '', subAgentUid = null }) {
    return this._withLock(() => {
      const { user } = this._ensureUserSync({ uid: agentUid });
      if (!user.isAgent && resolveAdminRoleSync(user.adminRole) === 'NONE') {
        throw new CallEngineError('AGENT_REQUIRED', 'هذه الميزة مخصصة للوكلاء المعتمدين فقط', 403);
      }
      if (!subAgentName || !String(subAgentName).trim()) {
        throw new CallEngineError('INVALID_NAME', 'اسم الوكيل الفرعي مطلوب', 400);
      }
      const targetUid = subAgentUid || `sub_${crypto.randomUUID().slice(0, 10)}`;
      // A sub-agent is an identity this agency creates. Naming an existing account would adopt that
      // person - the membership carries the parent agent and the commission split - so a uid that
      // already belongs to somebody is refused instead of overwritten. Attaching an existing host
      // to an agency is assignHostToSubAgent's job, and that route checks who owns the agency.
      if (subAgentUid && (this.users.has(String(targetUid)) || this.agencyMemberships.has(String(targetUid)))) {
        throw new CallEngineError('SUB_AGENT_UID_TAKEN', 'هذا المعرف يخص حساباً قائماً ولا يمكن توظيفه كوكيل فرعي', 409);
      }
      // A sub-agent is an account, not just a row: the Postgres store has always inserted a users
      // row here, and the gift split only pays an agent whose user row exists. Without it the
      // membership named a parent the split could not find, and the commission was silently 0.
      this._ensureUserSync({ uid: targetUid, displayName: String(subAgentName).trim() });
      const membership = {
        id: targetUid,
        uid: targetUid,
        name: String(subAgentName).trim(),
        country: String(country || '').trim(),
        agencyId: user.agencyId || `ag_${agentUid}`,
        parentAgentUid: agentUid,
        commissionPercent: user.agentCommissionPercent || 20,
        role: 'SUB_AGENT',
        // Written down at the source, not derived later by whoever reads the row: a uid this store
        // minted is an attribution record, never an account.
        legacyMinted: isLegacyMintedUid(targetUid),
        hostsCount: null,
        monthlyRevenueCoins: null,
        agentCommissionEarned: null,
        status: 'قيد التفعيل'
      };
      this.agencyMemberships.set(targetUid, membership);
      user.subAgentsCount = Array.from(this.agencyMemberships.values())
        .filter((m) => m.parentAgentUid === agentUid && !['HOST', 'AGENT'].includes(m.role)).length;
      return { membership: { ...membership }, subAgentsCount: user.subAgentsCount };
    });
  }

  // -------------------------------------------------------------------------------------------
  // Agency invites (migration 051)
  //
  // The shape is the same in both stores: an offer row with a state, decided by the invitee in an
  // account they can sign in to, and a membership written at accept time. Nothing here mints a uid.
  // -------------------------------------------------------------------------------------------

  /** The rate ceiling this primary's own subtree sets, from the same walk the admin path uses. */
  _agentRateCeilingForPrimarySync(primaryUid) {
    const rates = this._attributedHostRatesSync(primaryUid);
    const maxHostRate = rates.length > 0
      ? Math.max(...rates)
      : this.economyConfig.hostCommissionPercent;
    return { maxHostRate, ceiling: agentRateCeiling(maxHostRate, this.economyConfig.minPlatformPercent) };
  }

  /**
   * An invite past its expiry is expired, not pending.
   *
   * The transition is written here, on the read that noticed it, because there is no scheduler and an
   * accept path that only compared timestamps would leave a row that says PENDING for ever while
   * refusing every attempt to use it. Expiry is a decision the row records, so the inviter's list and
   * the invitee's list answer the same thing as the accept route.
   */
  _expireInviteIfStaleSync(invite) {
    if (invite.state === 'PENDING' && invite.expiresAtMs <= this.now()) {
      invite.state = 'EXPIRED';
      invite.decidedAtMs = this.now();
      this._auditSync({
        actorUid: 'system',
        action: 'AGENCY_INVITE_EXPIRED',
        targetId: invite.id,
        details: { inviterUid: invite.inviterUid, expiresAtMs: invite.expiresAtMs }
      });
    }
    return invite;
  }

  _openInvitesSync(inviterUid) {
    return Array.from(this.agencyInvites.values())
      .map((i) => this._expireInviteIfStaleSync(i))
      .filter((i) => i.inviterUid === inviterUid && i.state === 'PENDING');
  }

  /**
   * Offer a real account a place under this agency. No uid is created, and no user row: the person is
   * not a user yet, and the only thing stored about them is the contact the offer has to reach.
   */
  async createSubAgentInvite({ agentUid, inviteePhone = '', inviteeEmail = '', commissionPercent = null }) {
    return this._withLock(() => {
      const { user } = this._ensureUserSync({ uid: agentUid });
      if (!user.isAgent && resolveAdminRoleSync(user.adminRole) === 'NONE') {
        throw new CallEngineError('AGENT_REQUIRED', 'هذه الميزة مخصصة للوكلاء المعتمدين فقط', 403);
      }
      const contact = normalizeInviteContact({ inviteePhone, inviteeEmail });
      const rate = normalizeInviteRate(
        commissionPercent === null || commissionPercent === undefined ? user.agentCommissionPercent : commissionPercent
      );
      // The rate is a money term of this agency's book, so the ceiling is this agency's, checked
      // where the offer is made rather than discovered at accept time.
      const { maxHostRate, ceiling } = this._agentRateCeilingForPrimarySync(agentUid);
      if (rate > ceiling) {
        throw new CallEngineError('AGENT_RATE_EXCEEDS_HOST_CEILING',
          `نسبة الوكيل ${rate}% تتجاوز الحد ${ceiling}% لمضيف بنسبة ${maxHostRate}%، فتُقتطع بلا إشعار.`,
          409, { agentCommissionPercent: rate, maxHostRate, ceiling });
      }
      const selfPhone = normalizeInvitePhone(user.phoneNumber);
      const selfEmail = normalizeInviteEmail(user.email);
      if ((contact.phone && contact.phone === selfPhone) || (contact.email && contact.email === selfEmail)) {
        throw new CallEngineError('SUB_AGENT_SELF_INVITE', 'لا يمكنك دعوة حسابك إلى وكالتك', 400);
      }
      const open = this._openInvitesSync(agentUid);
      const duplicate = open.some((i) =>
        (contact.phone && i.inviteePhone === contact.phone) || (contact.email && i.inviteeEmail === contact.email));
      if (duplicate) {
        throw new CallEngineError('SUB_AGENT_INVITE_DUPLICATE', 'هناك دعوة معلّقة لهذا الشخص بالفعل', 409);
      }
      if (open.length >= MAX_OPEN_AGENCY_INVITES) {
        throw new CallEngineError('SUB_AGENT_INVITE_LIMIT',
          `لا يمكن أن يكون لديك أكثر من ${MAX_OPEN_AGENCY_INVITES} دعوة معلّقة في وقت واحد`, 429,
          { limit: MAX_OPEN_AGENCY_INVITES });
      }
      const agencyId = user.agencyId || `ag_${agentUid}`;
      // The agency row the membership will point at exists before the offer does, so accepting it
      // cannot fail on a missing agency.
      if (!this.agencies.has(agencyId)) {
        this.agencies.set(agencyId, {
          id: agencyId,
          ownerUid: agentUid,
          name: user.agencyName || `وكالة ${user.displayName}`,
          country: user.country || '',
          commissionPercent: user.agentCommissionPercent || 20,
          status: 'ACTIVE'
        });
      }
      const nowMs = this.now();
      const invite = {
        id: `agin_${crypto.randomUUID()}`,
        agencyId,
        inviterUid: agentUid,
        inviteePhone: contact.phone,
        inviteeEmail: contact.email,
        commissionPercent: rate,
        state: 'PENDING',
        createdAtMs: nowMs,
        expiresAtMs: nowMs + resolveAgencyInviteTtlMs(this.env),
        decidedAtMs: null,
        acceptedUid: null
      };
      this.agencyInvites.set(invite.id, invite);
      this._auditSync({
        actorUid: agentUid,
        action: 'SUB_AGENT_INVITED',
        targetId: invite.id,
        // The contact is not copied into the audit row: it is the one piece of somebody else's
        // personal data this flow holds, and a second copy in a log is a second place to delete it.
        details: { agencyId, commissionPercent: rate, expiresAtMs: invite.expiresAtMs }
      });
      return { invite: publicAgencyInvite(invite), openInvitesCount: open.length + 1 };
    });
  }

  /** The invites this account has sent, newest first. The primary's view of their pending offers. */
  async listSubAgentInvites({ agentUid }) {
    return this._withLock(() => {
      const invites = Array.from(this.agencyInvites.values())
        .filter((i) => i.inviterUid === agentUid)
        .map((i) => this._expireInviteIfStaleSync(i))
        .sort((a, b) => b.createdAtMs - a.createdAtMs)
        .map(publicAgencyInvite);
      return { invites, pendingCount: invites.filter((i) => i.state === 'PENDING').length };
    });
  }

  /**
   * The invites addressed to this account, which is what the invitee's screen lists.
   *
   * Matched on a contact the account has verified. An invite sent to a number the account has not
   * proved it owns is not shown, because showing it is the same claim the accept route refuses.
   */
  async listMySubAgentInvites({ uid }) {
    return this._withLock(() => {
      const user = this.users.get(uid);
      if (!user || user.deletedAt) return { invites: [] };
      const ownPhone = user.phoneVerified ? normalizeInvitePhone(user.phoneNumber) : '';
      const ownEmail = user.emailVerified ? normalizeInviteEmail(user.email) : '';
      if (!ownPhone && !ownEmail) return { invites: [] };
      const invites = Array.from(this.agencyInvites.values())
        .map((i) => this._expireInviteIfStaleSync(i))
        .filter((i) => i.state === 'PENDING')
        .filter((i) => (ownPhone && i.inviteePhone === ownPhone) || (ownEmail && i.inviteeEmail === ownEmail))
        .sort((a, b) => b.createdAtMs - a.createdAtMs)
        .map((i) => ({
          ...publicAgencyInvite(i),
          // Who is asking. The invitee has to be able to tell an agency they know from one they do
          // not before they bind their earnings to it.
          invitingAgencyName: this.agencies.get(i.agencyId)?.name || '',
          inviterName: this.users.get(i.inviterUid)?.displayName || ''
        }));
      return { invites };
    });
  }

  /**
   * The account that has proved it holds this contact, or null.
   *
   * Delivery needs the one thing an invite cannot know: whether the person it is addressed to already
   * has an account. The answer is a uid and nothing else - no name, no count, no state - so nothing
   * about that account reaches the inviter beyond whether a notification was sent.
   *
   * Only a verified contact matches. An invite addressed to a number somebody typed into a profile
   * without proving it is not an invite to that account, which is the same rule the accept route and
   * the invitee's own list apply.
   */
  async findVerifiedAccountByContact({ phone = '', email = '' } = {}) {
    return this._withLock(() => this._findVerifiedAccountByContactSync({ phone, email }));
  }

  _findVerifiedAccountByContactSync({ phone = '', email = '' } = {}) {
    const targetPhone = normalizeInvitePhone(phone);
    const targetEmail = normalizeInviteEmail(email);
    if (!targetPhone && !targetEmail) return null;
    for (const user of this.users.values()) {
      if (!user || user.deletedAt) continue;
      const ownPhone = user.phoneVerified ? normalizeInvitePhone(user.phoneNumber) : '';
      const ownEmail = user.emailVerified ? normalizeInviteEmail(user.email) : '';
      if ((targetPhone && ownPhone === targetPhone) || (targetEmail && ownEmail === targetEmail)) {
        return { uid: user.uid };
      }
    }
    return null;
  }

  /**
   * The digest kept after an invite's contact is erased.
   *
   * Of the contact, not of the row: two offers to the same person produce the same digest, which is
   * what makes it useful in a dispute about who an offer went to and useless as a contact list. The
   * domain prefix keeps a phone digest from ever equalling an email digest.
   */
  _inviteContactFingerprintSync(phone, email) {
    const value = phone ? `phone:${normalizeInvitePhone(phone)}` : `email:${normalizeInviteEmail(email)}`;
    return crypto.createHash('sha256').update(value).digest('hex');
  }

  /** Erase one invite's contact, keeping the row, its state and a digest of what the contact was. */
  _clearInviteContactSync(invite) {
    if (!invite || invite.contactClearedAtMs) return false;
    invite.inviteeContactHash = this._inviteContactFingerprintSync(invite.inviteePhone, invite.inviteeEmail);
    invite.inviteePhone = '';
    invite.inviteeEmail = '';
    invite.contactClearedAtMs = this.now();
    return true;
  }

  /**
   * Erase the contact on every invite that has stopped needing one.
   *
   * A decided invite whose decision is older than the window, and nothing else. An undecided invite
   * past its expiry is expired first, because expiry is a decision the row records and the window
   * runs from the decision - otherwise an offer nobody answered would keep a stranger's contact for
   * ever, which is the case this exists for.
   */
  async clearDecidedInviteContacts({ olderThanMs = 0 } = {}) {
    return this._withLock(() => {
      let cleared = 0;
      for (const invite of this.agencyInvites.values()) {
        this._expireInviteIfStaleSync(invite);
        if (invite.state === 'PENDING') continue;
        if (Number(invite.decidedAtMs || 0) > Number(olderThanMs || 0)) continue;
        if (this._clearInviteContactSync(invite)) cleared += 1;
      }
      return { cleared };
    });
  }

  /**
   * An account is being deleted: every contact this account is on either side of goes now.
   *
   * Both sides, because the contact is somebody else's personal data whichever end of the offer it
   * sits on: the offers this account sent, and the offers addressed to it. A standing offer cannot
   * survive its own addressee or its sender, so it is withdrawn first - that is the deletion deciding
   * it, not the flow - and then its contact is erased, which the row's own rule allows only once it
   * is decided.
   */
  _clearInviteContactsForDeletedAccountSync({ uid, phone = '', email = '' }) {
    const ownPhone = normalizeInvitePhone(phone);
    const ownEmail = normalizeInviteEmail(email);
    let cleared = 0;
    for (const invite of this.agencyInvites.values()) {
      const addressed = (ownPhone && normalizeInvitePhone(invite.inviteePhone) === ownPhone)
        || (ownEmail && normalizeInviteEmail(invite.inviteeEmail) === ownEmail);
      if (invite.inviterUid !== uid && !addressed) continue;
      if (invite.state === 'PENDING') {
        invite.state = 'CANCELLED';
        invite.decidedAtMs = this.now();
      }
      if (this._clearInviteContactSync(invite)) cleared += 1;
    }
    return cleared;
  }

  /**
   * Accept an offer: this is the only place a sub-agent membership is written for a real account.
   *
   * The checks are the ones the offer cannot make for itself: that the account is the one the offer
   * was addressed to, that it is not already somebody's, that it is an adult (the same gate every
   * earning account passes), and that the rate offered is still inside this agency's ceiling.
   */
  async acceptSubAgentInvite({ inviteId, uid }) {
    return this._withLock(() => {
      const invite = this.agencyInvites.get(String(inviteId || ''));
      if (!invite) {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_FOUND', 'الدعوة غير موجودة', 404);
      }
      this._expireInviteIfStaleSync(invite);
      if (invite.state === 'EXPIRED') {
        throw new CallEngineError('SUB_AGENT_INVITE_EXPIRED', 'انتهت صلاحية هذه الدعوة، اطلب دعوة جديدة', 410,
          { expiresAtMs: invite.expiresAtMs });
      }
      if (invite.state !== 'PENDING') {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_PENDING', 'لم تعد هذه الدعوة قابلة للقبول', 409,
          { state: invite.state });
      }
      const user = this.users.get(uid);
      if (!user || user.deletedAt) {
        throw new CallEngineError('USER_NOT_FOUND', 'الحساب غير موجود', 404);
      }
      // A minted uid is an attribution record, not an account: it cannot be the thing that accepts.
      // Checked before the age gate, because "this is not an account" is the true reason and an
      // age refusal would send the reader looking at the wrong thing.
      if (isLegacyMintedUid(uid)) {
        throw new CallEngineError('SUB_AGENT_LEGACY_NOT_AN_ACCOUNT',
          'هذا المعرّف سجل إسناد قديم ولا يمثل حساباً', 409);
      }
      // Anyone who earns passes this gate, and it is the predicate assertUserCanOperate applies -
      // not a second standard written for sub-agents.
      assertAdultVerified(user);
      const ownPhone = user.phoneVerified ? normalizeInvitePhone(user.phoneNumber) : '';
      const ownEmail = user.emailVerified ? normalizeInviteEmail(user.email) : '';
      const addressed = (invite.inviteePhone && invite.inviteePhone === ownPhone)
        || (invite.inviteeEmail && invite.inviteeEmail === ownEmail);
      if (!addressed) {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_ADDRESSED',
          'هذه الدعوة ليست لحسابك، أو لم توثّق الرقم أو البريد الذي أُرسلت إليه', 403);
      }
      if (invite.inviterUid === uid) {
        throw new CallEngineError('SUB_AGENT_SELF_INVITE', 'لا يمكنك دعوة حسابك إلى وكالتك', 400);
      }
      const existing = this.agencyMemberships.get(uid);
      if (existing) {
        if (existing.parentAgentUid) {
          throw new CallEngineError('SUB_AGENT_ALREADY_PARENTED',
            'هذا الحساب تابع لوكيل بالفعل، ولا يمكن نقله بدعوة', 409,
            { parentAgentUid: existing.parentAgentUid });
        }
        throw new CallEngineError('SUB_AGENT_ALREADY_AN_AGENT',
          'هذا الحساب وكيل بنفسه، ولا يمكن أن يصبح وكيلاً فرعياً', 409, { role: existing.role || null });
      }
      // The ceiling can move between the offer and the acceptance (a host rate changes, the platform
      // floor changes). Paying the offered rate would clip it silently, so the accept is refused
      // instead and the primary re-offers at a rate the split will actually pay.
      const { maxHostRate, ceiling } = this._agentRateCeilingForPrimarySync(invite.inviterUid);
      if (invite.commissionPercent > ceiling) {
        throw new CallEngineError('SUB_AGENT_INVITE_RATE_TOO_HIGH',
          `النسبة المعروضة ${invite.commissionPercent}% تجاوزت الحد ${ceiling}% لمضيف بنسبة ${maxHostRate}%`, 409,
          { commissionPercent: invite.commissionPercent, maxHostRate, ceiling });
      }
      const membership = {
        id: uid,
        uid,
        name: user.displayName || '',
        country: user.country || '',
        agencyId: invite.agencyId,
        parentAgentUid: invite.inviterUid,
        commissionPercent: invite.commissionPercent,
        role: 'SUB_AGENT',
        legacyMinted: false,
        hostsCount: null,
        monthlyRevenueCoins: null,
        agentCommissionEarned: null,
        status: 'نشط',
        joinedAtMs: this.now()
      };
      this.agencyMemberships.set(uid, membership);
      invite.state = 'ACCEPTED';
      invite.decidedAtMs = this.now();
      invite.acceptedUid = uid;
      this._auditSync({
        actorUid: uid,
        action: 'SUB_AGENT_INVITE_ACCEPTED',
        targetId: invite.id,
        details: { inviterUid: invite.inviterUid, agencyId: invite.agencyId, commissionPercent: invite.commissionPercent }
      });
      const inviter = this.users.get(invite.inviterUid);
      if (inviter) {
        inviter.subAgentsCount = Array.from(this.agencyMemberships.values())
          .filter((m) => m.parentAgentUid === invite.inviterUid && !['HOST', 'AGENT'].includes(m.role)).length;
      }
      return { invite: publicAgencyInvite(invite), membership: this._subAgentFiguresSync(membership) };
    });
  }

  /** Refuse an offer. Only the account it was addressed to may, and only while it stands. */
  async declineSubAgentInvite({ inviteId, uid }) {
    return this._withLock(() => {
      const invite = this.agencyInvites.get(String(inviteId || ''));
      if (!invite) {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_FOUND', 'الدعوة غير موجودة', 404);
      }
      this._expireInviteIfStaleSync(invite);
      if (invite.state === 'EXPIRED') {
        throw new CallEngineError('SUB_AGENT_INVITE_EXPIRED', 'انتهت صلاحية هذه الدعوة', 410);
      }
      if (invite.state !== 'PENDING') {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_PENDING', 'لم تعد هذه الدعوة قابلة للرفض', 409,
          { state: invite.state });
      }
      const user = this.users.get(uid);
      if (!user || user.deletedAt) {
        throw new CallEngineError('USER_NOT_FOUND', 'الحساب غير موجود', 404);
      }
      const ownPhone = user.phoneVerified ? normalizeInvitePhone(user.phoneNumber) : '';
      const ownEmail = user.emailVerified ? normalizeInviteEmail(user.email) : '';
      const addressed = (invite.inviteePhone && invite.inviteePhone === ownPhone)
        || (invite.inviteeEmail && invite.inviteeEmail === ownEmail);
      if (!addressed) {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_ADDRESSED', 'هذه الدعوة ليست لحسابك', 403);
      }
      invite.state = 'DECLINED';
      invite.decidedAtMs = this.now();
      this._auditSync({ actorUid: uid, action: 'SUB_AGENT_INVITE_DECLINED', targetId: invite.id, details: { inviterUid: invite.inviterUid } });
      return { invite: publicAgencyInvite(invite) };
    });
  }

  /** Withdraw an offer. The agency that made it, or a platform admin. */
  async cancelSubAgentInvite({ inviteId, actorUid, isAdmin = false }) {
    return this._withLock(() => {
      const invite = this.agencyInvites.get(String(inviteId || ''));
      if (!invite) {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_FOUND', 'الدعوة غير موجودة', 404);
      }
      if (!isAdmin && invite.inviterUid !== actorUid) {
        throw new CallEngineError('NOT_AGENCY_OWNER', 'سحب الدعوة متاح للوكيل الذي أرسلها أو الإدارة فقط', 403);
      }
      this._expireInviteIfStaleSync(invite);
      if (invite.state !== 'PENDING') {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_PENDING', 'لم تعد هذه الدعوة قابلة للسحب', 409,
          { state: invite.state });
      }
      invite.state = 'CANCELLED';
      invite.decidedAtMs = this.now();
      this._auditSync({ actorUid, action: 'SUB_AGENT_INVITE_CANCELLED', targetId: invite.id, details: { inviterUid: invite.inviterUid } });
      return { invite: publicAgencyInvite(invite) };
    });
  }

  /**
   * Set the commission rate on a sub-agent's membership.
   *
   * The rate applies to sales made from now on: each gift split credits the sub-agent's commission
   * at the rate in force when it was paid, and the dashboard reports what those entries credited
   * rather than re-applying today's rate to the month. A rate change therefore does not rewrite a
   * month that has already been paid out. Every change writes an audit row with both ends, because
   * that row is what settles a dispute about what someone was owed.
   *
   * Only the owner of the agency the sub-agent belongs to, or a platform admin, may change it.
   */
  async setSubAgentCommission({ actorUid, subAgentUid, commissionPercent, isAdmin = false }) {
    return this._withLock(() => {
      const membership = this.agencyMemberships.get(subAgentUid);
      // A host's attribution row lives in the same table, and re-pricing it is not a sub-agent
      // operation: it would let an agent change what a host's row pays them.
      if (!membership || ['HOST', 'AGENT'].includes(membership.role)) {
        throw new CallEngineError('SUB_AGENT_NOT_FOUND', 'الوكيل الفرعي غير موجود', 404);
      }
      if (!isAdmin && membership.parentAgentUid !== actorUid) {
        throw new CallEngineError('NOT_AGENCY_OWNER', 'تعديل نسبة الوكيل متاح لمالك الوكالة أو الإدارة فقط', 403);
      }
      const rate = Number(commissionPercent);
      // Whole percentages: the admin control is a slider in whole points, and a fractional rate
      // would not survive the client's integer field on the way back.
      if (!Number.isFinite(rate) || !Number.isInteger(rate) || rate < 0 || rate > 100) {
        throw new CallEngineError('INVALID_COMMISSION_RATE', 'نسبة العمولة يجب أن تكون رقماً بين 0 و100', 400);
      }
      // Null when this membership never had a rate. 0 would be a value somebody could act on, and
      // this is the row meant to settle what someone was owed.
      const raw = membership.commissionPercent ?? membership.commission_percent;
      const previous = raw === null || raw === undefined || raw === '' ? null : Number(raw);
      membership.commissionPercent = rate;
      membership.updatedAtMs = this.now();
      this._auditSync({
        actorUid,
        action: 'SUB_AGENT_COMMISSION_CHANGED',
        targetId: subAgentUid,
        // The agency is copied in: the membership can move agencies later, and this row has to keep
        // saying who was paying when the rate changed.
        details: { from: previous, to: rate, agencyId: membership.agencyId || null, ownerUid: membership.parentAgentUid || null }
      });
      return { membership: this._subAgentFiguresSync(membership), previousCommissionPercent: previous };
    });
  }

  /**
   * File a report.
   *
   * `countsTowardBan` is the caller's verdict on whether this filing may move the automatic ban
   * threshold, and it defaults to false: a caller that has not established a relationship files a
   * report that a moderator reads and that bans nobody. The route computes it (src/reportTrust.js);
   * a system report passes true. Nothing here decides it, because the store cannot see a chat or a
   * call.
   */
  async createModerationReport({ reportType, targetUserId = null, streamId = null, reporterUid, reason, details = '', chatId = null, messageId = null, lowTrust = false, countsTowardBan = false, trustEvidence = null }) {
    return this._withLock(() => {
      if (!reason) {
        throw new CallEngineError('MISSING_REASON', 'سبب البلاغ مطلوب', 400);
      }
      const nowMs = this.now();
      const priority = isChildSafetyReport({ reportType, reason }) ? 'URGENT' : 'NORMAL';
      // One open report per reporter, target and message: a second tap on the same thing must not
      // become a second queue entry for a moderator to dismiss.
      const open = Array.from(this.moderationReports.values()).find((r) =>
        r.status === 'PENDING_REVIEW' &&
        String(r.reporterUid) === String(reporterUid) &&
        String(r.targetUserId || '') === String(targetUserId || '') &&
        String(r.chatId || '') === String(chatId || '') &&
        String(r.messageId || '') === String(messageId || '') &&
        String(r.streamId || '') === String(streamId || '')
      );
      if (open) return { ...open, duplicate: true };
      // No daily cap here. The spam cap belongs to the report route, because in the store it also
      // refused the emergency stream stop and the automated moderation block: a viewer who had filed
      // twenty reports could not stop a broadcast, and a system report stopped being recorded.
      const id = `rep_${crypto.randomUUID()}`;
      const report = {
        id,
        reportType: reportType || 'USER_PROFILE',
        targetUserId,
        streamId,
        chatId,
        messageId,
        reporterUid,
        reason,
        details: details || '',
        // Triage ordering only: a report filed from an account that had already spent its ordinary
        // allowance, or whose type and reason disagree about whether it is a safety report. It is
        // recorded, never used to refuse the filing.
        lowTrust: Boolean(lowTrust),
        // Whether this row counts toward the automatic ban, and why not when it does not. Stored on
        // the row: the count reads it, and a moderator reading a flood can see what it is made of.
        countsTowardBan: Boolean(countsTowardBan),
        trustEvidence: trustEvidence ? String(trustEvidence) : null,
        status: 'PENDING_REVIEW',
        actionTaken: null,
        reviewerUid: null,
        createdAtMs: nowMs,
        reviewedAtMs: null,
        priority,
        contentHiddenAtMs: null,
        evidenceNotedAtMs: null,
        externalReportRef: null,
        externalReportedAtMs: null
      };
      this.moderationReports.set(id, report);
      // The threshold is evaluated on every filing, in the same lock as the insert, so the tenth
      // distinct report cannot race a check that ran before it. A ban here is the account plus the
      // devices it has been seen on, and the audit row says which and why. A filing that does not
      // count cannot reach the threshold, so it does not run the check at all.
      if (report.targetUserId && report.countsTowardBan) {
        const distinctReporters = this._countDistinctReportersAgainstSync(
          report.targetUserId,
          nowMs - REPORT_THRESHOLD_BAN.windowMs
        );
        if (distinctReporters >= REPORT_THRESHOLD_BAN.distinctReporters) {
          report.thresholdBan = this._applyReportThresholdBanSync(report.targetUserId, id, nowMs, distinctReporters);
        }
      }
      return { ...report };
    });
  }

  // What the report route counts before it accepts a filing. It lives on the ledger so the route
  // works the same against either store, and it is a read: nothing here refuses anything.
  async countReporterReportsToday({ reporterUid, nowMs = null } = {}) {
    const dayStartMs = startOfUtcDay(nowMs === null ? this.now() : nowMs);
    return this._withLock(() => {
      const today = Array.from(this.moderationReports.values()).filter((r) =>
        String(r.reporterUid) === String(reporterUid) && Number(r.createdAtMs || 0) >= dayStartMs
      );
      const urgent = today.filter((r) => String(r.priority || 'NORMAL') === 'URGENT').length;
      return { normal: today.length - urgent, urgent, dayStartMs };
    });
  }

  // Distinct people one account has filed a safety report about in a rolling window. The urgent lane
  // is never refused, but thirty safety reports about thirty different people in one hour is a
  // different signal from one person reporting one thing, and the queue needs to see which it is.
  /**
   * Distinct people who reported this account inside the window, not counting reports moderation
   * dismissed. A dismissed report is moderation saying the report was wrong, so counting it would let
   * a group manufacture a ban out of rejected reports.
   */
  async countDistinctReportersAgainst({ targetUid, sinceMs = 0 } = {}) {
    return this._withLock(() => this._countDistinctReportersAgainstSync(targetUid, sinceMs));
  }

  _countDistinctReportersAgainstSync(targetUid, sinceMs = 0) {
    const reporters = new Set();
    for (const r of this.moderationReports.values()) {
      if (String(r.targetUserId || '') !== String(targetUid || '')) continue;
      if (String(r.status || '') === 'DISMISSED') continue;
      // Only a filing that was allowed to count is a reporter: a report from an account that never
      // met the target is stored for a moderator and is not a vote to ban anyone.
      if (r.countsTowardBan !== true) continue;
      if (Number(r.createdAtMs || 0) < Number(sinceMs || 0)) continue;
      reporters.add(String(r.reporterUid));
    }
    return reporters.size;
  }

  /**
   * How long ago this account was created, from the ledger row. A row that does not exist is 0, which
   * reads as a brand-new account: the report is still filed, it just does not count toward a ban.
   */
  async getReporterAccountAgeMs({ uid, nowMs = null } = {}) {
    const user = this.users.get(String(uid || '').trim());
    const created = Number(user?.createdAtMs || 0);
    if (!created) return 0;
    const at = nowMs === null ? this.now() : Number(nowMs);
    return Math.max(0, at - created);
  }

  /**
   * The device an account has been seen on. There was no durable record of this before the report
   * threshold needed one, which is why "bans the device" could not be enforced: the only device
   * table was the underage lock, and an account that never submitted an age check had no device on
   * file at all.
   */
  async recordDeviceForUser({ uid, deviceId = null, atMs = null } = {}) {
    const deviceHash = hashDeviceId(deviceId);
    if (!deviceHash || !uid) return { recorded: false };
    const nowMs = atMs === null ? this.now() : Number(atMs);
    return this._withLock(() => {
      // One row per device and account, upserted on the last time it was seen: not an event log, and
      // a row per request or per day would be one. Keying by the pair is what lets a phone carry two
      // accounts without one person's ban becoming the other person's.
      this.userDevices.set(`${deviceHash}:${uid}`, { deviceHash, uid: String(uid), lastSeenAtMs: nowMs });
      return { recorded: true, deviceHash };
    });
  }

  /**
   * The ban is a mark on one account's use of one device, not a mark on the device: a phone can
   * carry several accounts, and the other people on it did nothing. So this asks about the pair.
   */
  async isDeviceBanned({ uid, deviceId = null } = {}) {
    const deviceHash = hashDeviceId(deviceId);
    if (!deviceHash || !uid) return false;
    return this._withLock(() => {
      const ban = this.deviceBans.get(`${deviceHash}:${uid}`);
      return Boolean(ban && !ban.liftedAtMs);
    });
  }

  /**
   * The threshold, applied. Reaching it bans the account and every device it has been seen on, and
   * records why in the audit trail; nothing here expires, and only a granted appeal lifts it.
   */
  async applyReportThresholdBan({ targetUid, reportId = null, atMs = null } = {}) {
    const nowMs = atMs === null ? this.now() : Number(atMs);
    return this._withLock(() => {
      const sinceMs = nowMs - REPORT_THRESHOLD_BAN.windowMs;
      const distinctReporters = this._countDistinctReportersAgainstSync(targetUid, sinceMs);
      return this._applyReportThresholdBanSync(targetUid, reportId, nowMs, distinctReporters);
    });
  }

  _applyReportThresholdBanSync(targetUid, reportId, nowMs, distinctReporters) {
    {
      if (distinctReporters < REPORT_THRESHOLD_BAN.distinctReporters) {
        return { applied: false, distinctReporters };
      }
      const { user } = this._ensureUserSync({ uid: targetUid });
      if (String(user.status || '').toUpperCase() === 'BANNED') {
        return { applied: false, distinctReporters, alreadyBanned: true };
      }
      try {
        this._applyUserStatusSync({
          reviewerUid: 'system_report_threshold',
          targetUid,
          status: 'BANNED',
          reason: 'AUTO_REPORT_THRESHOLD'
        });
      } catch (err) {
        // An account that outranks the automatic decision is not banned by it: the refusal is
        // recorded so a moderator sees the threshold was reached and by whom it had to be decided.
        this._auditSync({
          actorUid: 'system_report_threshold',
          action: 'REPORT_THRESHOLD_BAN_REFUSED',
          targetId: targetUid,
          details: { distinctReporters, windowMs: REPORT_THRESHOLD_BAN.windowMs, reportId, error: err?.code || String(err?.message || err) }
        });
        return { applied: false, distinctReporters, refused: err?.code || 'REFUSED' };
      }
      const bannedDevices = [];
      for (const rec of this.userDevices.values()) {
        if (String(rec.uid) !== String(targetUid)) continue;
        const deviceHash = rec.deviceHash;
        this.deviceBans.set(`${deviceHash}:${targetUid}`, {
          deviceHash,
          uid: String(targetUid),
          reason: 'AUTO_REPORT_THRESHOLD',
          reportId,
          bannedAtMs: nowMs,
          liftedAtMs: null,
          liftedBy: null
        });
        bannedDevices.push(deviceHash);
      }
      this._auditSync({
        actorUid: 'system_report_threshold',
        action: 'REPORT_THRESHOLD_BAN',
        targetId: targetUid,
        details: { distinctReporters, windowMs: REPORT_THRESHOLD_BAN.windowMs, reportId, devicesBanned: bannedDevices.length }
      });
      return { applied: true, distinctReporters, devicesBanned: bannedDevices.length };
    }
  }

  /** An appeal is the only way back: nothing lifts the ban on its own. */
  async fileBanAppeal({ uid, statement = '' } = {}) {
    const nowMs = this.now();
    return this._withLock(() => {
      for (const appeal of this.banAppeals.values()) {
        if (String(appeal.uid) === String(uid) && appeal.status === 'PENDING') return { ...appeal, duplicate: true };
      }
      const appeal = {
        id: `apl_${crypto.randomUUID()}`,
        uid: String(uid),
        kind: 'REPORT_THRESHOLD_BAN',
        statement: String(statement || '').slice(0, 4000),
        status: 'PENDING',
        createdAtMs: nowMs,
        decidedAtMs: null,
        decidedBy: null,
        decisionNote: null
      };
      this.banAppeals.set(appeal.id, appeal);
      this._auditSync({
        actorUid: String(uid),
        action: 'MODERATION_APPEAL_FILED',
        targetId: String(uid),
        details: { appealId: appeal.id, kind: appeal.kind }
      });
      return { ...appeal };
    });
  }

  async listBanAppeals({ status = 'PENDING' } = {}) {
    return this._withLock(() =>
      Array.from(this.banAppeals.values())
        .filter((a) => (status === 'ALL' ? true : a.status === status))
        .sort((a, b) => Number(a.createdAtMs) - Number(b.createdAtMs))
        .map((a) => ({ ...a }))
    );
  }

  async decideBanAppeal({ appealId, reviewerUid, grant, note = '' } = {}) {
    const nowMs = this.now();
    return this._withLock(() => {
      const appeal = this.banAppeals.get(appealId);
      if (!appeal) throw new CallEngineError('APPEAL_NOT_FOUND', 'الطلب غير موجود', 404);
      if (appeal.status !== 'PENDING') throw new CallEngineError('APPEAL_ALREADY_DECIDED', 'تم البت في الطلب', 409);
      appeal.status = grant ? 'GRANTED' : 'REFUSED';
      appeal.decidedAtMs = nowMs;
      appeal.decidedBy = String(reviewerUid || '');
      appeal.decisionNote = String(note || '');
      const liftedDevices = [];
      if (grant) {
        const { user } = this._ensureUserSync({ uid: appeal.uid });
        if (String(user.status || '').toUpperCase() === 'BANNED') {
          user.status = 'ACTIVE';
          user.statusReason = null;
          user.statusUpdatedAtMs = nowMs;
          user.statusUpdatedBy = String(reviewerUid || '');
          user.updatedAtMs = nowMs;
        }
        // Exactly what the threshold ban set: the marks it created for this account, and nothing
        // else. An underage lock, a suspension for another reason, or another account's mark on the
        // same phone are all left where they are.
        for (const [key, ban] of this.deviceBans) {
          if (String(ban.uid) !== String(appeal.uid)) continue;
          if (ban.liftedAtMs || ban.reason !== 'AUTO_REPORT_THRESHOLD') continue;
          ban.liftedAtMs = nowMs;
          ban.liftedBy = String(reviewerUid || '');
          liftedDevices.push(ban.deviceHash);
        }
      }
      this._auditSync({
        actorUid: String(reviewerUid || ''),
        action: grant ? 'MODERATION_APPEAL_GRANTED' : 'MODERATION_APPEAL_REFUSED',
        targetId: appeal.uid,
        details: { appealId, devicesLifted: liftedDevices.length, note: appeal.decisionNote }
      });
      return { ...appeal, devicesLifted: liftedDevices.length };
    });
  }

  async countUrgentTargetsSince({ reporterUid, sinceMs } = {}) {
    return this._withLock(() => {
      const targets = new Set();
      for (const r of this.moderationReports.values()) {
        if (String(r.reporterUid) !== String(reporterUid)) continue;
        if (String(r.priority || 'NORMAL') !== 'URGENT') continue;
        if (Number(r.createdAtMs || 0) < Number(sinceMs || 0)) continue;
        targets.add(String(r.targetUserId || ''));
      }
      return targets.size;
    });
  }

  /**
   * Flags an account because its stored media is over quota. Filed as a moderation report rather
   * than a status change: the sweep counts bytes, and only a person decides what an account that
   * uploaded a great deal of media meant by it. One open flag per account, so a sweep every few
   * hours does not bury the queue it is trying to fill.
   */
  async flagMediaQuota({ uid, objects = 0, bytes = 0, limitObjects = null, limitBytes = null, deletedObjects = 0, deletedBytes = 0, atMs = null }) {
    return this._withLock(() => {
      const targetUid = String(uid || '').trim();
      if (!targetUid) throw new CallEngineError('MISSING_UID', 'معرف الحساب مطلوب', 400);
      const open = Array.from(this.moderationReports.values()).find((r) =>
        String(r.status || '').toUpperCase() === 'PENDING_REVIEW' &&
        String(r.reportType || '').toUpperCase() === 'MEDIA_QUOTA' &&
        String(r.targetUserId || '') === targetUid
      );
      if (open) return { flagged: false, report: { ...open } };
      const id = `rep_${crypto.randomUUID()}`;
      const nowMs = atMs || this.now();
      const report = {
        id,
        reportType: 'MEDIA_QUOTA',
        targetUserId: targetUid,
        streamId: null,
        chatId: null,
        messageId: null,
        reporterUid: 'system',
        reason: 'MEDIA_QUOTA',
        details: JSON.stringify({ objects, bytes, limitObjects, limitBytes, deletedObjects, deletedBytes }),
        status: 'PENDING_REVIEW',
        actionTaken: null,
        reviewerUid: null,
        createdAtMs: nowMs,
        reviewedAtMs: null,
        priority: 'NORMAL',
        contentHiddenAtMs: null,
        evidenceNotedAtMs: null,
        externalReportRef: null,
        externalReportedAtMs: null
      };
      this.moderationReports.set(id, report);
      return { flagged: true, report: { ...report } };
    });
  }

  async listModerationReports(status = 'PENDING_REVIEW', { limit = ADMIN_PAGE_DEFAULT, cursor = null } = {}) {
    return this._withLock(() => {
      const target = String(status || '').toUpperCase();
      const rows = Array.from(this.moderationReports.values())
        .filter((r) => !target || target === 'ALL' || r.status === target)
        .map((r) => ({ ...r }));
      // Low-trust reports first: the flag exists so a moderator sees the shape of a flood before the
      // ordinary queue, and a list that ignores it makes the field decorative.
      return pageInMemory(rows, {
        limit,
        cursor,
        tsOf: (r) => r.createdAtMs,
        idOf: (r) => r.id,
        tierOf: (r) => (r.lowTrust ? 0 : 1)
      });
    });
  }

  async resolveModerationReport({ reviewerUid, reportId, status, actionTaken }) {
    return this._withLock(() => {
      const rep = this.moderationReports.get(reportId);
      if (!rep) {
        throw new CallEngineError('REPORT_NOT_FOUND', 'البلاغ غير موجود', 404);
      }
      const resolution = normalizeModerationResolution({ status, actionTaken });
      assertCanResolveReport({ reviewerUid, targetUid: rep.targetUserId, reporterUid: rep.reporterUid });
      // Refused before anything is written: a decision that could not be carried out must not be
      // recorded as one, and the report has to stay in the queue.
      assertActionAppliesToReport(rep, resolution.actionTaken);
      // The status change runs first, so a refusal leaves the report exactly as it was: a decision
      // that could not be carried out must not be recorded as one.
      if (rep.targetUserId && BAN_OR_SUSPEND_ACTIONS.has(resolution.actionTaken)) {
        // The same write the status route uses, guard included: a report ban is a ban, and it cannot
        // reach an admin the caller could not have suspended directly.
        this._applyUserStatusSync({
          reviewerUid,
          targetUid: rep.targetUserId,
          status: statusForModerationAction(resolution.actionTaken),
          reason: `بلاغ رقابي: ${rep.reason}`
        });
      }
      const nowMs = this.now();
      rep.status = resolution.status;
      rep.actionTaken = resolution.actionTaken;
      rep.reviewerUid = reviewerUid;
      rep.reviewedAtMs = nowMs;

      this._auditSync({
        actorUid: reviewerUid,
        action: 'RESOLVE_MODERATION_REPORT',
        targetId: reportId,
        details: { status: resolution.status, actionTaken: resolution.actionTaken, targetUserId: rep.targetUserId }
      });
      return { ...rep };
    });
  }

  async listSafetyCases({ limit = ADMIN_PAGE_DEFAULT, cursor = null } = {}) {
    return this._withLock(() => {
      const rows = Array.from(this.moderationReports.values()).filter((r) => r.priority === 'URGENT').map((r) => ({ ...r }));
      return pageInMemory(rows, { limit, cursor, tsOf: (r) => r.createdAtMs, idOf: (r) => r.id });
    });
  }

  async recordSafetyCaseStep({ reviewerUid, reportId, step, reference = null }) {
    return this._withLock(() => {
      if (!SAFETY_CASE_STEPS.includes(step)) throw new CallEngineError('INVALID_STEP', 'Unknown safety case step', 400);
      const rep = this.moderationReports.get(reportId);
      if (!rep || rep.priority !== 'URGENT') throw new CallEngineError('SAFETY_CASE_NOT_FOUND', 'Safety case not found', 404);
      const ref = cleanSafetyReference(reference);
      if (step === 'EXTERNAL_REPORT_FILED' && !ref) throw new CallEngineError('REFERENCE_REQUIRED', 'The report reference is required', 400);
      const nowMs = this.now();
      if (step === 'CONTENT_HIDDEN') rep.contentHiddenAtMs = nowMs;
      if (step === 'EVIDENCE_NOTED') rep.evidenceNotedAtMs = nowMs;
      if (step === 'EXTERNAL_REPORT_FILED') { rep.externalReportRef = ref; rep.externalReportedAtMs = nowMs; }
      this._auditSync({ actorUid: reviewerUid, action: 'SAFETY_CASE_STEP', targetId: reportId, details: { step } });
      return { ...rep };
    });
  }

  async getModerationDailyUsage(dayKey) {
    return this._withLock(() => {
      const usage = this.moderationDailyUsage.get(dayKey);
      return usage ? { ...usage } : { dayKey, sampleCount: 0, estimatedCostUsd: 0 };
    });
  }

  /**
   * One account's share of the daily moderation sample cap.
   *
   * The global counter answers "how much of today's budget is gone"; this one answers "how much of
   * it did this account take", which is the question that stops one account from spending all of it.
   */
  async getModerationDailyUsageForUser(dayKey, userUid) {
    return this._withLock(() => {
      const usage = this.moderationDailyUsageByUser.get(`${dayKey}:${userUid}`);
      return usage ? { ...usage } : { dayKey, userUid, sampleCount: 0, estimatedCostUsd: 0 };
    });
  }

  async createModerationSample({
    id,
    streamId = null,
    userUid,
    sampleType = 'STREAM_FRAME',
    provider = 'heuristic_local',
    status = 'CLEAN',
    riskScore = 0,
    labels = [],
    estimatedCostUsd = 0,
    actionTaken = 'NONE',
    details = '',
    dayKey = null,
    incrementUsage = true
  }) {
    return this._withLock(() => {
      const nowMs = this.now();
      const sample = {
        id: id || `mod_${crypto.randomUUID()}`,
        streamId,
        userUid,
        sampleType,
        provider,
        status,
        riskScore: Number(riskScore || 0),
        labels: Array.isArray(labels) ? [...labels] : [],
        estimatedCostUsd: Number(estimatedCostUsd || 0),
        actionTaken,
        reviewerUid: null,
        details: String(details || ''),
        createdAtMs: nowMs,
        reviewedAtMs: null
      };
      this.moderationSamples.set(sample.id, sample);

      if (incrementUsage && dayKey) {
        const prev = this.moderationDailyUsage.get(dayKey) || { dayKey, sampleCount: 0, estimatedCostUsd: 0 };
        this.moderationDailyUsage.set(dayKey, {
          dayKey,
          sampleCount: prev.sampleCount + 1,
          estimatedCostUsd: Number((prev.estimatedCostUsd + sample.estimatedCostUsd).toFixed(6))
        });
        const userKey = `${dayKey}:${userUid}`;
        const prevUser = this.moderationDailyUsageByUser.get(userKey) || {
          dayKey,
          userUid,
          sampleCount: 0,
          estimatedCostUsd: 0
        };
        this.moderationDailyUsageByUser.set(userKey, {
          dayKey,
          userUid,
          sampleCount: prevUser.sampleCount + 1,
          estimatedCostUsd: Number((prevUser.estimatedCostUsd + sample.estimatedCostUsd).toFixed(6))
        });
      }

      return { ...sample, labels: [...sample.labels] };
    });
  }

  async listModerationSamples(status = 'QUEUE', { limit = ADMIN_PAGE_DEFAULT, cursor = null } = {}) {
    return this._withLock(() => {
      const target = String(status || 'QUEUE').toUpperCase();
      const rows = Array.from(this.moderationSamples.values())
        .filter((s) => {
          if (target === 'ALL') return true;
          if (target === 'QUEUE') return s.status === 'PENDING_MANUAL_REVIEW' || s.status === 'FLAGGED' || s.status === 'BLOCKED';
          return s.status === target;
        })
        .map((s) => ({ ...s, labels: [...(s.labels || [])] }));
      return pageInMemory(rows, { limit, cursor, tsOf: (s) => s.createdAtMs, idOf: (s) => s.id });
    });
  }

  async reviewModerationSample({ reviewerUid, sampleId, decision, note = null }) {
    return this._withLock(() => {
      const norm = String(decision || '').trim().toUpperCase();
      if (norm !== 'APPROVED' && norm !== 'CONFIRMED') {
        throw new CallEngineError('INVALID_DECISION', 'القرار يجب أن يكون APPROVED أو CONFIRMED', 400);
      }
      const sample = this.moderationSamples.get(sampleId);
      if (!sample) {
        throw new CallEngineError('MODERATION_SAMPLE_NOT_FOUND', 'عينة الفحص غير موجودة', 404);
      }
      sample.status = norm === 'APPROVED' ? 'REVIEWED_APPROVED' : 'REVIEWED_CONFIRMED';
      sample.reviewerUid = reviewerUid;
      sample.reviewedAtMs = this.now();
      if (note) sample.details = `${sample.details} | ${note}`.trim();

      this._auditSync({
        actorUid: reviewerUid,
        action: 'REVIEW_MODERATION_SAMPLE',
        targetId: sampleId,
        details: { decision: norm, streamId: sample.streamId, userUid: sample.userUid, note }
      });
      return { ...sample, labels: [...(sample.labels || [])] };
    });
  }

  async blockUser({ blockerUid, blockedUid }) {
    return this._withLock(() => {
      if (!blockedUid || blockerUid === blockedUid) {
        throw new CallEngineError('INVALID_BLOCK', 'معرف المستخدم المحظور غير صالح', 400);
      }
      if (!this.blocks.has(blockerUid)) this.blocks.set(blockerUid, new Set());
      this.blocks.get(blockerUid).add(blockedUid);
      return { blockedUsers: Array.from(this.blocks.get(blockerUid)) };
    });
  }

  /** Whether either side blocked the other. Read-only: the media route asks this before signing. */
  async hasBlockBetween({ a, b }) {
    const first = String(a || '');
    const second = String(b || '');
    if (!first || !second || first === second) return false;
    return this._withLock(() => Boolean(this.blocks.get(first)?.has(second) || this.blocks.get(second)?.has(first)));
  }

  async unblockUser({ blockerUid, blockedUid }) {
    return this._withLock(() => {
      this.blocks.get(blockerUid)?.delete(blockedUid);
      return { blockedUsers: Array.from(this.blocks.get(blockerUid) || []) };
    });
  }

  async getBlockedUsers(uid) {
    return this._withLock(() => Array.from(this.blocks.get(uid) || []));
  }

  /**
   * What the account is holding at the moment it is deleted, read before the deletion runs.
   *
   * The confirmation used to say nothing about money, so a person could delete an account holding
   * coins, withdrawable earnings or a payout under review without being told any of it went with
   * them. This is a read: it never blocks the deletion and never changes a balance.
   */
  async getAccountDeletionMoneySummary({ uid }) {
    return this._withLock(() => {
      const { wallet } = this._ensureUserSync({ uid });
      const openPayouts = Array.from(this.payoutRequests.values())
        .filter((r) => r.uid === uid && (r.status === 'PENDING_REVIEW' || r.status === 'APPROVED'));
      const pendingRefunds = Array.from(this.paidMediaRefundRequests.values())
        .filter((r) => r.buyerUid === uid && r.status === 'PENDING');
      return {
        pointsBalance: Number(wallet.pointsBalance || 0),
        heldCoins: Number(wallet.heldCoins || 0),
        freeCoinsRemaining: Number(wallet.freeCoinsRemaining || 0),
        hostEarningsCoins: Number(wallet.hostEarningsCoins || 0),
        subAgentsEarningsCoins: Number(wallet.subAgentsEarningsCoins || 0),
        withdrawableEarningsCoins:
          Number(wallet.hostEarningsWithdrawableCoins || 0) + Number(wallet.subAgentsEarningsWithdrawableCoins || 0),
        reservedPayoutCoins: Number(wallet.reservedPayoutCoins || 0),
        debtCoins: Number(wallet.debtCoins || 0),
        openPayoutRequests: openPayouts.length,
        pendingRefundRequests: pendingRefunds.length
      };
    });
  }

  /**
   * The user as the rest of the system reads it.
   *
   * The memory store keeps the account as a plain object, so a deleted account used to leave here
   * with `status: 'ACTIVE'` and `deletedAt` set - the same lie the Postgres mapper told. The deleted
   * flag is the record; the status is derived from it in one place rather than written beside it,
   * so a deletion cannot leave the two disagreeing.
   */
  _publicUser(user) {
    return { ...user, status: user.deletedAt ? 'DELETED' : (user.status || 'ACTIVE') };
  }

  async deleteUserAccount({ uid }) {
    return this._withLock(() => {
      const user = this.users.get(uid);
      // Read before the row is anonymised: after this the account no longer knows which contact it
      // held, and the invites addressed to it are the ones that have to be erased.
      this._clearInviteContactsForDeletedAccountSync({
        uid,
        phone: user?.phoneVerified ? user.phoneNumber : '',
        email: user?.emailVerified ? user.email : ''
      });
      if (user) {
        user.deletedAt = this.now();
        user.displayName = 'حساب محذوف';
        user.email = '';
        user.dob = null;
        user.bio = '';
        user.photoUrl = null;
        // The phone number is how a person is identified; a deleted account must not keep it.
        user.phoneNumber = '';
        user.gender = '';
        user.country = '';
        user.countryCode = '';
        user.updatedAtMs = this.now();
      }
      this.ageVerifications.delete(uid);
      this.blocks.delete(uid);
      for (const blockedSet of this.blocks.values()) {
        blockedSet.delete(uid);
      }
      this._auditSync({ actorUid: uid, action: 'ACCOUNT_DELETED', targetId: uid });
      return { deleted: true, uid };
    });
  }

  /** Records what the account-deletion content cleanup did, after the account row is gone. */
  async recordAccountDeletionCleanup({ uid, details = {} }) {
    this._auditSync({ actorUid: 'system', action: 'ACCOUNT_CONTENT_CLEANUP', targetId: uid, details });
    return { ok: true };
  }

  async getAuditLogs({ actorUid = null, action = null, targetId = null, limit = 100 } = {}) {
    return this._withLock(() => {
      const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
      return this.auditLogs
        .filter((log) => (!actorUid || log.actorUid === actorUid))
        .filter((log) => (!action || log.action === action))
        .filter((log) => (!targetId || log.targetId === targetId))
        .slice(0, safeLimit)
        .map((log) => ({ ...log, details: { ...(log.details || {}) } }));
    });
  }

  /**
   * A paid image was removed by moderation: every buyer who paid for it gets the coins back.
   * The seller pays first (out of host earnings, never into debt); whatever the seller can no
   * longer cover is absorbed by the platform and recorded. One refund per buyer per 30 days,
   * so the lever cannot be farmed. Idempotent per (image, buyer).
   */
  /**
   * A paid image was removed by moderation: every buyer who paid for it gets the coins back.
   * The seller pays first (out of host earnings, never into debt); whatever the seller can no
   * longer cover is absorbed by the platform and recorded. One refund per buyer per 30 days,
   * so the lever cannot be farmed. Idempotent per (image, buyer).
   */
  /**
   * A paid image was removed by moderation: every buyer who paid for it gets the coins back.
   * The seller pays first (out of host earnings, never into debt); whatever the seller can no
   * longer cover is absorbed by the platform and recorded. One refund per buyer per 30 days,
   * so the lever cannot be farmed. Idempotent per (image, buyer).
   */
  async refundTakenDownPaidMedia({ messageId, sellerUid = null, actorUid = 'system' }) {
    return this._withLock(() => {
      const buyers = this._takedownRefundBuyersSync({ messageId, sellerUid });
      const refunds = [];
      const skipped = [];
      for (const [buyerUid, { paid, sellerUid: seller }] of buyers) {
        const out = this._refundOneBuyerSync({ buyerUid, paid, seller, messageId, actorUid, cause: 'TAKEDOWN' });
        if (out.ok) refunds.push(out.refund);
        else skipped.push({ buyerUid, coins: paid, reason: out.reason });
      }
      // What the sweep could not pay is money the platform still owes a buyer, so it is named as
      // owed rather than left as a skipped row somebody has to notice. A buyer who has already been
      // paid back is not owed anything, and counting that row made the figure overstate by every
      // purchase that was already refunded - the number an admin reads before deciding to pay again.
      const owed = skipped.filter((row) => row.reason !== 'ALREADY_REFUNDED');
      const owedCoins = owed.reduce((total, row) => total + (Number(row.coins) || 0), 0);
      // A buyer who deleted their account is not owed anything: the seller was still clawed back and
      // the recovered coins went to platform revenue. Those rows are reported as recovered so they
      // are not read as a refund that was paid out, and not as money still owed either.
      const recovered = refunds.filter((r) => r.buyerDeleted === true);
      const recoveredCoins = recovered.reduce((total, row) => total + (Number(row.recoveredCoins) || 0), 0);
      return { messageId, refunds, recovered, recoveredCoins, skipped, owed, owedCoins };
    });
  }

  /**
   * The one place a buyer is made whole. A takedown refund and a buyer-initiated refund share the
   * same idempotency key, per (image, buyer), so the same purchase can never be paid twice however
   * the refund was started. The seller pays first out of host earnings and never goes below zero;
   * the platform absorbs whatever the seller can no longer cover and records it as such.
   */
  /**
   * Every buyer of one paid image and what each paid, read straight from the GIFT_SENT rows.
   * Read-only: the sweep and the preview have to answer with the same buyer list, so they read it
   * in one place instead of two loops that can drift apart.
   */
  _takedownRefundBuyersSync({ messageId, sellerUid = null }) {
    const buyers = new Map();
    for (const e of this.ledger) {
      if (e.entryType !== 'GIFT_SENT' || !giftIdBelongsToMedia(e.metadata?.giftId, messageId)) continue;
      if (sellerUid && e.metadata?.recipientUid !== sellerUid) continue;
      const rec = buyers.get(e.uid) || { paid: 0, sellerUid: e.metadata?.recipientUid || sellerUid };
      rec.paid += Math.abs(Number(e.delta) || 0);
      buyers.set(e.uid, rec);
    }
    return buyers;
  }

  /**
   * What `refundTakenDownPaidMedia` would do right now, without doing any of it: no ledger entry,
   * no balance change, no idempotency key - so a caller can ask twice and read the same answer, and
   * a permission that is missing can be shown the money instead of a number in a log.
   *
   * It answers for the TAKEDOWN cause only, which is the one this preview is for: that cause skips
   * the one-refund-per-30-days cap, so the buyer list here is the whole list. A buyer whose refund
   * is already in the ledger is reported as `alreadyRefunded` and is not counted as still to pay.
   */
  async previewTakenDownPaidMedia({ messageId, sellerUid = null } = {}) {
    return this._withLock(() => {
      const buyers = this._takedownRefundBuyersSync({ messageId, sellerUid });
      const rows = [];
      for (const [buyerUid, { paid, sellerUid: seller }] of buyers) {
        const existing = this._existingMediaRefundSync({ buyerUid, messageId });
        const payable = !existing && paid > 0 && Boolean(seller);
        rows.push({
          buyerUid,
          sellerUid: seller || null,
          paidCoins: paid,
          alreadyRefunded: Boolean(existing),
          refundedCoins: existing ? existing.refundedCoins : 0,
          wouldRefundCoins: payable ? paid : 0
        });
      }
      const payable = rows.filter((row) => row.wouldRefundCoins > 0);
      return {
        messageId,
        buyers: rows,
        wouldRefundBuyers: payable.length,
        wouldRefundCoins: payable.reduce((total, row) => total + row.wouldRefundCoins, 0),
        alreadyRefundedBuyers: rows.filter((row) => row.alreadyRefunded).length,
        alreadyRefundedCoins: rows.reduce((total, row) => total + row.refundedCoins, 0)
      };
    });
  }

  /**
   * Puts a skipped takedown refund in the queue a human already reads, one PENDING row per buyer.
   *
   * A refund the caller was not allowed to pay used to exist only in the response body: the buyer
   * was owed coins, the image was gone, and the only statement of it was a field in a request the
   * moderator may never open again. The row is what makes approving later a queue item instead of
   * somebody's memory. Idempotent per (message, buyer): a second confirmation finds the pending row
   * instead of adding another, and a buyer already refunded is skipped.
   */
  async queueTakedownRefundRequests({ messageId, sellerUid = null, note = 'TAKEDOWN_REFUND_SKIPPED' } = {}) {
    return this._withLock(() => {
      const buyers = this._takedownRefundBuyersSync({ messageId, sellerUid });
      const created = [];
      const existing = [];
      for (const [buyerUid, { paid, sellerUid: seller }] of buyers) {
        if (!(paid > 0) || !seller) continue;
        // Only a buyer who has had the whole purchase back is skipped. One who was refunded a
        // missing stage still needs the rest, and the request is what pays it. A closed purchase is
        // skipped as well: its entry exists and nothing on it can be paid.
        const state = this._mediaRefundStateSync({ buyerUid, messageId, target: paid });
        if (state.closed || state.refunded >= paid) continue;
        const pending = Array.from(this.paidMediaRefundRequests.values())
          .find((r) => r.messageId === messageId && r.buyerUid === buyerUid && r.status === 'PENDING');
        if (pending) {
          existing.push(pending.id);
          continue;
        }
        const purchase = this._paidMediaPurchaseSync({ buyerUid, messageId, sellerUid: seller });
        const request = {
          id: `refund_${crypto.randomUUID()}`,
          messageId,
          buyerUid,
          sellerUid: seller,
          coins: paid,
          paidAtMs: purchase.paidAtMs,
          status: 'PENDING',
          createdAtMs: this.now(),
          decidedAtMs: null,
          reviewerUid: null,
          note: String(note || '')
        };
        this.paidMediaRefundRequests.set(request.id, request);
        created.push(request);
      }
      return { messageId, created, existingRequestIds: existing, createdCount: created.length };
    });
  }

  /**
   * The free/paid split of one buyer's purchase of one message, read back from the GIFT_SENT rows.  /**
   * The free/paid split of one buyer's purchase of one message, read back from the GIFT_SENT rows.
   * A row written before provenance existed carries neither field. There are no such rows in
   * practice, because there are no users yet. The default counts them as paid on purpose: it makes
   * a refund protect the buyer instead of reaching into the seller's earnings on a guess about what
   * funded a purchase nobody recorded.
   */
  _mediaPurchaseProvenanceSync({ buyerUid, seller, messageId, paid }) {
    let freePart = 0;
    let paidPart = 0;
    for (const e of this.ledger) {
      if (e.uid !== buyerUid || e.entryType !== 'GIFT_SENT') continue;
      if (!giftIdBelongsToMedia(e.metadata?.giftId, messageId)) continue;
      if (seller && e.metadata?.recipientUid && e.metadata.recipientUid !== seller) continue;
      const free = Number(e.metadata?.fundedFreeCoins);
      const paidCoins = Number(e.metadata?.fundedPaidCoins);
      if (Number.isFinite(free) || Number.isFinite(paidCoins)) {
        freePart += Number.isFinite(free) ? free : 0;
        paidPart += Number.isFinite(paidCoins) ? paidCoins : 0;
      } else {
        paidPart += Math.abs(Number(e.delta) || 0);
      }
    }
    if (freePart + paidPart <= 0) return { freePart: 0, paidPart: paid };
    // The refund is at most what the buyer paid; keep the split inside that bound.
    freePart = Math.min(freePart, paid);
    paidPart = Math.min(paidPart, paid - freePart);
    return { freePart, paidPart };
  }

  /**
   * The refund the ledger holds for this buyer and this message, or null.
   *
   * Public because the unlock route has to ask before it charges: a refunded purchase is finished,
   * and a retry that delivered the content anyway would hand the buyer the image and the coins.
   */
  async paidMediaRecoveryCharges({ buyerUid, chatId, messageId }) {
    return this._withLock(() => mediaRecoveryCharges(this.ledger, { buyerUid, chatId, messageId }));
  }

  /**
   * The paid-media purchases this buyer was charged for, newest first.
   *
   * Each purchase carries the stages that took coins and whether a refund has already been paid on
   * it. The charge row is the provenance - `metadata.mediaRecovery` is written in the same entry
   * that moved the money - so a list built from these rows counts what the refund counts. Only
   * `buyerUid`'s own rows are read: the uid is the filter, not a field of the answer.
   */
  async paidMediaChargedPurchases({ buyerUid, limit = PAID_MEDIA_RECOVERY_LIST_LIMIT } = {}) {
    return this._withLock(() => groupPaidMediaCharges(paidMediaChargeRows(this.ledger, buyerUid), { limit }));
  }

  async mediaRefundFor({ buyerUid, messageId } = {}) {
    return this._withLock(() => this._existingMediaRefundSync({ buyerUid, messageId }));
  }

  /**
   * Takes part of a refund out of the host's reserved payout instead of the platform.
   *
   * A payout request moves the coins out of the earnings buckets into reservedPayoutCoins, so a
   * refund that lands after the request finds an empty bucket and the platform absorbs while the
   * host is paid in full. A reservation is not money in hand: it can pay a refund. What is taken
   * leaves the reservation for the buyer; if the request drops below the payout minimum it is
   * rejected and its remainder goes back to the earnings it was drawn from, which is the one thing
   * that is restored. The request records every adjustment so a reconciliation can see why an
   * approved amount is smaller than it was, and who approved the original.
   */
  _takeFromReservedPayoutSync({ uid, shortfall, messageId, buyerUid, cause, actorUid = 'system' }) {
    const empty = { taken: 0, request: null, rejected: false, returned: 0, previousAmount: 0 };
    if (!(shortfall > 0)) return empty;
    const request = Array.from(this.payoutRequests.values())
      .find((r) => r.uid === uid && (r.status === 'PENDING_REVIEW' || r.status === 'APPROVED'));
    if (!request) return empty;
    const wallet = this._ensureUserSync({ uid }).wallet;
    const previousAmount = Number(request.amountCoins) || 0;
    const reserved = Math.max(0, Number(wallet.reservedPayoutCoins) || 0);
    const taken = Math.min(shortfall, previousAmount, reserved);
    if (taken <= 0) return empty;
    // Read before the status is touched: once an approved request goes back to review, who approved
    // the original amount is no longer on the row, and the audit row has to name them.
    const previousStatus = request.status;
    const approvedByUid = previousStatus === 'APPROVED' ? (request.reviewerUid || null) : null;

    const terms = payoutTerms(this.economyConfig);
    request.amountCoins = previousAmount - taken;
    // The bank transfer is computed from usdEquivalentCents, so it has to shrink with the amount:
    // left at the original figure, an admin pays out for coins the request no longer holds.
    request.usdEquivalentCents = Math.floor((request.amountCoins * 100) / terms.coinsPerUsd);
    wallet.reservedPayoutCoins = reserved - taken;
    const minCoins = terms.minPayoutCoins;
    let rejected = false;
    let returned = 0;
    if (request.amountCoins < minCoins) {
      // Below the minimum it can no longer be paid, so the remainder goes back where it came from
      // rather than sitting in a request that cannot be approved. No replacement request is created:
      // the host files again when they are above the minimum, and the reason stays visible.
      rejected = true;
      returned = request.amountCoins;
      const backToSubAgents = Math.min(Number(request.fromSubAgentsCoins) || 0, returned);
      wallet.subAgentsEarningsCoins = (wallet.subAgentsEarningsCoins || 0) + backToSubAgents;
      wallet.subAgentsEarningsWithdrawableCoins = (wallet.subAgentsEarningsWithdrawableCoins || 0) + backToSubAgents;
      const backToHost = returned - backToSubAgents;
      wallet.hostEarningsCoins = (wallet.hostEarningsCoins || 0) + backToHost;
      wallet.hostEarningsWithdrawableCoins = (wallet.hostEarningsWithdrawableCoins || 0) + backToHost;
      wallet.reservedPayoutCoins = Math.max(0, wallet.reservedPayoutCoins - returned);
      // The wallet moved, so the ledger has to say so: a reconciliation that reads only the ledger
      // saw the reservation disappear with no entry behind it. Its own keys, so a minimum rejection
      // can be told apart from a reviewer's rejection and from a host's cancel.
      if (backToSubAgents > 0) {
        this._appendLedgerSync({
          uid,
          entryType: 'WITHDRAWAL_REFUND',
          bucket: 'AGENCY_EARNINGS',
          delta: backToSubAgents,
          balanceAfter: wallet.subAgentsEarningsCoins,
          idempotencyKey: `payout_minreject_ag_${request.id}`,
          referenceId: request.id,
          description: `رفض تلقائي: المبلغ أقل من الحد الأدنى بعد استرداد، عودة أرباح الوكالة (+${backToSubAgents} نقطة)`,
          metadata: { withdrawableCoins: backToSubAgents }
        });
      }
      if (backToHost > 0) {
        this._appendLedgerSync({
          uid,
          entryType: 'WITHDRAWAL_REFUND',
          bucket: 'HOST_EARNINGS',
          delta: backToHost,
          balanceAfter: wallet.hostEarningsCoins,
          idempotencyKey: `payout_minreject_host_${request.id}`,
          referenceId: request.id,
          description: `رفض تلقائي: المبلغ أقل من الحد الأدنى بعد استرداد، عودة أرباح المضيف (+${backToHost} نقطة)`,
          metadata: { withdrawableCoins: backToHost }
        });
      }
      request.amountCoins = 0;
      request.status = 'REJECTED';
      request.reviewerUid = actorUid;
      request.reviewerNote = 'REFUND_CLAWBACK_BELOW_MINIMUM';
      request.reviewedAtMs = this.now();
    } else if (request.status === 'APPROVED') {
      // An approved amount that shrank goes back to review: it is no longer the amount an admin
      // approved, so it must not be paid out on the old approval.
      request.status = 'PENDING_REVIEW';
      request.earliestReviewAtMs = this.now();
      request.reviewerUid = null;
      request.reviewedAtMs = null;
    }
    request.refundAdjustments = [
      ...(Array.isArray(request.refundAdjustments) ? request.refundAdjustments : []),
      {
        messageId,
        buyerUid,
        cause,
        amountRemoved: taken,
        previousAmount,
        newAmount: request.amountCoins,
        rejected,
        returnedToEarnings: returned,
        previousStatus,
        approvedByUid,
        atMs: this.now()
      }
    ];
    wallet.updatedAtMs = this.now();
    // The adjustment on the request is for the host's screen; this row is for reconciliation, so a
    // legitimate shrink can be told apart from someone editing an approved amount by hand.
    this._auditSync({
      actorUid,
      action: 'PAYOUT_REQUEST_REFUND_CLAWBACK',
      targetId: request.id,
      details: {
        uid,
        messageId,
        buyerUid,
        cause,
        amountRemoved: taken,
        previousAmount,
        newAmount: request.amountCoins,
        rejected,
        returnedToEarnings: returned,
        previousStatus,
        approvedByUid
      }
    });
    return { taken, request, rejected, returned, previousAmount };
  }

  _existingMediaRefundSync({ buyerUid, messageId }) {
    const entries = this.ledger.filter((e) => e.uid === buyerUid
      && REFUND_ENTRY_TYPES.has(e.entryType)
      && e.referenceId === messageId);
    if (entries.length === 0) return null;
    const entry = entries[entries.length - 1];
    const metadata = entry.metadata || {};
    return {
      buyerUid,
      sellerUid: metadata.sellerUid || null,
      // Every refund this purchase has had, not only the last entry: a partial refund for a stage
      // that never arrived and a later takedown of the same image are both the buyer's money back.
      refundedCoins: this._refundedSoFarSync({ buyerUid, messageId }),
      recoveredFromSeller: Number(metadata.recoveredFromSeller) || 0,
      absorbedByPlatform: Number(metadata.absorbedByPlatform) || 0,
      referenceId: entry.referenceId,
      alreadyRefunded: true
    };
  }

  /**
   * What has gone back for one purchase, and whether anything is still payable on it.
   *
   * `refunded` sums every refund entry for the message and buyer, not just the last one. `closed`
   * covers the one case a sum cannot see: a takedown for a buyer whose account is gone writes its
   * entry with a zero credit, so the purchase is decided and nothing can be paid, even though no
   * coins moved.
   */
  _mediaRefundStateSync({ buyerUid, messageId, target = null }) {
    let refunded = 0;
    let entries = 0;
    for (const e of this.ledger) {
      if (e.uid !== buyerUid || !REFUND_ENTRY_TYPES.has(e.entryType)) continue;
      if (e.referenceId !== messageId) continue;
      entries += 1;
      refunded += Math.abs(Number(e.delta) || 0);
    }
    // This store records a decision that credits nobody - a takedown for a buyer whose account is
    // gone - by writing the key and no ledger row, so the key is what says the target is decided.
    const keyed = Number(target) > 0 && this.idempotencyKeys.has(`media_refund_${messageId}_${buyerUid}_${target}`);
    return { entries, refunded, closed: keyed || (entries > 0 && refunded === 0) };
  }

  /** Every coin this buyer has had back for this message, across however many refund entries. */
  _refundedSoFarSync({ buyerUid, messageId }) {
    return this._mediaRefundStateSync({ buyerUid, messageId }).refunded;
  }

  /**
   * How many distinct purchases this buyer has had refunded inside the policy window.
   *
   * The verdict and the money-side backstop both read the cap from here, so the two layers cannot
   * disagree about it: two refunds on one purchase are one purchase inside the cap.
   */
  _refundedPurchasesInWindowSync({ buyerUid, nowMs = this.now() }) {
    const cutoff = nowMs - this.refundPolicy.monthDays * 86_400_000;
    const purchases = new Set();
    for (const e of this.ledger) {
      if (e.uid !== buyerUid || !REFUND_ENTRY_TYPES.has(e.entryType) || e.createdAtMs <= cutoff) continue;
      purchases.add(e.referenceId);
    }
    return purchases.size;
  }

  _refundOneBuyerSync({ buyerUid, paid, seller, messageId, actorUid = 'system', cause = 'BUYER_APPROVED' }) {
    // `paid` is the cumulative total this purchase should have refunded once this call is done, not
    // the coins to move now. A buyer who was refunded part of a purchase - the stage that never
    // arrived - is topped up to the rest when the image is later removed, and the difference is what
    // this call pays. The key carries that target, so a retried sweep computes the same key and pays
    // nothing twice, while a larger target is a key that has not been paid.
    const target = Number(paid) || 0;
    const key = `media_refund_${messageId}_${buyerUid}_${target}`;
    if (this.idempotencyKeys.has(key)) return { ok: false, reason: 'ALREADY_REFUNDED' };
    if (target <= 0 || !seller) return { ok: false, reason: 'NOTHING_TO_REFUND' };
    const payable = target - this._refundedSoFarSync({ buyerUid, messageId });
    if (payable <= 0) return { ok: false, reason: 'ALREADY_REFUNDED' };
    return this._payOneBuyerRefundSync({ buyerUid, amount: payable, seller, messageId, actorUid, cause, key, target });
  }

  /** The money side of one refund, once the caller has decided what is still owed. */
  _payOneBuyerRefundSync({ buyerUid, amount, seller, messageId, actorUid = 'system', cause = 'BUYER_APPROVED', key, target }) {
    const paid = amount;
    // A caller that forgets the cause gets the capped buyer path, never the takedown one: an
    // uncapped refund is the expensive mistake, and the sweep that means TAKEDOWN passes it.
    // Coins paid back to a deleted account are coins nobody can spend: the wallet belongs to a
    // person who is gone, and crediting it would leave the ledger owing money to a row that no
    // longer answers. The refund is refused instead of paid into it.
    const buyer = this.users.get(String(buyerUid || ''));
    // A buyer-initiated refund has nowhere to land once the buyer is gone, so it stays refused. A
    // takedown is not the buyer's move: the platform removed the content, and refusing the whole
    // refund let the seller keep coins for an image that no longer exists while the sweep reported
    // the purchase as still owed. On that cause the buyer credit is skipped and the seller clawback
    // still runs, with what it recovers booked to platform revenue.
    const buyerDeleted = Boolean(buyer && buyer.deletedAt);
    if (buyerDeleted && cause !== 'TAKEDOWN') return { ok: false, reason: 'BUYER_DELETED' };
    // The buyer's credit row is the only row that carries this dedupe key, and that row does not
    // run when the buyer is gone. Without recording the key a second sweep of the same message
    // claws the seller again for a sale they no longer hold: a re-confirmed violation, a retry, or
    // an admin running the sweep twice would eat real earnings.
    if (buyerDeleted) this.idempotencyKeys.add(key);
    const nowMs = this.now();
    // The cap stops a buyer farming refunds; it does not apply to content the platform removed,
    // because that refund is not the buyer's move and leaving it capped charges them for something
    // that no longer exists. It also counts purchases, not instalments of one: a purchase that
    // already had a refund this month is inside the cap, and refusing its top-up would leave a
    // buyer who was made whole for one stage short of the rest.
    // The backstop stays: the admin path reaches this layer with no verdict, and this is its only
    // bound. It counts the same way the verdict does - distinct purchases - so raising the cap
    // cannot make the two layers disagree about the same refund.
    const topUp = this._refundedSoFarSync({ buyerUid, messageId }) > 0;
    if (!topUp && cause !== 'TAKEDOWN'
      && this._refundedPurchasesInWindowSync({ buyerUid, nowMs }) >= this.refundPolicy.perBuyerPerMonth) {
      return { ok: false, reason: 'MONTHLY_LIMIT' };
    }
    const sellerState = this._ensureUserSync({ uid: seller });
    // What the buyer actually paid with decides which side of the seller's earnings pays it back:
    // free-funded coins became non-withdrawable earnings, paid coins became withdrawable ones.
    const provenance = this._mediaPurchaseProvenanceSync({ buyerUid, seller, messageId, paid });
    const nonWithdrawable = Math.max(0, (sellerState.wallet.hostEarningsCoins || 0) - (sellerState.wallet.hostEarningsWithdrawableCoins || 0));
    const fromNonWithdrawable = Math.min(provenance.freePart, nonWithdrawable);
    // Never convert: a free-funded refund does not reach into earnings that are cash. Whatever the
    // matching side cannot cover, the platform absorbs.
    const fromWithdrawableEarnings = Math.min(provenance.paidPart, sellerState.wallet.hostEarningsWithdrawableCoins || 0);
    // What the withdrawable side cannot cover because the host already reserved it for a payout is
    // taken out of that reservation: a reservation is not money in hand, and leaving it alone makes
    // the platform absorb a refund while the host is paid in full.
    const reservation = provenance.paidPart > fromWithdrawableEarnings
      ? this._takeFromReservedPayoutSync({
        uid: seller,
        shortfall: provenance.paidPart - fromWithdrawableEarnings,
        messageId,
        buyerUid,
        cause,
        actorUid
      })
      : { taken: 0, request: null, rejected: false, returned: 0, previousAmount: 0 };
    const fromWithdrawable = fromWithdrawableEarnings + reservation.taken;
    const recovered = fromNonWithdrawable + fromWithdrawable;
    const absorbed = paid - recovered;
    if (!buyerDeleted) {
      const buyerState = this._ensureUserSync({ uid: buyerUid });
      const entryType = cause === 'TAKEDOWN' ? 'MEDIA_TAKEDOWN_REFUND' : 'MEDIA_REFUND';
      const label = cause === 'TAKEDOWN'
        ? 'استرداد ثمن محتوى مدفوع أُزيل بالإشراف'
        : cause === 'BUYER_AUTO'
          ? 'استرداد ثمن محتوى مدفوع لم يصل'
          : 'استرداد ثمن محتوى مدفوع بموافقة الإدارة';

      buyerState.wallet.pointsBalance += paid;
      // The refund comes back in the currency it went out in. Free coins that were spent used to come
      // back as plain points, so a free coin spent on a paid image returned as money the buyer could
      // gift on and a host could cash out. The split the seller clawback already uses decides how
      // much of this refund is free again.
      buyerState.wallet.freeCoinsRemaining = (buyerState.wallet.freeCoinsRemaining || 0) + provenance.freePart;
      buyerState.wallet.updatedAtMs = nowMs;
      this._appendLedgerSync({
        uid: buyerUid, entryType, bucket: 'POINTS', delta: paid,
        balanceAfter: buyerState.wallet.pointsBalance, idempotencyKey: key, referenceId: messageId,
        description: `${label} (+${paid} نقطة)`,
        metadata: {
          messageId, sellerUid: seller, recoveredFromSeller: recovered, absorbedByPlatform: absorbed, cause,
          freePart: provenance.freePart, paidPart: provenance.paidPart,
          // recoveredFromWithdrawable is only the part that left the withdrawable bucket, because the
          // reconciliation replays the withdrawable balance from it; the reservation part is its own field.
          recoveredFromNonWithdrawable: fromNonWithdrawable, recoveredFromWithdrawable: fromWithdrawableEarnings,
          recoveredFromReservation: reservation.taken,
          payoutRequestId: reservation.request?.id || null,
          payoutRequestStatusAfter: reservation.request?.status || null
        }
      });
    }
    if (recovered > 0) {
      // Only what came out of the earnings buckets is deducted here. The reservation part was already
      // taken out of reservedPayoutCoins by the helper, and deducting it twice would eat into what the
      // helper just returned to earnings.
      sellerState.wallet.hostEarningsCoins -= (fromNonWithdrawable + fromWithdrawableEarnings);
      sellerState.wallet.hostEarningsWithdrawableCoins = Math.max(0, (sellerState.wallet.hostEarningsWithdrawableCoins || 0) - fromWithdrawableEarnings);
      sellerState.wallet.updatedAtMs = nowMs;
      this._appendLedgerSync({
        uid: seller, entryType: 'MEDIA_TAKEDOWN_CLAWBACK', bucket: 'HOST_EARNINGS', delta: -recovered,
        balanceAfter: sellerState.wallet.hostEarningsCoins, idempotencyKey: `${key}_seller`, referenceId: messageId,
        description: `استرداد أرباح محتوى مدفوع (-${recovered} نقطة)`,
        metadata: {
          messageId, buyerUid, cause, freePart: provenance.freePart, paidPart: provenance.paidPart,
          recoveredFromNonWithdrawable: fromNonWithdrawable, recoveredFromWithdrawable: fromWithdrawableEarnings,
          recoveredFromReservation: reservation.taken,
          payoutRequestId: reservation.request?.id || null,
          payoutRequestStatusAfter: reservation.request?.status || null
        }
      });
    }
    if (absorbed > 0) {
      this._ensureUserSync({ uid: PLATFORM_TREASURY_UID });
      const total = this.ledger
        .filter((e) => e.uid === PLATFORM_TREASURY_UID && e.bucket === 'PLATFORM_ABSORBED_REFUNDS')
        .reduce((a, e) => a + e.delta, 0) + absorbed;
      this._appendLedgerSync({
        uid: PLATFORM_TREASURY_UID, entryType: 'PLATFORM_ABSORBED_REFUND', bucket: 'PLATFORM_ABSORBED_REFUNDS', delta: absorbed,
        balanceAfter: total, idempotencyKey: `${key}_platform`, referenceId: messageId,
        description: `المنصة تحملت فرق استرداد محتوى مدفوع (${absorbed} نقطة)`,
        metadata: { messageId, buyerUid, sellerUid: seller, cause }
      });
    }
    if (buyerDeleted && recovered > 0) {
      // The coins came out of the seller's earnings for content the platform removed, and there is
      // no buyer wallet to pay them into, so they land in platform revenue rather than vanishing.
      this._creditPlatformRevenueSync({
        amount: recovered,
        idempotencyKey: `${key}_recovered`,
        referenceId: messageId,
        description: `محتوى مدفوع أُزيل الإشراف واستُرد من البائع (${recovered} نقطة)`,
        metadata: { messageId, buyerUid, sellerUid: seller, cause, buyerDeleted: true }
      });
    }
    this._auditSync({
      actorUid,
      action: cause === 'TAKEDOWN' ? 'PAID_MEDIA_TAKEDOWN_REFUND' : 'PAID_MEDIA_BUYER_REFUND',
      targetId: buyerUid,
      details: { messageId, sellerUid: seller, refunded: buyerDeleted ? 0 : paid, refundTarget: target, recoveredFromSeller: recovered, absorbedByPlatform: absorbed, cause, buyerDeleted }
    });
    return {
      ok: true,
      refund: {
        buyerUid,
        sellerUid: seller,
        // A deleted buyer is credited nothing: what the clawback recovered is reported separately
        // so the sweep can call it recovered instead of counting it as a refund paid out.
        refundedCoins: buyerDeleted ? 0 : paid,
        ...(buyerDeleted ? { buyerDeleted: true, recoveredCoins: recovered } : {}),
        recoveredFromSeller: recovered,
        absorbedByPlatform: absorbed,
        // Only present when a payout request was involved, so the shape stays the same for every
        // refund that never touched a reservation.
        ...(reservation.request
          ? { recoveredFromReservation: reservation.taken, payoutRequestId: reservation.request.id }
          : {})
      }
    };
  }

  /** What one buyer actually paid for one paid-media message, from the ledger itself. */
  _paidMediaPurchaseSync({ buyerUid, messageId, sellerUid = null }) {
    let paid = 0;
    let paidAtMs = null;
    let seller = sellerUid;
    for (const e of this.ledger) {
      if (e.uid !== buyerUid || e.entryType !== 'GIFT_SENT') continue;
      if (!giftIdBelongsToMedia(e.metadata?.giftId, messageId)) continue;
      paid += Math.abs(Number(e.delta) || 0);
      if (paidAtMs === null || e.createdAtMs < paidAtMs) paidAtMs = e.createdAtMs;
      seller = seller || e.metadata?.recipientUid || null;
    }
    return {
      paid,
      paidAtMs: paidAtMs ?? this.now(),
      seller,
      // Anything back at all is not the same as everything back: a buyer refunded one missing stage
      // is still owed the rest, so this compares sums rather than looking for a dedupe key. A closed
      // purchase - an entry with no credit - counts as refunded, because nothing can be paid on it.
      alreadyRefunded: paid > 0 && (this._refundedSoFarSync({ buyerUid, messageId }) >= paid
        || this._mediaRefundStateSync({ buyerUid, messageId, target: paid }).closed)
    };
  }

  /**
   * A buyer asks for their coins back for one paid image.
   *
   * Inside the 24-hour window and under the monthly cap, the request is granted on the spot when
   * the delivery failed (the media is gone or never arrived) and otherwise queued for an admin,
   * who sees the purchase, the price and the reason. Outside the window or over the cap it is
   * refused with the sentence the buyer will read. One pending request per (image, buyer).
   */
  async requestPaidMediaRefund({ buyerUid, messageId, sellerUid = null, deliveryFailed = false, undeliveredCoins = null, recoveryTargetCoins = null }) {
    return this._withLock(() => {
      const purchase = this._paidMediaPurchaseSync({ buyerUid, messageId, sellerUid });
      // What a failed delivery refunds is the stages that were charged and never arrived, not the
      // whole purchase: a buyer holding stage 1 must not be handed stage 1's coins back as well.
      // The figure comes from the record the unlock route wrote; `purchase.paid` caps it, so a stale
      // or wrong number can never refund more than the buyer actually paid.
      // It is capped by what is still unrefunded rather than by the price alone, so a buyer who was
      // already refunded one stage is topped up to the rest and never paid twice for a stage.
      const refundedSoFar = this._refundedSoFarSync({ buyerUid, messageId });
      const owedCoins = Number(undeliveredCoins);
      const owed = deliveryFailed && Number.isFinite(owedCoins) && owedCoins > 0
        ? Math.min(owedCoins, Math.max(0, purchase.paid - refundedSoFar))
        : null;
      // The target is the cumulative total this request brings the purchase to, and it is also the
      // dedupe key: the stages that never arrived on top of what already went back, or the whole
      // purchase when nothing failed.
      const refundTarget = recoveryTargetCoins === null
        ? (owed === null ? purchase.paid : refundedSoFar + owed)
        : Math.min(purchase.paid, Math.max(0, Number(recoveryTargetCoins) || 0));
      const refundState = this._mediaRefundStateSync({ buyerUid, messageId, target: refundTarget });
      // A purchase nobody paid for is not "already refunded": it is refused as nothing to refund.
      const fullyRefunded = purchase.paid > 0 && (refundState.closed || refundedSoFar >= (recoveryTargetCoins ?? purchase.paid));
      const nowMs = this.now();
      // Distinct purchases, not refund entries: two refunds on one purchase are one purchase inside
      // the cap, which is what lets the second one complete the first.
      const refundsInWindow = this._refundedPurchasesInWindowSync({ buyerUid, nowMs });
      const verdict = refundEligibility({
        paidCoins: purchase.paid,
        paidAtMs: purchase.paidAtMs,
        nowMs,
        refundsInWindow,
        alreadyRefunded: fullyRefunded,
        // This purchase already took (or was decided on) the month's slot, so asking for the rest of
        // it is not a second refund.
        purchaseAlreadyRefunded: refundedSoFar > 0 || refundState.closed,
        windowHours: this.refundPolicy.windowHours,
        perBuyerPerMonth: this.refundPolicy.perBuyerPerMonth,
        deliveryFailed
      });
      if (!verdict.eligible) {
        // Already refunded is not a refusal. The money is back, and a resend of this request - the
        // transport can resend a POST whose connection dropped after the coins moved - deserves the
        // same answer the first one got rather than an error that reads as "your refund failed".
        if (verdict.reason === 'ALREADY_REFUNDED') {
          // The amount is what the ledger row that carries the dedupe key says went back, not what
          // the purchase cost: a deleted-buyer takedown writes the key with a zero credit, and
          // saying N points returned for that would be false.
          const credited = this._existingMediaRefundSync({ buyerUid, messageId });
          return {
            messageId,
            status: 'ALREADY_REFUNDED',
            reason: verdict.reason,
            refundedCoins: credited ? credited.refundedCoins : 0,
            message: PAID_MEDIA_REFUND_MESSAGES.ALREADY_REFUNDED
          };
        }
        return { messageId, status: 'REFUSED', reason: verdict.reason, message: PAID_MEDIA_REFUND_MESSAGES[verdict.reason] };
      }
      if (verdict.auto) {
        const out = this._refundOneBuyerSync({
          buyerUid, paid: refundTarget, seller: purchase.seller, messageId, actorUid: buyerUid, cause: 'BUYER_AUTO'
        });
        if (!out.ok) {
          return { messageId, status: 'REFUSED', reason: out.reason, message: PAID_MEDIA_REFUND_MESSAGES[out.reason] };
        }
        return { messageId, status: 'REFUNDED', reason: verdict.reason, refund: out.refund, message: PAID_MEDIA_REFUND_MESSAGES.DELIVERY_FAILED };
      }
      const pending = Array.from(this.paidMediaRefundRequests.values())
        .find((r) => r.messageId === messageId && r.buyerUid === buyerUid && r.status === 'PENDING');
      if (pending) return { messageId, status: 'PENDING', requestId: pending.id, message: PAID_MEDIA_REFUND_MESSAGES.NEEDS_REVIEW };
      const request = {
        id: `refund_${crypto.randomUUID()}`,
        messageId,
        buyerUid,
        sellerUid: purchase.seller,
        // The cumulative target, not a delta: the decision pays what is still owed when it runs.
        coins: refundTarget,
        paidAtMs: purchase.paidAtMs,
        status: 'PENDING',
        createdAtMs: nowMs,
        decidedAtMs: null,
        reviewerUid: null,
        note: ''
      };
      this.paidMediaRefundRequests.set(request.id, request);
      return { messageId, status: 'PENDING', requestId: request.id, message: PAID_MEDIA_REFUND_MESSAGES.NEEDS_REVIEW };
    });
  }

  /** One queued refund request, or null. Read before a decision that has to act on the content. */
  async getPaidMediaRefundRequest({ requestId } = {}) {
    const id = String(requestId || '').trim();
    if (!id) return null;
    const request = this.paidMediaRefundRequests.get(id);
    return request ? { ...request } : null;
  }

  /** The queue an admin works through: buyer refund requests, newest first. */
  async listPaidMediaRefundRequests(status = 'PENDING', { limit = ADMIN_PAGE_DEFAULT } = {}) {
    const rows = Array.from(this.paidMediaRefundRequests.values())
      .filter((r) => !status || r.status === status)
      .sort((a, b) => b.createdAtMs - a.createdAtMs)
      .slice(0, limit)
      .map((r) => ({ ...r }));
    return { rows, status };
  }

  /** Approve or reject one queued buyer refund. Approving pays exactly what the buyer paid. */
  async decidePaidMediaRefund({ requestId, reviewerUid, approve = false, note = '', auditDetails = null }) {
    return this._withLock(() => {
      const request = this.paidMediaRefundRequests.get(requestId);
      if (!request) throw new CallEngineError('REFUND_REQUEST_NOT_FOUND', 'طلب الاسترداد غير موجود', 404);
      if (request.status !== 'PENDING') return { duplicate: true, request: { ...request } };
      let refund = null;
      if (approve) {
        const out = this._refundOneBuyerSync({
          buyerUid: request.buyerUid, paid: request.coins, seller: request.sellerUid,
          messageId: request.messageId, actorUid: reviewerUid, cause: 'BUYER_APPROVED'
        });
        if (!out.ok) {
          // Already refunded is not a failure when the ledger holds that refund: a policy removal
          // sweeps every buyer first, so the buyer whose request this is was paid by the sweep.
          const existing = out.reason === 'ALREADY_REFUNDED'
            ? this._existingMediaRefundSync({ buyerUid: request.buyerUid, messageId: request.messageId })
            : null;
          if (!existing) {
            // A buyer who deleted their account cannot be paid back into it, and the request must
            // not sit in the queue forever: it closes as cancelled with the reason on it.
            request.status = out.reason === 'BUYER_DELETED' ? 'CANCELLED' : 'FAILED';
            request.note = String(note || out.reason);
            request.decidedAtMs = this.now();
            request.reviewerUid = reviewerUid;
            return { request: { ...request }, reason: out.reason };
          }
          refund = existing;
        } else {
          refund = out.refund;
        }
      }
      request.status = approve ? 'APPROVED' : 'REJECTED';
      request.note = String(note || '');
      request.decidedAtMs = this.now();
      request.reviewerUid = reviewerUid;
      if (auditDetails) {
        this._auditSync({
          actorUid: reviewerUid,
          action: 'PAID_MEDIA_REFUND_DECISION',
          targetId: request.buyerUid,
          details: { requestId, messageId: request.messageId, approve: Boolean(approve), ...auditDetails }
        });
      }
      return { request: { ...request }, refund };
    });
  }

  async processVoidedPurchase({ purchaseToken, reason = 'PLAY_STORE_REFUND', actorUid = 'system' }) {
    return this._withLock(() => {
      const tx = this.iapTokens.get(purchaseToken);
      if (!tx) {
        throw new CallEngineError('IAP_NOT_FOUND', 'عملية الشراء غير موجودة', 404);
      }
      if (tx.isVoided) {
        return {
          duplicate: true,
          alreadyVoided: true,
          purchaseToken,
          uid: tx.uid
        };
      }
      tx.isVoided = true;
      tx.voidedAtMs = this.now();
      tx.voidedReason = reason;

      const { wallet } = this._ensureUserSync({ uid: tx.uid });
      // The first-purchase bonus came with this purchase: a refund takes it back too, or a
      // buy-then-refund cycle keeps the free coins.
      const bonusRow = this.ledger.find((e) => e.idempotencyKey === `iap_bonus_${purchaseToken}`);
      const coinsToClawback = tx.coinsCredited + (bonusRow ? Number(bonusRow.delta) || 0 : 0);
      // Paid coins come out first, then free ones, and only what neither pool can cover becomes debt.
      const paidAvailable = Math.max(0, wallet.pointsBalance - (wallet.freeCoinsRemaining || 0));
      const clawedPaid = Math.min(paidAvailable, coinsToClawback);
      const clawedFree = Math.min(wallet.freeCoinsRemaining || 0, coinsToClawback - clawedPaid);
      const deductedFromBalance = clawedPaid + clawedFree;
      const addedDebt = coinsToClawback - deductedFromBalance;

      wallet.pointsBalance -= deductedFromBalance;
      wallet.freeCoinsRemaining = Math.max(0, (wallet.freeCoinsRemaining || 0) - clawedFree);
      wallet.debtCoins = (wallet.debtCoins || 0) + addedDebt;
      wallet.updatedAtMs = this.now();

      const entry = this._appendLedgerSync({
        uid: tx.uid,
        entryType: 'REFUND_CLAWBACK',
        bucket: 'POINTS',
        delta: -deductedFromBalance,
        balanceAfter: wallet.pointsBalance,
        idempotencyKey: `clawback_${purchaseToken}`,
        referenceId: purchaseToken,
        description: `استرداد مشتريات Google Play (-${coinsToClawback} نقطة)`,
        metadata: {
          purchaseToken,
          reason,
          coinsToClawback,
          deductedFromBalance,
          clawedPaid,
          clawedFree,
          addedDebt,
          totalDebtCoins: wallet.debtCoins
        }
      });

      // The actor is whoever voided the purchase, not the person who bought it. It used to be
      // tx.uid, so an operator clawback read as the buyer refunding themselves and no row named
      // the operator at all. The two automated paths pass nothing and keep 'system'; the admin
      // route passes its own uid. The buyer is still on the row, as the subject.
      this._auditSync({
        actorUid,
        action: 'IAP_PURCHASE_VOIDED',
        targetId: purchaseToken,
        details: {
          subjectUid: tx.uid,
          coinsClawedBack: coinsToClawback,
          deductedFromBalance,
          addedDebt,
          reason
        }
      });

      if (addedDebt > 0) {
        this._auditSync({
          actorUid: 'system',
          action: 'REFUND_CLAWBACK_DEBT',
          targetId: tx.uid,
          details: {
            debtCoins: wallet.debtCoins,
            addedDebt,
            purchaseToken
          }
        });
      }

      const giftEntries = this.ledger.filter(
        (e) => e.uid === tx.uid && e.entryType === 'GIFT_SENT'
      );
      for (const g of giftEntries) {
        const recipientUid = g.metadata?.recipientUid;
        if (recipientUid) {
          this._auditSync({
            actorUid: 'system',
            action: 'HOST_EARNINGS_REVIEW_FLAGGED',
            targetId: recipientUid,
            details: {
              buyerUid: tx.uid,
              giftEntryId: g.entryUuid,
              reason: 'PURCHASE_REFUNDED_BY_BUYER',
              purchaseToken
            }
          });
        }
      }

      return {
        ok: true,
        uid: tx.uid,
        purchaseToken,
        coinsClawedBack: coinsToClawback,
        deductedFromBalance,
        addedDebt,
        debtCoins: wallet.debtCoins,
        entry
      };
    });
  }

  async exportReconciliationSnapshot() {
    return this._withLock(() => ({
      wallets: Array.from(this.wallets.values()).map((w) => ({ ...w })),
      ledgerEntries: this.ledger.map((e) => ({ ...e })),
      holds: Array.from(this.holds.values()).map((h) => ({ ...h })),
      payoutRequests: Array.from(this.payoutRequests.values()).map((p) => ({ ...p }))
    }));
  }
}

import { PLATFORM_TREASURY_UID, roleAuditSnapshot, sameConfigValue, isSystemReviewer, ageCooldownSentence, ageRateLimitedSentence, ageCorrectionLimitedSentence, coinTransferDebits, mediaRecoveryCharges, PAID_MEDIA_RECOVERY_LIST_LIMIT, groupPaidMediaCharges, isProfileHiddenFrom } from './ledger/sharedLedgerHelpers.js';
export { PLATFORM_TREASURY_UID };
import { PostgresLedgerStore } from './ledger/postgresLedgerStore.js';
export { PostgresLedgerStore };


export async function createLedgerStore(env = process.env) {
  if (env.DATABASE_URL) {
    const { Pool } = await import('pg');
    const pool = new Pool({
      connectionString: env.DATABASE_URL,
      ssl: buildPostgresSsl(env),
      ...buildPoolConfig(env)
    });
    const store = new PostgresLedgerStore({ pool, env });
    await store.init();
    return store;
  }
  const store = new MemoryLedgerStore({ env });
  await store.init();
  return store;
}


/**
 * The admin target, read without creating it.
 *
 * `_ensureUserSync` creates the row it cannot find, which is right for a sign-in or a first wallet
 * read. It is wrong at the top of an admin call that can still refuse: the memory store has no
 * rollback, so a mistyped uid left an account behind that nothing asked for, counted in user totals
 * and targetable by later calls. So the target is resolved here for validation - the stored row, or
 * the defaults a new row starts with - and the row itself is created in the write phase, after the
 * last refusal. It sits at the end of the module because nothing else uses it.
 */
function adminTargetRow(store, uid) {
  const safeUid = String(uid || '').trim();
  if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
  const existing = store.users.get(safeUid);
  if (existing) return existing;
  // The guess has to be the row _ensureUserSync would actually create, treasury included: the
  // platform treasury row is born SUPER_ADMIN (:857), and a guess of NONE here refused a bare-boolean
  // call that the real row accepts, and put a state in the audit's `previous` that never existed.
  const isTreasury = safeUid === PLATFORM_TREASURY_UID;
  return {
    uid: safeUid,
    displayName: isTreasury ? 'خزينة المنصة' : 'مستخدم HUH',
    isAgent: false,
    isHost: false,
    isAdmin: isTreasury,
    adminRole: isTreasury ? 'SUPER_ADMIN' : 'NONE',
    agentCommissionPercent: store.economyConfig.agentCommissionPercent,
    primaryCutPercent: DEFAULT_PRIMARY_CUT_PERCENT,
    hostCommissionPercent: store.economyConfig.hostCommissionPercent,
    agencyId: '',
    agencyName: ''
  };
}


function requireUserRow(users, uid) {
  const safeUid = String(uid || '').trim();
  if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
  const user = users.get(safeUid);
  if (!user) throw new CallEngineError('USER_NOT_FOUND', 'لا يوجد حساب بهذا المعرّف.', 404);
  return user;
}


// ---------------------------------------------------------------------------
// Per-admin permission grants (admin panel, phase 2).
//
// Defined here, after the last line any doc cites, rather than beside the role methods they belong
// with: this file is cited by line number in 83 places in docs/, and a method inserted next to its
// neighbours moves every citation below it. The behaviour is what the role methods would have done.
//
// The store owns the one refusal that needs the whole user set - the last holder of a permission
// cannot lose it - because that is a question about everyone else, not about the target.
// ---------------------------------------------------------------------------

const grantKey = (uid) => String(uid || '').trim();

// The store validates as strictly as the route does, because a direct caller is one more caller: a
// list with an unknown name in it used to normalise to [] and empty the target's grants, which is the
// silent narrowing this whole pass exists to catch, one layer below where it was first fixed.
function assertGrantList(permissions) {
  if (!Array.isArray(permissions)) {
    throw new CallEngineError('INVALID_PERMISSIONS', 'قائمة الصلاحيات مطلوبة', 400);
  }
  const known = new Set(Object.values(ADMIN_PERMISSION_NAMES));
  const unknown = permissions
    .map((entry) => String(entry || '').trim().toUpperCase())
    .filter((entry) => entry && !known.has(entry));
  if (unknown.length > 0) {
    throw new CallEngineError('UNKNOWN_PERMISSION', `صلاحيات غير معروفة: ${unknown.join(', ')}`, 400, { permissions: unknown });
  }
  return normalizeAdminPermissions(permissions) || [];
}

function holdersOfPermission(users, permission) {
  const holders = [];
  for (const user of users.values()) {
    if (!user || !user.adminRole || user.adminRole === 'NONE') continue;
    if (user.uid === PLATFORM_TREASURY_UID) continue;
    const held = Array.isArray(user.adminPermissions)
      ? user.adminPermissions.map((entry) => String(entry || '').toUpperCase())
      : null;
    // The super admin's set is implicit, so a row with no stored list still holds everything except
    // the IBAN. Reading it through the same rule the checks use keeps the count honest.
    const implicitSuper = user.adminRole === 'SUPER_ADMIN' && !SUPER_ADMIN_EXCLUDED_PERMISSIONS.includes(permission);
    if (implicitSuper || (held && held.includes(permission))) holders.push(user.uid);
  }
  return holders;
}

MemoryLedgerStore.prototype.adminSetUserPermissions = function adminSetUserPermissions({
  reviewerUid,
  targetUid,
  permissions,
  approvedBy = null
}) {
  return this._withLock(() => {
    // Validated inside the lock so a bad list is a rejection, like every other refusal here.
    const next = assertGrantList(permissions);
    const uid = grantKey(targetUid);
    const user = this.users.get(uid);
    if (!user) throw new CallEngineError('USER_NOT_FOUND', 'المستخدم غير موجود', 404);
    const before = this._publicUser(user).adminPermissions || null;
    const role = String(user.adminRole || 'NONE');
    // A role that holds nothing has no grants to edit: a stored list beside NONE would read as a
    // grant that does nothing, and the next reader would have to know that to understand the row.
    if (role === 'NONE') {
      throw new CallEngineError('NOT_AN_ADMIN', 'الحساب ليس إداريًا: عيّن دورًا أولًا.', 409);
    }
    const losingAdminRolesWrite = ADMIN_ROLES_WRITE_PERMISSION_NAME
      && !next.includes(ADMIN_ROLES_WRITE_PERMISSION_NAME)
      && holdersOfPermission(this.users, ADMIN_ROLES_WRITE_PERMISSION_NAME).includes(uid);
    if (losingAdminRolesWrite) {
      const others = holdersOfPermission(this.users, ADMIN_ROLES_WRITE_PERMISSION_NAME).filter((holder) => holder !== uid);
      if (others.length === 0) {
        throw new CallEngineError(
          'LAST_PERMISSION_HOLDER_REFUSED',
          'لا يمكن إزالة صلاحية إدارة الأدوار عن آخر حساب يحملها: امنحها لحساب آخر أولًا.',
          409
        );
      }
    }
    user.adminPermissions = next;
    user.updatedAtMs = this.now();
    this.auditLogs.unshift({
      id: this.auditLogs.length + 1,
      action: 'ADMIN_PERMISSIONS_CHANGED',
      actorUid: grantKey(reviewerUid),
      targetId: uid,
      // `approvedBy` is the uid the caller named for the two-person check, recorded so the gap between
      // "a second holder exists" and "a second holder approved" is visible in the trail.
      details: { previous: before, next, adminRole: role, approvedBy: approvedBy || null },
      createdAtMs: this.now()
    });
    return { user: this._publicUser(user), previous: before, next };
  });
};

PostgresLedgerStore.prototype.adminSetUserPermissions = async function adminSetUserPermissions({
  reviewerUid,
  targetUid,
  permissions,
  approvedBy = null
}) {
  const uid = grantKey(targetUid);
  const next = assertGrantList(permissions);
  return this._withTx(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(9102441)'); const found = await c.query('SELECT * FROM users WHERE uid = $1', [uid]); // same key as above, deliberately: the count and the write it guards are serialized
    if (!found.rows[0]) throw new CallEngineError('USER_NOT_FOUND', 'المستخدم غير موجود', 404);
    const target = this._mapUser(found.rows[0]);
    if (!target.adminRole || target.adminRole === 'NONE') {
      throw new CallEngineError('NOT_AN_ADMIN', 'الحساب ليس إداريًا: عيّن دورًا أولًا.', 409);
    }
    const previous = target.adminPermissions || null;
    // The gate is the RESOLVED set, not the stored list: a super admin with no stored list holds
    // ADMIN_ROLES_WRITE implicitly, and gating on `previous` skipped the count for exactly him.
    const targetResolved = resolveAdminPermissions(target);
    if (ADMIN_ROLES_WRITE_PERMISSION_NAME && !next.includes(ADMIN_ROLES_WRITE_PERMISSION_NAME)
      && targetResolved.includes(ADMIN_ROLES_WRITE_PERMISSION_NAME)) {
      // Counted in SQL rather than in memory: the holders are rows, and the treasury is a system row
      // with no sign-in, so it can never be the admin that is left (same rule as LAST_ADMIN_REFUSED).
      const others = await c.query(
        `SELECT count(*)::int AS n FROM users
         WHERE uid <> $1 AND uid <> $2 AND COALESCE(admin_role, 'NONE') <> 'NONE'
           AND (COALESCE(admin_role, 'NONE') = 'SUPER_ADMIN' OR $3 = ANY(COALESCE(admin_permissions, '{}')))`,
        [uid, PLATFORM_TREASURY_UID, ADMIN_ROLES_WRITE_PERMISSION_NAME]
      );
      if (Number(others.rows[0]?.n || 0) === 0) {
        throw new CallEngineError(
          'LAST_PERMISSION_HOLDER_REFUSED',
          'لا يمكن إزالة صلاحية إدارة الأدوار عن آخر حساب يحملها: امنحها لحساب آخر أولًا.',
          409
        );
      }
    }
    const res = await c.query(
      'UPDATE users SET admin_permissions = $2, updated_at = NOW() WHERE uid = $1 RETURNING *',
      [uid, next]
    );
    await c.query(
      `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'ADMIN_PERMISSIONS_CHANGED',$2,$3)`,
      [grantKey(reviewerUid), uid, JSON.stringify({ previous, next, adminRole: target.adminRole, approvedBy: approvedBy || null })]
    );
    return { user: this._mapUser(res.rows[0]), previous, next };
  });
};

// The backfill that makes `admin_permissions` never NULL for an admin, so a rule can read the array
// and nothing else instead of carrying a fourth copy of the role matrix.
//
// Idempotent by construction: it only touches rows whose list is NULL, so a second run updates
// nothing. A row whose role has no preset is reported rather than guessed at - that is the case the
// caller has to see, because it is the one where a silent skip would leave a rule reading NULL.
MemoryLedgerStore.prototype.backfillAdminPermissions = function backfillAdminPermissions() {
  return this._withLock(() => {
    const presets = adminRolePresets();
    const byRole = {};
    const unresolved = [];
    for (const user of this.users.values()) {
      if (!user) continue;
      const role = String(user.adminRole || 'NONE').toUpperCase();
      if (role === 'NONE') continue;
      if (Array.isArray(user.adminPermissions)) continue;
      const preset = presets[role];
      if (!preset) {
        unresolved.push({ uid: user.uid, adminRole: role });
        continue;
      }
      user.adminPermissions = [...preset];
      user.updatedAtMs = this.now();
      byRole[role] = (byRole[role] || 0) + 1;
    }
    return { byRole, unresolved, updated: Object.values(byRole).reduce((n, count) => n + count, 0) };
  });
};

// The body below is a mirror of the memory store's, written in SQL, and it is exercised only by the
// wp3 parity harness - no local test runs it. Read it as a transcription, not as verified behaviour.
PostgresLedgerStore.prototype.backfillAdminPermissions = async function backfillAdminPermissions() {
  const presets = adminRolePresets();
  const byRole = {};
  let updated = 0;
  for (const [role, permissions] of Object.entries(presets)) {
    // `IS NULL` is the whole idempotency: a row that already carries a list - a preset or an edited
    // one - is never rewritten, so running this twice is running it once.
    const res = await this.pool.query(
      'UPDATE users SET admin_permissions = $2, updated_at = NOW() WHERE admin_role = $1 AND admin_permissions IS NULL',
      [role, permissions]
    );
    byRole[role] = res.rowCount || 0;
    updated += res.rowCount || 0;
  }
  const left = await this.pool.query(
    `SELECT uid, admin_role FROM users WHERE COALESCE(admin_role, 'NONE') <> 'NONE' AND admin_permissions IS NULL`
  );
  return { byRole, updated, unresolved: left.rows.map((row) => ({ uid: row.uid, adminRole: row.admin_role })) };
};


/**
 * The buyer's paid-media charge rows, in the ledger's own order (newest first).
 *
 * A row that names no chat or no message is skipped: it cannot be checked against a delivery, and
 * a refund keyed on nothing is not a debt anyone can claim. `refunded` is looked up once per
 * message, because a refund entry names the message and not the stage.
 */
function paidMediaChargeRows(entries, buyerUid) {
  const refunded = new Set();
  for (const entry of entries) {
    if (entry.uid !== buyerUid || !REFUND_ENTRY_TYPES.has(entry.entryType) || !entry.referenceId) continue;
    refunded.add(entry.referenceId);
  }
  const rows = [];
  for (const entry of entries) {
    if (entry.uid !== buyerUid || entry.entryType !== 'GIFT_SENT') continue;
    const { mediaRecovery } = entry.metadata || {};
    if (!mediaRecovery?.chatId || !mediaRecovery?.messageId) continue;
    rows.push({
      chatId: String(mediaRecovery.chatId),
      messageId: String(mediaRecovery.messageId),
      stage: Number(mediaRecovery.stage) || 0,
      coins: -Number(entry.delta),
      refunded: refunded.has(mediaRecovery.messageId)
    });
  }
  return rows;
}
