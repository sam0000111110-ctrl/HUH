import crypto from 'node:crypto';
import { resolveVerifiedContact } from './contactVerification.js'; import { normalizeAdminRole } from './authMiddleware.js'; import { ADMIN_PERMISSIONS as ADMIN_PERMISSION_NAMES, SUPER_ADMIN_EXCLUDED_PERMISSIONS, adminRolePresets, normalizeAdminPermissions, resolveAdminPermissions } from './authMiddleware.js'; const ADMIN_ROLES_WRITE_PERMISSION_NAME = ADMIN_PERMISSION_NAMES.ADMIN_ROLES_WRITE; // one line on purpose: a line of its own shifts every doc citation below it, and this file is cited by address
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { paidMediaRefundPolicy, refundEligibility, PAID_MEDIA_REFUND_MESSAGES } from './paidMediaRefund.js';
import { CallEngineError } from './callEngine.js';
import {
  decryptSensitiveField,
  encryptSensitiveField,
  maskAccountNumber,
  resolveBankEncryptionKey
} from './cryptoFields.js';
import { runMigrations } from './migrator.js';
import { buildPostgresSsl } from './postgresSsl.js';
import { buildPoolConfig, withPgRetry } from './pgResilience.js';
import { ADMIN_PAGE_DEFAULT, pageInMemory } from './adminPaging.js';
import { DEFAULT_GIFT_CATALOG, giftPriceForUser, normalizeGiftCatalog, publicGiftView, resolveGiftPrice } from './gifts.js';
import { DEFAULT_RANK_TIERS, DEFAULT_RANK_WEIGHTS, LEADERBOARD_LIMITS, RANK_LIMITS, computeRankScore, giftDiscountPercentForIndex, resolveRankTier, validateRankTiers } from './ranks.js';
import { BOOST_ENTRY_TYPE, BOOST_ENTRY_TYPES, SUBSCRIPTION_BOOST_ENTRY_TYPE, boostExpiryFrom } from './boost.js';
import {
  AGENT_PAYOUT_METHODS,
  AGENT_REWARD_ENTRY_TYPE,
  AGENT_REWARD_REASONS,
  AGENT_TRANSFER_IN_ENTRY_TYPE,
  AGENT_TRANSFER_OUT_ENTRY_TYPE,
  MAX_REWARD_COINS,
  MAX_REWARD_GIFTS,
  MAX_TRANSFER_COINS,
  normalizeAgentPayoutMethod,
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
import { DELIVERED_PAID_SCOPE } from './mediaQuota.js';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PLATFORM_TREASURY_UID = '__platform__';
export const MIN_PLATFORM_PERCENT = 15;
// The primary agent's cut of an agent's commission share, per primary account (migration 044).
// Sam's model: one rate per primary, set from the admin panel, and the primary takes a small
// percentage of what each agent under him earns.
export const DEFAULT_PRIMARY_CUT_PERCENT = 10;
export const MAX_PRIMARY_CUT_PERCENT = 50;
export const COINS_PER_USD = 250; // $0.0040/coin < net Play proceeds on cheapest pack ($0.004515/coin after 30% Google cut)
export const MIN_PAYOUT_COINS = 500;

export const MEDIA_REFUND_WINDOW_DAYS = 30;
/** Both refund entry types count against the one-refund-per-buyer-per-month cap. */
const REFUND_ENTRY_TYPES = new Set(['MEDIA_TAKEDOWN_REFUND', 'MEDIA_REFUND']);

/** True when a GIFT_SENT giftId belongs to this paid image (single unlock or staged `_sN`). */
export function giftIdBelongsToMedia(giftId, messageId) {
  const gid = String(giftId || '');
  const id = String(messageId || '');
  if (!id) return false;
  if (gid === `media_${id}`) return true;
  const prefix = `media_${id}_s`;
  return gid.startsWith(prefix) && /^\d+$/.test(gid.slice(prefix.length));
}

export const PAYOUT_HOLD_HOURS = 24;
export const PAYOUT_HOLD_MS = PAYOUT_HOLD_HOURS * 60 * 60 * 1000;
// Settlement hold: earnings credited in the last N hours cannot be withdrawn yet (gives refunds,
// chargebacks and abuse review time to land). 0 disables.
export const SETTLEMENT_HOLD_HOURS_DEFAULT = 48;
export function resolveSettlementHoldMs(env = process.env) {
  const raw = env?.PAYOUT_SETTLEMENT_HOLD_HOURS;
  if (raw === undefined || raw === null || String(raw).trim() === '') return SETTLEMENT_HOLD_HOURS_DEFAULT * 3600 * 1000;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return SETTLEMENT_HOLD_HOURS_DEFAULT * 3600 * 1000;
  return Math.floor(n * 3600 * 1000);
}

// Thirty days. Long enough for a finance team that wants a month of chargeback room, short enough
// that a typo cannot hold a host's earnings for a year.
export const MAX_PAYOUT_HOLD_HOURS = 720;

/**
 * The settlement hold the money path applies, in milliseconds.
 *
 * An operator override wins when it is a real number of hours - 0 disables the hold, which the env
 * setting already allows - otherwise the env setting, then its 48-hour default. A deployment that
 * never sets an override keeps exactly the hold it runs today, and the wallet summary and the
 * payout check both come through here, so the number a host is shown and the number the payout is
 * refused against cannot drift apart.
 */
export function resolvePayoutHoldMs({ overrideHours = null, env = process.env } = {}) {
  const override = Number(overrideHours);
  if (overrideHours !== null && overrideHours !== undefined && Number.isFinite(override) && override >= 0) {
    return Math.floor(override * 3600 * 1000);
  }
  return resolveSettlementHoldMs(env);
}

/** Refuse a hold that is not a whole number of hours in range, rather than storing it as written. */
function normalizePayoutHoldHours(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > MAX_PAYOUT_HOLD_HOURS) {
    throw new CallEngineError(
      'INVALID_PAYOUT_HOLD',
      `فترة تسوية الأرباح يجب أن تكون عدداً صحيحاً من الساعات بين 0 و ${MAX_PAYOUT_HOLD_HOURS}`,
      400
    );
  }
  return n;
}

// ==========================================================
// Broadcast badges: config-driven levels from broadcast hours + total views
// ==========================================================
export const MAX_BADGE_LEVELS = 20;
export const MAX_BROADCAST_SESSION_SECONDS = 12 * 60 * 60; // anti-abuse cap per single session
export const MAX_SESSION_JOINS = 1_000_000;
// The first page of the public gift feed keeps the ceiling it always had, so a caller that sends no
// cursor sees exactly what it saw before. The feed used to stop there with no way past it, so a busy
// stream's feed simply ended; a caller that pages with a cursor may ask for a bigger page.
export const MAX_GIFT_FEED_LIMIT = 50;
export const MAX_GIFT_FEED_PAGE = 100;
// Memory store only: how many streams keep a gift aggregate. Postgres keeps the whole history; this
// is the dev/test path, and an unbounded map would grow for the life of the process.
export const MAX_TRACKED_STREAM_TOTALS = 2000;
const TOP_GIFTS_IN_STREAM_TOTALS = 5;
// One definition of what the public may see, shared by the feed and the per-stream totals so the two
// cannot drift: a gift the sender made private is in neither, or in both. Nothing writes a private gift
// today, which is exactly why a second, quietly different rule could sit in the totals and only show up
// the day one exists - and then the totals would publish coins the sender hid while the feed kept them
// back. The SQL constant and the predicate are the same rule for the two stores; every reader of
// gift_events that answers a public question uses one of them.
const GIFT_EVENT_PUBLIC_SQL = 'is_public';
const isPublicGiftEvent = (event) => Boolean(event?.isPublic);
export const BADGE_ADMIN_USERS_LIMIT = 500;

export const DEFAULT_BADGE_LEVELS = Object.freeze([
  { level: 1, nameAr: 'موهبة صاعدة', nameEn: 'Rising Talent', minBroadcastSeconds: 18000, minTotalViews: 100 },
  { level: 2, nameAr: 'مذيع نشيط', nameEn: 'Active Broadcaster', minBroadcastSeconds: 72000, minTotalViews: 500 },
  { level: 3, nameAr: 'نجم الشاشة', nameEn: 'Screen Star', minBroadcastSeconds: 180000, minTotalViews: 2000 },
  { level: 4, nameAr: 'محترف البث', nameEn: 'Broadcast Pro', minBroadcastSeconds: 432000, minTotalViews: 5000 },
  { level: 5, nameAr: 'نجم ذهبي', nameEn: 'Golden Star', minBroadcastSeconds: 1080000, minTotalViews: 15000 },
  { level: 6, nameAr: 'أسطورة محلية', nameEn: 'Local Legend', minBroadcastSeconds: 2160000, minTotalViews: 40000 },
  { level: 7, nameAr: 'أيقونة', nameEn: 'Icon', minBroadcastSeconds: 4320000, minTotalViews: 100000 },
  { level: 8, nameAr: 'سوبر ستار', nameEn: 'Superstar', minBroadcastSeconds: 9000000, minTotalViews: 250000 },
  { level: 9, nameAr: 'أسطورة عالمية', nameEn: 'Global Legend', minBroadcastSeconds: 18000000, minTotalViews: 600000 },
  { level: 10, nameAr: 'ملك البث', nameEn: 'Broadcast King', minBroadcastSeconds: 36000000, minTotalViews: 1500000 }
]);

function toNonNegInt(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.floor(n);
}

export function validateBadgeLevels(levels) {
  if (!Array.isArray(levels) || levels.length === 0 || levels.length > MAX_BADGE_LEVELS) {
    throw new CallEngineError('INVALID_BADGE_LEVELS', `عدد مستويات الشارات يجب أن يكون بين 1 و ${MAX_BADGE_LEVELS}`, 400);
  }
  const seen = new Set();
  const out = [];
  for (const raw of levels) {
    const level = toNonNegInt(raw?.level);
    if (!level || level < 1 || level > MAX_BADGE_LEVELS || seen.has(level)) {
      throw new CallEngineError('INVALID_BADGE_LEVELS', 'أرقام المستويات يجب أن تكون فريدة بين 1 و ' + MAX_BADGE_LEVELS, 400);
    }
    seen.add(level);
    const nameAr = String(raw?.nameAr || '').trim();
    const nameEn = String(raw?.nameEn || '').trim();
    if (!nameAr || nameAr.length > 60 || nameEn.length > 60) {
      throw new CallEngineError('INVALID_BADGE_LEVELS', 'اسم الشارة مطلوب (60 حرف كحد أقصى)', 400);
    }
    const minBroadcastSeconds = toNonNegInt(raw?.minBroadcastSeconds);
    const minTotalViews = toNonNegInt(raw?.minTotalViews);
    if (minBroadcastSeconds === null || minTotalViews === null) {
      throw new CallEngineError('INVALID_BADGE_LEVELS', 'حدود المستوى يجب أن تكون أرقاماً صحيحة غير سالبة', 400);
    }
    out.push({ level, nameAr, nameEn, minBroadcastSeconds, minTotalViews });
  }
  out.sort((a, b) => a.level - b.level);
  for (let i = 1; i < out.length; i += 1) {
    const prev = out[i - 1];
    const cur = out[i];
    if (cur.minBroadcastSeconds < prev.minBroadcastSeconds || cur.minTotalViews < prev.minTotalViews) {
      throw new CallEngineError(
        'INVALID_BADGE_LEVELS',
        `حدود المستوى ${cur.level} يجب ألا تقل عن حدود المستوى ${prev.level} (ترتيب تصاعدي)`,
        400
      );
    }
  }
  return out;
}

export function computeBadgeLevel({ totalBroadcastSeconds = 0, totalViews = 0 } = {}, levels = DEFAULT_BADGE_LEVELS) {
  const hoursOk = Number(totalBroadcastSeconds) || 0;
  const viewsOk = Number(totalViews) || 0;
  let current = 0;
  for (const cfg of levels) {
    if (hoursOk >= cfg.minBroadcastSeconds && viewsOk >= cfg.minTotalViews) {
      current = Math.max(current, cfg.level);
    }
  }
  return current;
}

export function badgeProgress({ totalBroadcastSeconds = 0, totalViews = 0 } = {}, levels = DEFAULT_BADGE_LEVELS) {
  const currentLevel = computeBadgeLevel({ totalBroadcastSeconds, totalViews }, levels);
  const currentBadge = levels.find((l) => l.level === currentLevel) || null;
  const nextBadge = levels.filter((l) => l.level > currentLevel).sort((a, b) => a.level - b.level)[0] || null;
  return {
    currentLevel,
    currentBadge: currentBadge ? { ...currentBadge } : null,
    nextBadge: nextBadge ? { ...nextBadge } : null
  };
}

function sanitizePhoneNumber(value) {
  const digits = String(value || '').replace(/[^0-9+]/g, '').slice(0, 20);
  return digits;
}
export const DAILY_BONUS_COINS = 10;
export const DAILY_CLAIM_COOLDOWN_MS = 24 * 60 * 60 * 1000;
/** How long a rejected age submission must wait before the account may submit again. */
export const AGE_VERIFICATION_RESUBMIT_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/**
 * How many refused birth-date corrections an account may make in a day.
 *
 * The birth date is self-declared and nothing verifies it, so a permanent lock only catches the
 * honest typo: anyone willing to lie types an adult date on the first attempt. The correction is
 * therefore open and carries no penalty - not a lock, not a device rule, not a wait after the first
 * mistake. What is bounded is repetition: a correction that fails again counts, and past the cap the
 * account waits out the window instead of trying dates as fast as the rate limiter allows.
 */
export const AGE_CORRECTION_MAX_ATTEMPTS_PER_WINDOW = 5;
export const AGE_CORRECTION_WINDOW_MS = 24 * 60 * 60 * 1000;

// A provider call is the one part of the age path that costs money per attempt, so it is bounded on
// its own clocks rather than on the correction limit's day. Two windows, because they answer
// different questions. The short one is forgiving: a person correcting a wrong date after an outage
// retries by hand a few times in a few minutes, and ten in ten minutes is far past that. The day one
// is absolute: whatever a loop does, one account cannot cost more than thirty paid calls a day. The
// price of a call is the operator's to fill in when a provider is chosen; this file only bounds the
// count.
export const AGE_PROVIDER_MAX_ATTEMPTS_PER_WINDOW = 10;
export const AGE_PROVIDER_ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
export const AGE_PROVIDER_MAX_ATTEMPTS_PER_DAY = 30;
export const AGE_PROVIDER_ATTEMPT_DAY_MS = 24 * 60 * 60 * 1000;

/** How many reports one account may file in a day, and how many of those may be urgent. */
export const MODERATION_REPORTS_PER_DAY = 20;
// No cap on urgent reports: a safety report is never refused. Kept named so the triage allowance
// and the priority itself stay discoverable.
export const URGENT_REPORTS_PER_DAY = 5;
// Distinct people one account may file a safety report about in a rolling hour before its urgent
// filings are queued behind a moderator. A queued report is still filed: this is triage, not a cap.
export const URGENT_TARGETS_PER_HOUR = 5;

/** Midnight UTC of the day a timestamp falls in, which is the window the report caps count. */
function startOfUtcDay(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}
// Sits above what the three daily missions pay (10 + 10 + 5 = 25) so the most engaged
// users are never told they are at the limit right after doing everything.
export const DAILY_FREE_REWARD_CAP_COINS = 30;

/**
 * The first pack an account buys is credited with a bonus on top of the catalog coins. It is
 * the one lever that gives a free user a reason to make the first purchase, and the ledger
 * already knows whether this token is the account's first.
 */
export const FIRST_PURCHASE_BONUS_PERCENT = 20;
export const FIRST_PURCHASE_BONUS_MAX_COINS = 500;

/**
 * `RANK_GIFT_DISCOUNT_ENABLED=false` turns the rank gift discount off. The money-path tests
 * that pin exact splits run with it off; rankGiftDiscount.test.js covers it switched on.
 */
function resolveRankGiftDiscountEnabled(env) {
  const raw = env && env.RANK_GIFT_DISCOUNT_ENABLED !== undefined
    ? env.RANK_GIFT_DISCOUNT_ENABLED
    : (typeof process !== 'undefined' ? process.env.RANK_GIFT_DISCOUNT_ENABLED : undefined);
  if (raw === undefined || raw === null || raw === '') return true;
  return !/^(0|false|no|off)$/i.test(String(raw).trim());
}

/**
 * `PAYOUT_DESTINATION_TWO_PERSON=true` makes a destination change and the approval of a payout at
 * that destination need two different admins. Off by default, and off means the code path is the one
 * that shipped before this rule existed: nothing is refused for it, and the destination row's
 * changed_by/changed_at are still written (they are a record, not a control).
 */
/**
 * `AGENCIES_ENABLED` gates the agency product, and the gift split is part of that product.
 *
 * It used to gate only the routes: a deployment with a membership row and the flag off still paid a
 * commission, because nothing in the split asked. This reads the same flag the server does, so the
 * split's behaviour is the flag's behaviour.
 */
function resolveAgenciesEnabled(env) {
  const raw = env && env.AGENCIES_ENABLED !== undefined
    ? env.AGENCIES_ENABLED
    : (typeof process !== 'undefined' ? process.env.AGENCIES_ENABLED : undefined);
  return /^(1|true|yes|on)$/i.test(String(raw ?? '').trim());
}

function resolvePayoutDestinationTwoPersonEnabled(env) {
  const raw = env && env.PAYOUT_DESTINATION_TWO_PERSON !== undefined
    ? env.PAYOUT_DESTINATION_TWO_PERSON
    : (typeof process !== 'undefined' ? process.env.PAYOUT_DESTINATION_TWO_PERSON : undefined);
  return /^(1|true|yes|on)$/i.test(String(raw ?? '').trim());
}

/** `FIRST_PURCHASE_BONUS_PERCENT=0` turns the bonus off; anything invalid falls back to 20. */
function resolveFirstPurchaseBonusPercent(env) {
  // A test server passes its own env object, so fall back to the process env when the key is
  // not on it; production always carries the key on the env it was started with.
  const raw = env && env.FIRST_PURCHASE_BONUS_PERCENT !== undefined
    ? env.FIRST_PURCHASE_BONUS_PERCENT
    : (typeof process !== 'undefined' ? process.env.FIRST_PURCHASE_BONUS_PERCENT : undefined);
  if (raw === undefined || raw === null || raw === '') return FIRST_PURCHASE_BONUS_PERCENT;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return FIRST_PURCHASE_BONUS_PERCENT;
  return Math.min(100, Math.floor(parsed));
}

export const ALLOWED_CLIENT_SPEND_ENTRY_TYPES = new Set([
  'MATCH_SPEND',
  'BOOST_PROFILE'
]);

// Entry types only the server may post. Call minute charges are computed from the
// authoritative call clock (acceptedAt) and must never be trusted from a client.
export const SERVER_ONLY_SPEND_ENTRY_TYPES = new Set([
  'CALL_MINUTE_CHARGE'
]);

const SPEND_DESCRIPTIONS = Object.freeze({
  MATCH_SPEND: 'مطابقة عشوائية',
  CALL_MINUTE_CHARGE: 'رسوم دقائق مكالمة',
  BOOST_PROFILE: 'تعزيز الظهور في المنصة'
});

// A paid image is the least trusted purchase in the app: an unseen picture, from a stranger,
// with no preview. At 5000 coins one image cost more than eight top-tier gifts (600 each) and
// roughly $32-45, which is not a price a first-time buyer can be asked to trust. 1000 keeps a
// seller's room to charge a premium (about $6.50-9.00) while staying inside the gift ceiling's
// order of magnitude.
export const MAX_PAID_MEDIA_COINS = 1000;

// The gift prices as shipped. NOT a pricing source any more: gifts are priced from the live
// `gift_catalog` table (admin panel). This constant stays as the reference the seeded catalog
// is checked against, so a seed change that silently re-prices an existing gift is caught.
/**
 * One row of the creator leaderboard, built from the score the tier table already uses. Every
 * field is a fact this server holds: a position, a display name, a country code, the score and
 * the tier it resolves to. There is no follower count and no live badge because nothing here
 * computes either, and a made-up number is worse than a missing one.
 */
function shapeLeaderboardEntry({ uid, displayName, countryCode, score, position }, tiers) {
  const resolved = resolveRankTier(score, tiers);
  return {
    position,
    uid,
    displayName: String(displayName || '').slice(0, 60),
    countryCode: String(countryCode || '').slice(0, 4),
    tier: resolved.tier,
    tierName: resolved.name,
    tierNameEn: resolved.nameEn || '',
    score: resolved.score
  };
}

/** The page plus the caller's own position, and the floor below which there is no ranking. */
function shapeLeaderboardResponse({ entries, totalRanked, me }) {
  return {
    entries,
    totalRanked,
    minimumRequired: LEADERBOARD_LIMITS.minimumRanked,
    rankable: totalRanked >= LEADERBOARD_LIMITS.minimumRanked,
    me: me || null
  };
}

/** A page size for the leaderboard that the caller cannot push past. */
function clampLeaderboardLimit(limit) {
  const n = Math.floor(Number(limit));
  if (!Number.isFinite(n) || n <= 0) return LEADERBOARD_LIMITS.defaultLimit;
  return Math.min(LEADERBOARD_LIMITS.maxLimit, n);
}

export const SERVER_GIFT_CATALOG = Object.freeze({
  gift_rose: Object.freeze({ giftId: 'gift_rose', name: 'وردة حمراء 🌹', coinsCost: 5 }),
  gift_heart: Object.freeze({ giftId: 'gift_heart', name: 'قلب نيون 💖', coinsCost: 15 }),
  gift_crown: Object.freeze({ giftId: 'gift_crown', name: 'تاج الملوك 👑', coinsCost: 50 }),
  gift_diamond: Object.freeze({ giftId: 'gift_diamond', name: 'ماسة زرقاء 💎', coinsCost: 100 }),
  gift_car: Object.freeze({ giftId: 'gift_car', name: 'سيارة رياضية 🏎️', coinsCost: 300 }),
  gift_rocket: Object.freeze({ giftId: 'gift_rocket', name: 'صاروخ الفضاء 🚀', coinsCost: 600 })
});

export const SERVER_MISSION_CATALOG = Object.freeze({
  mission_stream: Object.freeze({
    missionId: 'mission_stream',
    rewardCoins: 10,
    requiredActivity: 'STREAM_WATCHED',
    minCount: 1,
    description: 'مشاهدة البث المباشر'
  }),
  mission_matches: Object.freeze({
    missionId: 'mission_matches',
    rewardCoins: 10,
    requiredActivity: 'MATCH_COMPLETED',
    minCount: 1,
    description: 'إجراء مطابقة عشوائية'
  }),
  mission_gifts: Object.freeze({
    missionId: 'mission_gifts',
    // Below the cheapest gift in SERVER_GIFT_CATALOG on purpose: at 5 the mission paid for the rose
    // that earned it, so the day's gift mission was free coins for no net spend (more than free with
    // a rank discount). The relationship, not the number, is what the test pins.
    rewardCoins: 3,
    requiredActivity: 'GIFT_SENT',
    minCount: 1,
    description: 'إرسال هدية تشجيعية'
  })
});

export const DEFAULT_ECONOMY_CONFIG = Object.freeze({
  hostCommissionPercent: 50,
  agentCommissionPercent: 20,
  platformCommissionPercent: 30,
  minPlatformPercent: MIN_PLATFORM_PERCENT,
  coinsPerUsd: COINS_PER_USD,
  minPayoutCoins: MIN_PAYOUT_COINS,
  payoutHoldHours: PAYOUT_HOLD_HOURS,
  dailyFreeRewardCapCoins: DAILY_FREE_REWARD_CAP_COINS,
  // The rate the send-coins option quotes, and nothing else. It is deliberately not `coinsPerUsd`:
  // that field reads a non-positive value as unset and answers a 250 default, so a rate that has to
  // be nullable cannot live there. Null means the option is not priced, and a transfer is refused
  // until an operator sets one.
  coinTransferCoinsPerUsd: null
});

/**
 * A feed cursor names the last row of the page just read: `<createdAtMs>:<giftEventId>`. It is
 * opaque to the client and echoed back as `nextCursor`. Anything unparseable reads as "start from
 * the newest", which is what a first request sends anyway.
 */
function normalizeGiftFeedCursor(value) {
  if (!value) return null;
  if (typeof value === 'object') {
    const at = Number(value.createdAtMs);
    const id = String(value.id || '');
    return Number.isFinite(at) && id ? { createdAtMs: at, id } : null;
  }
  const text = String(value);
  const sep = text.indexOf(':');
  if (sep <= 0) return null;
  const at = Number(text.slice(0, sep));
  const id = text.slice(sep + 1);
  return Number.isFinite(at) && id ? { createdAtMs: at, id } : null;
}

function generateReferralCode(uid) {
  const hash = crypto.createHash('sha256').update(String(uid)).digest('hex').slice(0, 6).toUpperCase();
  return `HUH-${hash}`;
}

function hashDeviceId(deviceId) {
  const raw = String(deviceId || '').trim();
  if (!raw) return null;
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

// The daily bonus has a per-device ceiling. A missing device id used to skip that ceiling, which made
// "no header" the cheapest way around it. Fail closed instead: no device id, no bonus. Both stores go
// through here so the rule cannot drift between them.
function requireDeviceHash(deviceId) {
  const deviceHash = hashDeviceId(deviceId);
  if (!deviceHash) {
    throw new CallEngineError('DEVICE_ID_REQUIRED', 'معرّف الجهاز مطلوب لاستلام المكافأة اليومية.', 400);
  }
  return deviceHash;
}

export function normalizeDigits(input) {
  return String(input || '').replace(/[٠-٩]/g, (ch) => String(ch.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (ch) => String(ch.charCodeAt(0) - 0x06F0));
}

export function computeExactAgeFromDob(dobInput, nowMs = Date.now()) {
  const normalized = normalizeDigits(String(dobInput || '').trim());
  const match = normalized.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    throw new CallEngineError('INVALID_DOB', 'يرجى إدخال تاريخ الميلاد بصيغة صحيحة (YYYY-MM-DD)', 400);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) {
    throw new CallEngineError('INVALID_DOB', 'تاريخ الميلاد المدخل غير صالح.', 400);
  }
  const dobDate = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
  if (
    dobDate.getUTCFullYear() !== year ||
    dobDate.getUTCMonth() !== month - 1 ||
    dobDate.getUTCDate() !== day
  ) {
    throw new CallEngineError('INVALID_DOB', 'اليوم غير مطابق للشهر المحدد.', 400);
  }
  if (dobDate.getTime() > nowMs) {
    throw new CallEngineError('INVALID_DOB', 'لا يمكن أن يكون تاريخ الميلاد في المستقبل.', 400);
  }
  const nowDate = new Date(nowMs);
  let ageYears = nowDate.getUTCFullYear() - year;
  const nowMonth = nowDate.getUTCMonth() + 1;
  const nowDay = nowDate.getUTCDate();
  if (nowMonth < month || (nowMonth === month && nowDay < day)) {
    ageYears -= 1;
  }
  return {
    normalizedDob: normalized,
    ageYears,
    isAdult: ageYears >= 18
  };
}

/**
 * Ten distinct people reporting one account inside seven days, not counting dismissed reports. The
 * window is a week because a pile-on repeats: a group whose first wave did not land comes back the
 * next day, and a 24-hour window would miss it. Thirty days would keep disputes moderation already
 * saw accumulating toward a ban nobody re-examined.
 */
export const REPORT_THRESHOLD_BAN = Object.freeze({
  distinctReporters: 10,
  windowMs: 7 * 24 * 60 * 60 * 1000
});

const VALID_USER_STATUSES = new Set(['ACTIVE', 'SUSPENDED', 'BANNED']);
export const VALID_ADMIN_ROLES = new Set(['NONE', 'SUPER_ADMIN', 'FINANCE_ADMIN', 'MODERATION_ADMIN', 'AGENCY_MANAGER']);

/**
 * `authMiddleware.normalizeAdminRole`, under the name this module's callers use: one rule, one list of
 * roles. An unrecognised or blank role is NONE, and `isAdmin` is never consulted - a bare boolean is
 * not a role. VALID_ADMIN_ROLES above is the store's own list for the admin role write paths.
 */
export function resolveAdminRoleSync(rawRole) {
  // Delegated, not copied: two lists of the same five roles drifted apart silently until #937.
  return normalizeAdminRole(rawRole);
}

export function assertAccountActive(user) {
  if (!user) {
    throw new CallEngineError('USER_NOT_FOUND', 'الحساب غير موجود', 404);
  }
  if (user.deletedAt) {
    throw new CallEngineError('ACCOUNT_DELETED', 'هذا الحساب محذوف', 403);
  }
  if (user.status === 'BANNED') {
    throw new CallEngineError('ACCOUNT_BANNED', 'تم حظر هذا الحساب نهائياً لمخالفة سياسات المنصة.', 403, {
      status: 'BANNED',
      reason: user.statusReason || null
    });
  }
  if (user.status === 'SUSPENDED') {
    throw new CallEngineError('ACCOUNT_SUSPENDED', 'تم إيقاف هذا الحساب مؤقتاً من قِبل الإدارة.', 403, {
      status: 'SUSPENDED',
      reason: user.statusReason || null
    });
  }
}

/**
 * A gift moves money to the recipient, so the recipient has to be able to hold it.
 *
 * The existence check that stops a gift to a ghost account only asked for `deleted_at IS NULL`,
 * which a banned or suspended account passes - it went on collecting host earnings while it could
 * not spend or withdraw them. A block is the same kind of fact: it was stored by blockUser and the
 * money path never asked. Both are refused here, before anything moves.
 */
export function assertGiftRecipientEligible({ recipient, blocked = false }) {
  const status = String(recipient?.status || '').toUpperCase();
  if (status === 'BANNED' || status === 'SUSPENDED') {
    throw new CallEngineError('RECIPIENT_NOT_ACTIVE', 'لا يمكن إرسال الهدية لهذا الحساب لأنه موقوف أو محظور', 403, { status });
  }
  if (blocked) {
    throw new CallEngineError('GIFT_BLOCKED', 'لا يمكن إرسال الهدية لهذا المستخدم', 403);
  }
}

export function assertAdultVerified(user) {
  assertAccountActive(user);
  if (user.underageLocked) {
    throw new CallEngineError('UNDERAGE_LOCKED', 'تم قفل هذا الحساب لعدم استيفاء الحد الأدنى للعمر (+18 سنة).', 403);
  }
  if (!user.ageVerified && resolveAdminRoleSync(user.adminRole) === 'NONE') {
    throw new CallEngineError('AGE_VERIFICATION_REQUIRED', 'يلزم توثيق العمر (+18) واعتماده قبل استخدام هذه الميزة.', 403);
  }
}

/**
 * The platform's floor, as a number the money path can use.
 *
 * `MIN_PLATFORM_PERCENT` is the floor in code and `economy_config.min_platform_percent` is the
 * published one; the console computes its commission ceiling from the published column (H155). If
 * the two disagree the console offers a split the server then refuses, which is a config the
 * server does not enforce. Migration 019 puts a CHECK on the column, and this is the guard for a
 * row written before that constraint existed: a value below the floor reads as the floor, so the
 * number that is published is the number that is enforced.
 */
export function normalizeMinPlatformPercent(raw) {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n < MIN_PLATFORM_PERCENT || n > 100) return MIN_PLATFORM_PERCENT;
  return n;
}

function validateCommissionPair(hostPct, agentPct, minPlatformPercent = MIN_PLATFORM_PERCENT) {
  const floor = normalizeMinPlatformPercent(minPlatformPercent);
  const h = Number(hostPct);
  const a = Number(agentPct);
  if (!Number.isInteger(h) || h < 10 || h > 75) {
    throw new CallEngineError('INVALID_COMMISSION', 'نسبة عمولة المضيف يجب أن تكون بين 10% و 75%', 400);
  }
  if (!Number.isInteger(a) || a < 5 || a > 50) {
    throw new CallEngineError('INVALID_COMMISSION', 'نسبة عمولة الوكيل يجب أن تكون بين 5% و 50%', 400);
  }
  if (h + a > 100 - floor) {
    throw new CallEngineError(
      'INVALID_COMMISSION_SPLIT',
      `مجموع عمولة المضيف والوكيل (${h + a}%) يتجاوز الحد الأقصى المسموح (${100 - floor}%) لضمان حصة المنصة (${floor}% على الأقل).`,
      400
    );
  }
  return {
    hostCommissionPercent: h,
    agentCommissionPercent: a,
    platformCommissionPercent: 100 - h - a
  };
}

export function computeRevenueSplit({ cost, hostCommissionPercent, agentCommissionPercent, hasAgent, minPlatformPercent = MIN_PLATFORM_PERCENT }) {
  const floor = normalizeMinPlatformPercent(minPlatformPercent);
  const safeHostPct = Math.max(10, Math.min(75, Number(hostCommissionPercent || 50)));
  const maxAgentPct = Math.max(0, 100 - floor - safeHostPct);
  const safeAgentPct = hasAgent ? Math.max(0, Math.min(maxAgentPct, Math.min(50, Number(agentCommissionPercent || 20)))) : 0;

  const hostShare = Math.floor((cost * safeHostPct) / 100);
  const agentShare = hasAgent ? Math.floor((cost * safeAgentPct) / 100) : 0;
  const platformShare = cost - hostShare - agentShare;
  // What the ceiling did, so a caller can record it. A pair that was written before the ceiling was
  // checked - or by a path that does not check - is paid at the rate the ceiling allows, and the
  // clip is reported rather than applied in silence. The gift is never refused for it: the buyer is
  // not a party to two agents' rates.
  const agentRateRequested = hasAgent ? Number(agentCommissionPercent || 20) : 0;
  return {
    hostShare,
    agentShare,
    platformShare,
    agentRateApplied: safeAgentPct,
    agentRateRequested,
    clipped: hasAgent && agentRateRequested > safeAgentPct
  };
}

/**
 * The highest agent rate the split will pay without clipping it, for a given host rate.
 *
 * This is the same arithmetic computeRevenueSplit applies (`min(50, 100 - floor - host)`), lifted out
 * so the admin endpoint can refuse a rate the split would silently reduce. It has to be the same
 * function, not a second copy of the rule: a check that disagrees with the payment by one point is
 * the defect it is meant to prevent.
 */
export function agentRateCeiling(hostCommissionPercent, minPlatformPercent = MIN_PLATFORM_PERCENT) {
  const floor = normalizeMinPlatformPercent(minPlatformPercent);
  const safeHostPct = Math.max(10, Math.min(75, Number(hostCommissionPercent || 50)));
  return Math.max(0, Math.min(50, 100 - floor - safeHostPct));
}

/** The stored cut, read. 0 is a real setting; a missing value is the shipped default. */
export function readPrimaryCutPercent(raw) {
  if (raw === null || raw === undefined || raw === '') return DEFAULT_PRIMARY_CUT_PERCENT;
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_PRIMARY_CUT_PERCENT;
  return Math.max(0, Math.min(MAX_PRIMARY_CUT_PERCENT, Math.floor(n)));
}

/**
 * Split an agent's share between the primary above the agent and the agent itself.
 *
 * The primary's cut is floored and the agent keeps the remainder, so the two rows always sum to the
 * share the split computed. The withdrawable side follows the same floor: the primary's withdrawable
 * part is floored from its own share, and the agent's is the remainder of the share's withdrawable
 * part, so neither side can be credited a coin the other lost to rounding.
 */
export function splitAgentShare({ agentShare, withdrawableShare, primaryCutPercent }) {
  const cut = readPrimaryCutPercent(primaryCutPercent);
  const primaryShare = Math.floor((agentShare * cut) / 100);
  const agentRemainder = agentShare - primaryShare;
  const primaryWithdrawable = Math.floor((withdrawableShare * cut) / 100);
  return {
    primaryShare,
    agentShare: agentRemainder,
    primaryWithdrawable,
    agentWithdrawable: withdrawableShare - primaryWithdrawable
  };
}

function sanitizeSpendDescription(entryType, rawDescription) {
  const base = SPEND_DESCRIPTIONS[entryType] || 'خصم نقاط';
  const suffix = String(rawDescription || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60);
  return suffix ? `${base} — ${suffix}` : base;
}

function createEphemeralKey() {
  return crypto.randomBytes(32);
}

export const CHILD_SAFETY_REASON = 'CHILD_SAFETY';
export const SAFETY_CASE_STEPS = Object.freeze(['CONTENT_HIDDEN', 'EVIDENCE_NOTED', 'EXTERNAL_REPORT_FILED']);
export function isChildSafetyReport({ reportType, reason }) {
  const norm = (v) => String(v || '').trim().toUpperCase();
  return norm(reportType) === CHILD_SAFETY_REASON || norm(reason) === CHILD_SAFETY_REASON;
}
function cleanSafetyReference(value) {
  return String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
}

/**
 * The payout floor and the coin-to-dollar rate, taken from the economy config with the module
 * constants as the fallback for a missing or nonsensical value.
 *
 * Both fields are published to the app through the pricing view, so an operator can change them
 * without a deploy - but the payout path used the constants directly, which meant a configured
 * floor or rate was advertised to users and never enforced on the money that actually left.
 */
function payoutTerms(config = {}) {
  const minPayoutCoins = Number(config.minPayoutCoins);
  const coinsPerUsd = Number(config.coinsPerUsd);
  return {
    minPayoutCoins: Number.isFinite(minPayoutCoins) && minPayoutCoins > 0 ? Math.floor(minPayoutCoins) : MIN_PAYOUT_COINS,
    coinsPerUsd: Number.isFinite(coinsPerUsd) && coinsPerUsd > 0 ? coinsPerUsd : COINS_PER_USD
  };
}

/**
 * What Google actually charged, when the receipt reports it. Google's ProductPurchase resource
 * (androidpublisher v3, purchases.products.get) carries no price field at all, so in practice this
 * is null and the row records the server catalog price instead, marked as such. Both halves resolve
 * the amount here so a row never claims a charge nobody observed.
 */
export function resolveIapAmount({ priceUsd = 0, amountMicros = null, currencyCode = null }) {
  const micros = Number(amountMicros);
  const currency = typeof currencyCode === 'string' ? currencyCode.trim().toUpperCase() : '';
  if (amountMicros != null && Number.isFinite(micros) && micros >= 0 && /^[A-Z]{3}$/.test(currency)) {
    return { amountMicros: Math.round(micros), currencyCode: currency, amountSource: 'google_play' };
  }
  return {
    amountMicros: Math.round(Number(priceUsd || 0) * 1_000_000),
    currencyCode: 'USD',
    amountSource: 'catalog_usd'
  };
}

/**
 * Report targets that are not people.
 *
 * The delivered-paid ceiling is filed under a storage scope, and a report about a scope is not a
 * report about an account: applying SUSPEND_USER to it used to answer 200 with nobody suspended
 * while the report left the queue, which reads as a breach that had been dealt with. The decision
 * belongs here rather than on the admin screen, which offers the same buttons for every report type.
 */
const ACCOUNTLESS_REPORT_TARGETS = new Set([DELIVERED_PAID_SCOPE]);

function assertActionAppliesToReport(rep, actionTaken) {
  if (!BAN_OR_SUSPEND_ACTIONS.has(actionTaken)) return;
  const target = String(rep?.targetUserId || '');
  if (target && !ACCOUNTLESS_REPORT_TARGETS.has(target)) return;
  throw new CallEngineError(
    'ACTION_NOT_APPLICABLE',
    'هذا البلاغ ليس عن حساب، ولا يمكن إيقافه أو حظره',
    400
  );
}

/**
 * A key that comes back with different money is not a resend of the same attempt, it is a second
 * attempt wearing the first one's key. Answering it with the stored request would tell a host their
 * new withdrawal went through while the screen showed a different amount, so it is refused and the
 * app starts a fresh attempt with a fresh key.
 */
function assertSamePayoutAttempt({ same }) {
  if (!same) {
    throw new CallEngineError('IDEMPOTENCY_KEY_REUSED', 'هذا المفتاح استُخدم لطلب سحب ببيانات مختلفة', 409);
  }
}

// ---------------------------------------------------------------------------------------------
// Agency invites: how a real account becomes a secondary agent.
//
// A sub-agent used to be a uid this server minted, which no auth record ever existed for. An invite
// is the replacement: an offer addressed to one contact, carrying the rate, decided by the invitee in
// their own account. The membership is written at accept time against the account that accepted, so
// the account that earns is the account that signed in and agreed.
// ---------------------------------------------------------------------------------------------

/** How long an offer stands before it is refused as stale. Overridable so a test can expire one. */
const AGENCY_INVITE_TTL_DAYS = 14;

/** How many open offers one account may hold. A bound, not a product decision: it stops an agency
 *  turning the invite endpoint into an SMS cannon against numbers it does not own. */
const MAX_OPEN_AGENCY_INVITES = 50;

function resolveAgencyInviteTtlMs(env) {
  const raw = env && env.AGENCY_INVITE_TTL_DAYS !== undefined
    ? env.AGENCY_INVITE_TTL_DAYS
    : (typeof process !== 'undefined' ? process.env.AGENCY_INVITE_TTL_DAYS : undefined);
  if (raw === undefined || raw === null || raw === '') return AGENCY_INVITE_TTL_DAYS * 24 * 60 * 60 * 1000;
  const days = Number(raw);
  if (!Number.isFinite(days) || days <= 0) return AGENCY_INVITE_TTL_DAYS * 24 * 60 * 60 * 1000;
  return Math.floor(days * 24 * 60 * 60 * 1000);
}

/**
 * A uid this server minted for a sub-agent before the invite flow existed.
 *
 * `recruitSubAgent` wrote `sub_<10 hex>` when no real account was named, and nothing ever created an
 * auth record for it, so it can never sign in. Rows carrying that prefix are attribution records and
 * nothing else: commission still accrues to them and the split is unchanged, but nothing may treat one
 * as an account - it cannot accept an invite, hold a payout destination, or be shown as a person.
 *
 * The prefix is the marker rather than a column, because the prefix is what the mint wrote; a second
 * copy of that fact could disagree with the first, and the row whose marker says "real account" while
 * its uid says otherwise is the one that would be paid into a hole. A Firebase uid never contains an
 * underscore, so a uid beginning `sub_` cannot be one a person signed in with.
 */
export function isLegacyMintedUid(uid) {
  return /^sub_[0-9a-z-]{1,40}$/i.test(String(uid || ''));
}

/** One phone, however it was typed: `00` is how the same number is written in much of the world. */
function normalizeInvitePhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  const national = digits.startsWith('00') ? digits.slice(2) : digits;
  return national ? `+${national}` : '';
}

function normalizeInviteEmail(raw) {
  return String(raw || '').trim().toLowerCase();
}

/**
 * The contact an invite is addressed to, or a refusal.
 *
 * Only what delivering the invite needs is kept, and a contact that cannot reach anybody is refused
 * here rather than stored as a row nobody will ever see. An address is also the proof of ownership at
 * accept time, so a shape that could match two different people is not one this will store.
 */
function normalizeInviteContact({ inviteePhone = '', inviteeEmail = '' } = {}) {
  const phone = normalizeInvitePhone(inviteePhone);
  const email = normalizeInviteEmail(inviteeEmail);
  if (phone) {
    const digits = phone.slice(1);
    if (digits.length < 8 || digits.length > 15) {
      throw new CallEngineError('INVALID_INVITE_CONTACT', 'رقم الهاتف غير صالح', 400);
    }
    return { phone, email: '' };
  }
  if (email) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 254) {
      throw new CallEngineError('INVALID_INVITE_CONTACT', 'البريد الإلكتروني غير صالح', 400);
    }
    return { phone: '', email };
  }
  throw new CallEngineError('INVALID_INVITE_CONTACT', 'رقم الهاتف أو البريد الإلكتروني مطلوب لإرسال الدعوة', 400);
}

/** The rate on an invite is a money term: a whole number of points, inside the range an agent rate
 *  may hold at all. The ceiling for this particular agency is checked against its own subtree. */
function normalizeInviteRate(raw) {
  const rate = Number(raw);
  if (!Number.isFinite(rate) || !Number.isInteger(rate) || rate < 5 || rate > 50) {
    throw new CallEngineError('INVALID_COMMISSION_RATE', 'نسبة العمولة يجب أن تكون رقماً صحيحاً بين 5 و50', 400);
  }
  return rate;
}

/** What the app may see of an invite. Never carries the token, and carries the contact only because
 *  the row was built from a contact the inviter typed. */
function publicAgencyInvite(row) {
  return {
    id: row.id,
    agencyId: row.agencyId,
    inviterUid: row.inviterUid,
    inviteePhone: row.inviteePhone,
    inviteeEmail: row.inviteeEmail,
    commissionPercent: row.commissionPercent,
    state: row.state,
    createdAtMs: row.createdAtMs,
    expiresAtMs: row.expiresAtMs,
    decidedAtMs: row.decidedAtMs ?? null,
    acceptedUid: row.acceptedUid ?? null
  };
}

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
    this.bankKey = resolveBankEncryptionKey(env, createEphemeralKey());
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
    // The destination a human confirmed for each account, keyed by uid. Written only by an approval
    // or payment of a payout request, or by the admin change route - never by a request body.
    this.confirmedPayoutDestinations = new Map();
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
    this.agentPayoutMethods = new Map(); // uid -> { method, label, note, setBy, setAtMs }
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
    if (!user) {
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
    return { user: this.users.get(safeUid), wallet: this.wallets.get(safeUid) };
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

  // A payout destination is the holder's name, the bank and the account number together: any one of
  // them changing sends the money somewhere else. Compared on the decrypted number, because the
  // stored form is encrypted and two encryptions of the same number do not match as strings.
  _destinationMatchesSync(confirmed, { bankAccountHolder, bankName, ibanOrAccount }) {
    if (!confirmed) return false;
    return String(confirmed.bankAccountHolder || '').trim() === String(bankAccountHolder || '').trim() &&
      String(confirmed.bankName || '').trim() === String(bankName || '').trim() &&
      String(decryptSensitiveField(confirmed.ibanOrAccount, this.bankKey) || '').trim() === String(ibanOrAccount || '').trim();
  }

  _confirmDestinationSync({ uid, actorUid, bankAccountHolder, bankName, ibanOrAccount, reason = null, viaAdmin = false }) {
    const previous = this.confirmedPayoutDestinations.get(uid) || null;
    // Re-confirming the same destination is what an approval of an unchanged request is, and it
    // writes no row: a trail where every approval says "changed" hides the one that did.
    if (this._destinationMatchesSync(previous, { bankAccountHolder, bankName, ibanOrAccount })) {
      return previous;
    }
    const rawIban = String(ibanOrAccount).trim();
    // Who moved the destination, when it was moved by an admin. The two-person rule reads this, so
    // it is written only here and only for an admin change of an existing destination: a first
    // confirmation changes nothing, and an approval clearing the change is not a change of its own.
    const changedByUid = viaAdmin && previous ? String(actorUid || '') : null;
    const next = {
      bankAccountHolder: String(bankAccountHolder).trim(),
      bankName: String(bankName).trim(),
      ibanOrAccount: encryptSensitiveField(rawIban, this.bankKey),
      ibanMasked: maskAccountNumber(rawIban),
      confirmedAtMs: this.now(),
      confirmedBy: actorUid,
      changedByUid,
      changedAtMs: changedByUid ? this.now() : null
    };
    this.confirmedPayoutDestinations.set(uid, next);
    this._auditSync({
      actorUid,
      action: previous ? 'PAYOUT_DESTINATION_CHANGED' : 'PAYOUT_DESTINATION_CONFIRMED',
      targetId: uid,
      details: {
        previousHolder: previous ? previous.bankAccountHolder : null,
        previousBank: previous ? previous.bankName : null,
        previousMasked: previous ? previous.ibanMasked : null,
        newHolder: next.bankAccountHolder,
        newBank: next.bankName,
        newMasked: next.ibanMasked,
        reason
      }
    });
    return next;
  }

  async setConfirmedPayoutDestination({ actorUid, uid, bankAccountHolder, bankName, ibanOrAccount, reason }) {
    return this._withLock(() => {
      const user = this.users.get(String(uid || '').trim());
      if (!user) throw new CallEngineError('USER_NOT_FOUND', 'لا يوجد حساب بهذا المعرّف.', 404);
      if (!bankAccountHolder || !bankName || !ibanOrAccount) {
        throw new CallEngineError('MISSING_BANK_DETAILS', 'بيانات الحساب البنكي/التحويل مطلوبة بالكامل', 400);
      }
      // Required, not optional: a destination change is the one payout action whose reason nobody
      // can reconstruct afterwards.
      const why = String(reason || '').trim();
      if (!why) {
        throw new CallEngineError('PAYOUT_DESTINATION_REASON_REQUIRED', 'سبب تغيير وجهة التحويل مطلوب', 400);
      }
      const confirmed = this._confirmDestinationSync({
        uid: user.uid,
        actorUid,
        bankAccountHolder,
        bankName,
        ibanOrAccount,
        reason: why,
        viaAdmin: true
      });
      return {
        uid: user.uid,
        destination: {
          bankAccountHolder: confirmed.bankAccountHolder,
          bankName: confirmed.bankName,
          ibanMasked: confirmed.ibanMasked,
          confirmedAtMs: confirmed.confirmedAtMs,
          confirmedBy: confirmed.confirmedBy
        }
      };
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
    const masked = reqItem.ibanMasked || maskAccountNumber(reqItem.ibanOrAccount);
    return {
      id: reqItem.id,
      uid: reqItem.uid,
      // The reviewer decides on a payout for a person who may no longer have an account. The row
      // carries that state so the decision is made knowing it, instead of the queue looking normal.
      accountDeleted: Boolean(this.users.get(reqItem.uid)?.deletedAt),
      // Whether this request's destination is the one a human confirmed for the account. False on a
      // first payout means the reviewer is the first person to see this destination, which is the
      // whole reason the queue carries the flag.
      destinationVerified: this._destinationMatchesSync(this.confirmedPayoutDestinations.get(reqItem.uid) || null, {
        bankAccountHolder: reqItem.bankAccountHolder,
        bankName: reqItem.bankName,
        ibanOrAccount: decryptSensitiveField(reqItem.ibanOrAccount, this.bankKey)
      }),
      // The name at read time, not the one the row was written with: the operator's question is
      // "who am I paying", and a name frozen at request time goes stale the moment it is corrected.
      // The Postgres reads answer the same way, by joining users.
      displayName: this.users.get(reqItem.uid)?.displayName || '',
      amountCoins: reqItem.amountCoins,
      usdEquivalentCents: reqItem.usdEquivalentCents,
      payoutMethod: reqItem.payoutMethod,
      bankAccountHolder: reqItem.bankAccountHolder,
      bankName: reqItem.bankName,
      ibanOrAccount: masked,
      ibanMasked: masked,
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
      payoutHoldHours: Math.round(this._payoutHoldMs() / 3600000)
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
      return { ...this.economyConfig };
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
      const { user, wallet } = this._ensureUserSync(input);
      return { user: this._publicUser(user), wallet: { ...wallet } };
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

  /** How this agent is paid, as the operator set it. Null until an operator sets one. */
  async getAgentPayoutMethod(uid) {
    return this._withLock(() => {
      this._requireAgentRewardsSync();
      const record = this.agentPayoutMethods.get(String(uid || '').trim());
      return record ? { ...record } : null;
    });
  }

  /**
   * The payout route for one agent, set in the admin panel.
   *
   * The money still leaves through the manual payout that already exists; this is the record of
   * which route was promised to this agent, so the operator paying by hand does not have to
   * remember. A reason is required for the same reason a destination change needs one: nobody can
   * reconstruct afterwards why an account was paid one way rather than another.
   */
  async setAgentPayoutMethod({ actorUid = '', uid, method, label = '', note = '', reason }) {
    return this._withLock(() => {
      this._requireAgentRewardsSync();
      const targetUid = String(uid || '').trim();
      const { user } = this._ensureUserSync({ uid: targetUid });
      if (!user || user.deletedAt) throw new CallEngineError('USER_NOT_FOUND', 'لا يوجد حساب بهذا المعرّف.', 404);
      if (user.isAgent !== true) {
        throw new CallEngineError('PAYOUT_METHOD_TARGET_NOT_AGENT', 'طريقة السحب تُسجّل لحساب وكيل فقط', 409);
      }
      const normalized = normalizeAgentPayoutMethod(method);
      if (!normalized) {
        throw new CallEngineError('INVALID_PAYOUT_METHOD', 'طريقة السحب غير معروفة', 400, { allowed: AGENT_PAYOUT_METHODS });
      }
      const why = String(reason || '').trim();
      if (!why) {
        throw new CallEngineError('PAYOUT_METHOD_REASON_REQUIRED', 'سبب تحديد طريقة السحب مطلوب', 400);
      }
      const record = {
        uid: targetUid,
        method: normalized,
        label: String(label || '').trim().slice(0, 120),
        note: normalizeRewardNote(note),
        setBy: String(actorUid || ''),
        setAtMs: this.now()
      };
      this.agentPayoutMethods.set(targetUid, record);
      // The label may hold a phone number or an account nickname, so the audit row records that one
      // was set, not what it says.
      this._auditSync({
        actorUid: String(actorUid || ''),
        action: 'AGENT_PAYOUT_METHOD_SET',
        targetId: targetUid,
        details: { method: normalized, hasLabel: record.label !== '', reason: why }
      });
      return { ...record };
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

      const deviceHash = hashDeviceId(deviceId);
      if (deviceHash) {
        const devRec = this.deviceDailyClaims.get(`${deviceHash}:${dayKey}`) || { lastDailyClaimMs: 0, freeCoinsClaimed: 0 };
        if (devRec.freeCoinsClaimed + rewardCoins > this.economyConfig.dailyFreeRewardCapCoins) {
          throw new CallEngineError('DAILY_REWARD_CAP_REACHED', 'تم بلوغ الحد الأقصى اليومي للنقاط المجانية على هذا الجهاز.', 429);
        }
        this.deviceDailyClaims.set(`${deviceHash}:${dayKey}`, {
          ...devRec,
          freeCoinsClaimed: devRec.freeCoinsClaimed + rewardCoins
        });
      }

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

  async createPayoutRequest({ uid, amountCoins, payoutMethod = 'BANK_TRANSFER', bankAccountHolder, bankName, ibanOrAccount, idempotencyKey = null }) {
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
                String(payoutMethod) === existing.payoutMethod &&
                String(bankAccountHolder || '').trim() === existing.bankAccountHolder &&
                String(bankName || '').trim() === existing.bankName &&
                String(ibanOrAccount || '').trim() === decryptSensitiveField(existing.ibanOrAccount, this.bankKey)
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
      if (!bankAccountHolder || !bankName || !ibanOrAccount) {
        throw new CallEngineError('MISSING_BANK_DETAILS', 'بيانات الحساب البنكي/التحويل مطلوبة بالكامل', 400);
      }

      // A payout destination is not part of a request: it is the account's, once a human has
      // confirmed one. Before that, the first request sets nothing by itself - it is allowed and
      // audited as unverified - so a new host is not locked out. After that, a body naming a
      // different holder, bank or number is a change, and a change is not something a request can
      // do: it is refused here with its own code, and the attempt is written down.
      const confirmedDestination = this.confirmedPayoutDestinations.get(uid) || null;
      if (confirmedDestination &&
        !this._destinationMatchesSync(confirmedDestination, { bankAccountHolder, bankName, ibanOrAccount })) {
        this._auditSync({
          actorUid: uid,
          action: 'PAYOUT_DESTINATION_CHANGE_REFUSED',
          targetId: uid,
          details: {
            confirmedMasked: confirmedDestination.ibanMasked,
            requestedMasked: maskAccountNumber(String(ibanOrAccount || '').trim())
          }
        });
        throw new CallEngineError('PAYOUT_DESTINATION_CHANGED',
          'بيانات الحساب البنكي تختلف عن الحساب المؤكد. تغيير وجهة التحويل يحتاج تأكيداً من الإدارة.', 409, {
            confirmedMasked: confirmedDestination.ibanMasked
          });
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
      const rawIban = String(ibanOrAccount).trim();
      const masked = maskAccountNumber(rawIban);
      const encryptedIban = encryptSensitiveField(rawIban, this.bankKey);

      const request = {
        id: reqId,
        uid,
        displayName: user.displayName,
        amountCoins: coins,
        usdEquivalentCents: usdCents,
        payoutMethod,
        bankAccountHolder: String(bankAccountHolder).trim(),
        bankName: String(bankName).trim(),
        ibanOrAccount: encryptedIban,
        ibanMasked: masked,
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
        details: { amountCoins: coins, usdEquivalentCents: usdCents, ibanMasked: masked, destinationVerified: Boolean(confirmedDestination) }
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

  /**
   * The full account number, for a finance operator who re-authenticated for this one request.
   * Decrypted on the server only. The audit row records who looked and when, never the value.
   */
  async revealPayoutIban({ reviewerUid, requestId }) {
    return this._withLock(() => {
      const request = this.payoutRequests.get(String(requestId));
      if (!request) throw new CallEngineError('PAYOUT_NOT_FOUND', 'طلب السحب غير موجود', 404);
      const iban = decryptSensitiveField(request.ibanOrAccount, this.bankKey);
      const revealedAtMs = this.now();
      this._auditSync({
        actorUid: reviewerUid,
        action: 'PAYOUT_IBAN_REVEALED',
        targetId: String(requestId),
        details: { requestId: String(requestId), targetUid: request.uid, last4: String(iban).slice(-4) }
      });
      return {
        requestId: String(requestId),
        uid: request.uid,
        iban,
        ibanMasked: maskAccountNumber(iban),
        revealedAtMs
      };
    });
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

      // What this decision confirms, read before anything moves. The confirm at the end of this
      // function has to be a write that cannot fail, because nothing after the money moves can be
      // undone: a throw there would leave a PAID request, moved money and an audit row saying paid,
      // with no baseline and an error handed to the caller. So both decryptions it needs are done
      // here, while the request is still untouched - the request's own account number, and the stored
      // baseline it will be compared against. The comparison below is the same call the confirm makes
      // The comparison decides the decision rather than merely warming the decryption. A request
      // carries the destination as it was when the host filed it; the baseline is the destination a
      // human confirmed for the account since. An admin can move the baseline between the two, and
      // approving this request would then write the old destination back over that change and record
      // it as a change the reviewer made - an approval that silently redirects the account's money
      // and blames the person who clicked approve. So a request whose destination is no longer the
      // account's is refused, with its own code, before the wallet is touched: the request stays
      // open, the baseline is not written, and the host can withdraw it and file again at the
      // destination the account actually has. With no baseline yet there is nothing to move, and the
      // confirm at the end establishes one, which is the first-request path and stays as it was.
      let destinationToConfirm = null;
      if (normalized !== 'REJECTED') {
        destinationToConfirm = {
          bankAccountHolder: reqItem.bankAccountHolder,
          bankName: reqItem.bankName,
          ibanOrAccount: decryptSensitiveField(reqItem.ibanOrAccount, this.bankKey)
        };
        const accountDestination = this.confirmedPayoutDestinations.get(reqItem.uid) || null;
        if (accountDestination && !this._destinationMatchesSync(accountDestination, destinationToConfirm)) {
          const requestMasked = maskAccountNumber(destinationToConfirm.ibanOrAccount);
          // Written before the refusal and it survives it: this store has no rollback, and a support
          // question about a refused approval is answered from this row alone. It names both
          // destinations and who moved the account's, so nobody has to open the database to answer
          // "where would this have gone, and where does the account go now".
          this._auditSync({
            actorUid: reviewerUid,
            action: 'PAYOUT_APPROVAL_DESTINATION_MOVED',
            targetId: requestId,
            details: {
              uid: reqItem.uid,
              amountCoins: reqItem.amountCoins,
              requestMasked,
              accountMasked: accountDestination.ibanMasked,
              accountDestinationSetBy: accountDestination.confirmedBy,
              accountDestinationSetAtMs: accountDestination.confirmedAtMs
            }
          });
          throw new CallEngineError('PAYOUT_DESTINATION_MOVED',
            'وجهة التحويل في الطلب لم تعد وجهة الحساب المؤكدة: تغيّرت بعد تقديم الطلب، فلم يُعتمد. الطلب ما زال قيد المراجعة ويمكن لصاحبه سحبه وتقديمه من جديد على الوجهة المؤكدة.',
            409, {
              requestMasked,
              accountMasked: accountDestination.ibanMasked
            });
        }

        // Two people, on the change itself. The admin who moved this account's destination must not
        // be the admin who approves the payout that confirms it: one compromised FINANCE_ADMIN could
        // otherwise point a host's payout at an account they control and approve it in the same
        // session. The rule reads the recorded changer off the destination row, not the audit trail.
        if (accountDestination && accountDestination.changedByUid &&
          resolvePayoutDestinationTwoPersonEnabled(this.env) &&
          accountDestination.changedByUid === String(reviewerUid || '')) {
          this._auditSync({
            actorUid: reviewerUid,
            action: 'PAYOUT_DESTINATION_SELF_APPROVAL_REFUSED',
            targetId: requestId,
            details: {
              uid: reqItem.uid,
              amountCoins: reqItem.amountCoins,
              changedByUid: accountDestination.changedByUid,
              changedAtMs: accountDestination.changedAtMs,
              accountMasked: accountDestination.ibanMasked
            }
          });
          throw new CallEngineError('PAYOUT_DESTINATION_TWO_PERSON_REQUIRED',
            'تغيير وجهة التحويل واعتماد السحب بعده يحتاجان مسؤولين مختلفين: من غيّر الوجهة لا يعتمد الطلب. الطلب ما زال قيد المراجعة ويعتمده مسؤول آخر.',
            409, {
              changedByUid: accountDestination.changedByUid,
              accountMasked: accountDestination.ibanMasked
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

      // An approval or a payment is a human confirming where this account's money goes. It becomes
      // the baseline every later request is compared against, and the row names who confirmed it.
      //
      // Last on the success path, and that position is the rule rather than a detail: this store has
      // no rollback, so a confirmation written before a check that refuses would outlive the refusal.
      // The account would then be locked to a destination nobody approved, and the confirmation row
      // would name a reviewer whose decision never landed. Every refusal above therefore leaves the
      // baseline untouched - the debt check and the reused-reference check both - which is the order
      // the Postgres store already keeps inside its transaction.
      //
      // It also cannot fail: both values it reads were decrypted and compared above, before the
      // money moved, so all that is left here is a map write and an audit row.
      if (destinationToConfirm) {
        this._confirmDestinationSync({
          uid: reqItem.uid,
          actorUid: reviewerUid,
          bankAccountHolder: destinationToConfirm.bankAccountHolder,
          bankName: destinationToConfirm.bankName,
          ibanOrAccount: destinationToConfirm.ibanOrAccount,
          reason: null
        });
        // The change has been confirmed by an approval, so it is no longer waiting for one. Cleared
        // here rather than inside the confirm, because an approval of an unchanged destination is a
        // re-confirm that writes nothing - and that is exactly the case this has to clear.
        const settled = this.confirmedPayoutDestinations.get(reqItem.uid) || null;
        if (settled && (settled.changedByUid || settled.changedAtMs)) {
          this.confirmedPayoutDestinations.set(reqItem.uid, { ...settled, changedByUid: null, changedAtMs: null });
        }
      }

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

  async createModerationReport({ reportType, targetUserId = null, streamId = null, reporterUid, reason, details = '', chatId = null, messageId = null, lowTrust = false }) {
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
      // devices it has been seen on, and the audit row says which and why.
      if (report.targetUserId) {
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
      if (Number(r.createdAtMs || 0) < Number(sinceMs || 0)) continue;
      reporters.add(String(r.reporterUid));
    }
    return reporters.size;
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

export class PostgresLedgerStore {
  constructor({
    pool,
    nowProvider = () => Date.now(),
    env = process.env,
    payoutHoldMs = PAYOUT_HOLD_MS,
    ageVerificationProvider = null
  }) {
    this.mode = 'postgres';
    this.pool = pool;
    this.env = env;
    this.now = nowProvider;
    this.payoutHoldMs = payoutHoldMs;
    this.settlementHoldMs = resolveSettlementHoldMs(env);
    this.ageVerificationProvider = ageVerificationProvider;
    this.bankKey = resolveBankEncryptionKey(env, createEphemeralKey());
    this.firstPurchaseBonusPercent = resolveFirstPurchaseBonusPercent(env);
    this.rankGiftDiscountEnabled = resolveRankGiftDiscountEnabled(env);
    this.refundPolicy = paidMediaRefundPolicy(env);
  }

  async init() {
    const migrations = await runMigrations(this.pool);
    return { ok: true, mode: this.mode, migrations };
  }

  async _withTx(fn) {
    // A deadlock or serialization failure rolls the transaction back cleanly, so the whole
    // body can run again. Without this, a busy ledger surfaces 40P01 straight to the app.
    return withPgRetry(() => this._withTxOnce(fn), {
      retries: 2,
      delayMs: 20,
      onRetry: (err, attempt) => {
        if (this.env?.NODE_ENV !== 'test') {
          console.warn(`[ledger] retrying transaction after ${err?.code || 'error'} (attempt ${attempt})`);
        }
      }
    });
  }

  /**
   * A read that needs no transaction.
   *
   * BEGIN/COMMIT around a single SELECT costs a round trip, holds a transaction id, and - the part
   * that matters at the concurrency this platform is sized for - keeps the connection checked out of
   * the pool for the whole round trip instead of returning it between statements. At the 1,000
   * concurrent calls the capacity target names, that is the difference between a pool of 20 serving
   * the read traffic and a pool of 20 queueing it.
   *
   * It runs on a checked-out client so the `_...Tx` helpers it reuses see exactly the interface they
   * already expect. Anything that writes, locks a row, or reads more than one statement that must
   * agree with itself stays on _withTx.
   */
  async _read(fn) {
    const client = await this.pool.connect();
    try {
      return await fn(client);
    } finally {
      client.release();
    }
  }

  async _withTxOnce(fn) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Serialises two calls that carry the same idempotency key. Without it both read "not done yet",
   * and the loser of the race hits the unique index: the debit still happens once, but the caller
   * gets a raw 23505 (a 500) instead of the original result.
   */
  async _lockIdempotencyKeyTx(client, key) {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [String(key)]);
  }

  async _ensureUserTx(client, { uid, displayName = '', email = '', phoneNumber = '', phoneVerified = false, emailVerified = false }) {
    const safeUid = String(uid || '').trim();
    if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
    const isTreasury = safeUid === PLATFORM_TREASURY_UID;
    // A rename has to reach the record: this was first-write-wins, so every screen that reads the
    // name kept the one from the first sync. $8 is the name this call actually supplied, and a blank
    // one never overwrites a real name - the insert still falls back to the default for a new row.
    const providedName = isTreasury ? 'خزينة المنصة' : String(displayName || '').trim();
    await client.query(
      `INSERT INTO users (uid, display_name, email, email_verified, phone_number, phone_verified, referral_code, is_admin, admin_role)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (uid) DO UPDATE SET
         display_name = CASE WHEN users.deleted_at IS NOT NULL THEN users.display_name WHEN $10 <> '' THEN EXCLUDED.display_name ELSE users.display_name END,
         -- An empty email in the request means "not supplied", not "erase the address": the account
         -- gate and the money routes call this with a uid and nothing else, so without this branch
         -- every one of those calls set email to '' on a user who has one (with email_verified still
         -- true). The phone case below always had the guard; this one did not.
         email = CASE WHEN users.deleted_at IS NOT NULL THEN users.email WHEN EXCLUDED.email = '' THEN users.email WHEN EXCLUDED.email <> users.email THEN EXCLUDED.email ELSE users.email END,
         -- The same rule as contactVerification.js, in SQL: a different value carries the incoming
         -- flag, the same value keeps the verified one it already had, and a deleted account keeps
         -- what it has.
         email_verified = CASE
           WHEN users.deleted_at IS NOT NULL THEN users.email_verified
           WHEN EXCLUDED.email = '' THEN users.email_verified
           WHEN EXCLUDED.email <> users.email THEN EXCLUDED.email_verified
           ELSE (users.email_verified OR EXCLUDED.email_verified) END,
         phone_number = CASE WHEN users.deleted_at IS NOT NULL THEN users.phone_number WHEN EXCLUDED.phone_number <> '' THEN EXCLUDED.phone_number ELSE users.phone_number END,
         phone_verified = CASE
           WHEN users.deleted_at IS NOT NULL THEN users.phone_verified
           WHEN EXCLUDED.phone_number = '' THEN users.phone_verified
           WHEN EXCLUDED.phone_number <> users.phone_number THEN EXCLUDED.phone_verified
           ELSE (users.phone_verified OR EXCLUDED.phone_verified) END,
         updated_at = NOW()`,
      [
        safeUid,
        providedName || 'مستخدم HUH',
        email || '',
        Boolean(emailVerified && email),
        sanitizePhoneNumber(phoneNumber),
        Boolean(phoneVerified && sanitizePhoneNumber(phoneNumber)),
        generateReferralCode(safeUid),
        isTreasury,
        isTreasury ? 'SUPER_ADMIN' : 'NONE',
        providedName
      ]
    );
    await client.query(
      `INSERT INTO wallet_accounts (uid) VALUES ($1) ON CONFLICT (uid) DO NOTHING`,
      [safeUid]
    );
    const userRes = await client.query(`SELECT * FROM users WHERE uid = $1 FOR UPDATE`, [safeUid]);
    const walletRes = await client.query(`SELECT * FROM wallet_accounts WHERE uid = $1 FOR UPDATE`, [safeUid]);
    return { user: this._mapUser(userRes.rows[0]), wallet: this._mapWallet(walletRes.rows[0]) };
  }

  async _getEconomyConfigTx(client) {
    const res = await client.query(`SELECT * FROM economy_config WHERE id = 1`);
    if (res.rowCount === 0) {
      return {
        ...DEFAULT_ECONOMY_CONFIG,
        payoutHoldHours: Math.round(resolvePayoutHoldMs({ env: this.env }) / 3600000),
        payoutHoldHoursOverride: null
      };
    }
    const r = res.rows[0];
    return {
      hostCommissionPercent: Number(r.host_commission_percent ?? DEFAULT_ECONOMY_CONFIG.hostCommissionPercent),
      agentCommissionPercent: Number(r.agent_commission_percent ?? DEFAULT_ECONOMY_CONFIG.agentCommissionPercent),
      platformCommissionPercent: Number(r.platform_commission_percent ?? DEFAULT_ECONOMY_CONFIG.platformCommissionPercent),
      // The published floor is the enforced one: a row below the code's floor (written before
      // migration 019's CHECK, or by an edit that predates it) reads as the floor.
      minPlatformPercent: normalizeMinPlatformPercent(r.min_platform_percent),
      coinsPerUsd: Number(r.coins_per_usd ?? COINS_PER_USD),
      // Nullable, and null is the answer when the operator has not priced the option yet.
      coinTransferCoinsPerUsd: r.coin_transfer_coins_per_usd === null || r.coin_transfer_coins_per_usd === undefined
        ? null
        : Number(r.coin_transfer_coins_per_usd),
      minPayoutCoins: Number(r.min_payout_coins ?? MIN_PAYOUT_COINS),
      // The settlement hold. `payout_hold_hours` is the operator's setting; a row that has never
      // carried one holds NULL (migration 018 drops the 24 default) and the hold falls back to
      // PAYOUT_SETTLEMENT_HOLD_HOURS. The published number is the one the money path applies.
      payoutHoldHoursOverride: r.payout_hold_hours === undefined || r.payout_hold_hours === null
        ? null
        : Number(r.payout_hold_hours),
      payoutHoldHours: Math.round(resolvePayoutHoldMs({ overrideHours: r.payout_hold_hours, env: this.env }) / 3600000),
      dailyFreeRewardCapCoins: Number(r.daily_free_reward_cap_coins ?? DAILY_FREE_REWARD_CAP_COINS)
    };
  }

  async _creditPlatformRevenueTx(client, { amount, idempotencyKey, referenceId = null, description, metadata = {}, allowNegative = false }) {
    // See _creditPlatformRevenueSync: a reversal has to move the number the other way.
    if (amount === 0 || (amount < 0 && !allowNegative)) return null;
    const { wallet: platWallet } = await this._ensureUserTx(client, { uid: PLATFORM_TREASURY_UID });
    const nextBalance = Number(platWallet.platformRevenueCoins || 0) + Number(amount);
    // The ledger row is the record of the move, so the balance moves only when a row was actually
    // inserted. Moving first meant a repeated key credited the treasury again while the ledger
    // kept one row: the drift was invisible until a reconciliation ran.
    const ins = await client.query(
      `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
       VALUES ($1,$2,'PLATFORM_REVENUE','PLATFORM_REVENUE',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING entry_uuid`,
      [crypto.randomUUID(), PLATFORM_TREASURY_UID, amount, nextBalance, idempotencyKey, referenceId, description, JSON.stringify(metadata),
        this.now()
      ]
    );
    if (ins.rowCount === 0) {
      return Number(platWallet.platformRevenueCoins || 0);
    }
    const upd = await client.query(
      `UPDATE wallet_accounts
       SET platform_revenue_coins = platform_revenue_coins + $1,
           updated_at = NOW()
       WHERE uid = $2
       RETURNING *`,
      [amount, PLATFORM_TREASURY_UID]
    );
    return Number(upd.rows[0].platform_revenue_coins);
  }

  async _recordActivityTx(client, { uid, activityType, count = 1 }) {
    const dayKey = new Date(this.now()).toISOString().slice(0, 10);
    const res = await client.query(
      `INSERT INTO daily_activity_counters (uid, day_key, activity_type, activity_count)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (uid, day_key, activity_type) DO UPDATE SET
         activity_count = daily_activity_counters.activity_count + EXCLUDED.activity_count,
         updated_at = NOW()
       RETURNING activity_count`,
      [uid, dayKey, activityType, Number(count || 1)]
    );
    return Number(res.rows[0]?.activity_count || count);
  }

  _mapUser(r) {
    const adminRole = resolveAdminRoleSync(r.admin_role);
    return {
      uid: r.uid,
      displayName: r.display_name,
      email: r.email,
      // Written at sign-out; the gate refuses a token whose auth_time is older than this.
      sessionsValidAfterMs: Number(r.sessions_valid_after_ms || 0),
      emailVerified: r.email_verified === true,
      // The send-coins switch, read from the account row and never from a request.
      coinTransferEnabled: r.coin_transfer_enabled === true,
      phoneNumber: r.phone_number || '',
      phoneVerified: r.phone_verified === true,
      photoUrl: r.photo_url,
      bio: r.bio,
      country: r.country,
      countryCode: r.country_code,
      gender: r.gender,
      dob: r.dob,
      ageYears: Number(r.age_years || 0),
      ageVerified: Boolean(r.age_verified),
      ageVerificationStatus: r.age_verification_status,
      // Derived from the resolved role only: a legacy row whose is_admin is true and whose role is
      // NONE produced an object whose boolean said admin and whose role said none.
      isAdmin: adminRole !== 'NONE', adminPermissions: Array.isArray(r.admin_permissions) ? r.admin_permissions : null, // net-zero line: this file is cited by address, so a new line here would move every citation below it
      adminRole,
      // Deletion only sets `deleted_at`: `users.status` is CHECK (ACTIVE, SUSPENDED, BANNED), so a
      // deleted account read ACTIVE from here while the Firestore document said DELETED, and every
      // consumer of this field - the revocation retry, the admin screens, the client gate - was told
      // the account was fine. The flag is the record and the status is derived from it, so the two
      // cannot disagree and no migration has to rewrite a row.
      status: r.deleted_at ? 'DELETED' : (r.status || 'ACTIVE'),
      statusReason: r.status_reason || null,
      accessRevokePendingMs: r.access_revoke_pending_ms == null ? null : Number(r.access_revoke_pending_ms),
      statusUpdatedAtMs: r.status_updated_at ? Number(r.status_updated_at) : null,
      statusUpdatedBy: r.status_updated_by || null,
      underageLockPendingMs: r.underage_lock_pending_ms == null ? null : Number(r.underage_lock_pending_ms),
      underageLocked: Boolean(r.underage_locked),
      underageLockedReason: r.underage_locked_reason || null,
      underageLockedAtMs: r.underage_locked_at ? Number(r.underage_locked_at) : null,
      isAgent: Boolean(r.is_agent),
      isHost: Boolean(r.is_host),
      hostStatus: r.host_status,
      agentCommissionPercent: Number(r.agent_commission_percent ?? 20),
      primaryCutPercent: readPrimaryCutPercent(r.primary_cut_percent),
      hostCommissionPercent: Number(r.host_commission_percent ?? 50),
      agencyId: r.agency_id || '',
      agencyName: r.agency_name || '',
      subAgentUid: r.sub_agent_uid || null,
      referralCode: r.referral_code || '',
      profileVisibility: r.profile_visibility || 'PUBLIC',
      directMessagePermission: r.direct_message_permission || 'EVERYONE',
      acceptedTermsAt: r.accepted_terms_at ? Number(r.accepted_terms_at) : null,
      acceptedPrivacyAt: r.accepted_privacy_at ? Number(r.accepted_privacy_at) : null,
      updatedAtMs: r.updated_at ? new Date(r.updated_at).getTime() : null,
      deletedAt: r.deleted_at ? Number(r.deleted_at) : null
    };
  }

  _mapWallet(r) {
    return {
      uid: r.uid,
      pointsBalance: Number(r.points_balance),
      debtCoins: Number(r.debt_coins || 0),
      heldCoins: Number(r.held_coins || 0),
      hostEarningsCoins: Number(r.host_earnings_coins),
      subAgentsEarningsCoins: Number(r.sub_agents_earnings_coins),
      // Provenance subsets (migration 021). The part of each balance that came from free coins, and
      // the part of each earnings bucket a payout may draw. Zero until step 1b starts writing them.
      freeCoinsRemaining: Number(r.free_coins_remaining || 0),
      hostEarningsWithdrawableCoins: Number(r.host_earnings_withdrawable_coins || 0),
      subAgentsEarningsWithdrawableCoins: Number(r.sub_agents_earnings_withdrawable_coins || 0),
      reservedPayoutCoins: Number(r.reserved_payout_coins),
      platformRevenueCoins: Number(r.platform_revenue_coins || 0),
      totalAccumulatedPoints: Number(r.total_accumulated_points),
      totalPointsSpent: Number(r.total_points_spent),
      lastDailyClaimMs: Number(r.last_daily_claim_ms)
    };
  }

  _mapHold(r) {
    return {
      holdId: r.hold_id,
      uid: r.uid,
      purpose: r.purpose,
      referenceId: r.reference_id || null,
      amountCoins: Number(r.amount_coins),
      freeCoinsHeld: Number(r.free_coins_held || 0),
      capturedCoins: Number(r.captured_coins || 0),
      releasedCoins: Number(r.released_coins || 0),
      status: r.status,
      idempotencyKey: r.idempotency_key,
      createdAtMs: r.created_at ? new Date(r.created_at).getTime() : this.now(),
      settledAtMs: r.settled_at ? new Date(r.settled_at).getTime() : null
    };
  }

  _mapAgeVerification(r) {
    return {
      uid: r.uid,
      displayName: r.display_name || '',
      email: r.email || '',
      dob: r.dob,
      ageYears: Number(r.age_years || 0),
      status: r.status,
      reviewerUid: r.reviewer_uid || null,
      approvedByUid: r.approved_by || null,
      rejectionReason: r.rejection_reason || null,
      acceptedTermsAt: r.accepted_terms_at ? Number(r.accepted_terms_at) : null,
      acceptedPrivacyAt: r.accepted_privacy_at ? Number(r.accepted_privacy_at) : null,
      submittedAtMs: r.submitted_at ? new Date(r.submitted_at).getTime() : this.now(),
      reviewedAtMs: r.reviewed_at ? new Date(r.reviewed_at).getTime() : null
    };
  }

  _mapPayoutRequest(r) {
    const masked = r.iban_masked || maskAccountNumber(r.iban_or_account);
    return {
      id: r.id,
      uid: r.uid,
      // True when the requester's account is deleted. Only the queries that join users carry the
      // column; everywhere else the flag is false rather than absent, so a caller can read it.
      // Three states, not two. A query that did not join users has no deleted_at column at all, and
      // reporting false there would tell a reviewer "live account" about a row nobody looked up.
      // null means "not looked up", false means "looked up, live", true means deleted.
      accountDeleted: Object.prototype.hasOwnProperty.call(r, 'deleted_at') ? Boolean(r.deleted_at) : null,
      // Three states, same reason as accountDeleted: null means the query did not join the
      // confirmed destination, false means it did and this request names a different one (or the
      // account has none yet), true means they match.
      destinationVerified: Object.prototype.hasOwnProperty.call(r, 'destination_iban')
        ? Boolean(r.destination_iban) &&
          String(r.destination_holder || '').trim() === String(r.bank_account_holder || '').trim() &&
          String(r.destination_bank || '').trim() === String(r.bank_name || '').trim() &&
          String(decryptSensitiveField(r.destination_iban, this.bankKey) || '').trim() ===
            String(decryptSensitiveField(r.iban_or_account, this.bankKey) || '').trim()
        : null,
      displayName: r.display_name || '',
      amountCoins: Number(r.amount_coins),
      freeCoinsHeld: Number(r.free_coins_held || 0),
      usdEquivalentCents: Number(r.usd_equivalent_cents),
      payoutMethod: r.payout_method,
      bankAccountHolder: r.bank_account_holder,
      bankName: r.bank_name,
      ibanOrAccount: masked,
      ibanMasked: masked,
      fromSubAgentsCoins: Number(r.from_sub_agents_coins || 0),
      fromHostCoins: Number(r.from_host_coins || 0),
      earliestReviewAtMs: r.earliest_review_at ? new Date(r.earliest_review_at).getTime() : (this.now() + this.payoutHoldMs),
      status: r.status,
      reviewerUid: r.reviewer_uid || null,
      // approved_by is recorded on the row and this mapper dropped it, so the admin row shape
      // depended on which store was live. A recorded fact is returned, not filtered by the view.
      approvedByUid: r.approved_by || null,
      reviewerNote: r.reviewer_note || null,
      paymentReference: r.payment_reference || null,
      createdAtMs: r.created_at ? new Date(r.created_at).getTime() : this.now(),
      reviewedAtMs: r.reviewed_at ? new Date(r.reviewed_at).getTime() : null,
      cancelledAtMs: r.cancelled_at ? new Date(r.cancelled_at).getTime() : null,
      refundAdjustments: Array.isArray(r.refund_adjustments) ? r.refund_adjustments : []
    };
  }

  _mapModerationReport(r) {
    return {
      id: r.id,
      reportType: r.report_type,
      targetUserId: r.target_user_id || null,
      streamId: r.stream_id || null,
      chatId: r.chat_id || null,
      messageId: r.message_id || null,
      reporterUid: r.reporter_uid,
      reason: r.reason,
      details: r.details || '',
      lowTrust: r.low_trust === true,
      status: r.status,
      actionTaken: r.action_taken || null,
      reviewerUid: r.reviewer_uid || null,
      createdAtMs: r.created_at ? new Date(r.created_at).getTime() : this.now(),
      reviewedAtMs: r.reviewed_at ? new Date(r.reviewed_at).getTime() : null,
      priority: r.priority || 'NORMAL',
      contentHiddenAtMs: r.content_hidden_at ? new Date(r.content_hidden_at).getTime() : null,
      evidenceNotedAtMs: r.evidence_noted_at ? new Date(r.evidence_noted_at).getTime() : null,
      externalReportRef: r.external_report_ref || null,
      externalReportedAtMs: r.external_reported_at ? new Date(r.external_reported_at).getTime() : null
    };
  }

  async recordServerActivity({ uid, activityType, count = 1 }) {
    return this._withTx(async (c) => {
      await this._ensureUserTx(c, { uid });
      const countToday = await this._recordActivityTx(c, { uid, activityType, count });
      return { uid, activityType, countToday };
    });
  }

  async getEconomyConfig() {
    // A read: no transaction (see _read).
    return this._read((c) => this._getEconomyConfigTx(c));
  }
  // ---------------------------------------------------------------------------
  // Paid gift catalog, gift feed and account ranks (Postgres store)
  // ---------------------------------------------------------------------------

  async _loadGiftCatalogTx(c) {
    const res = await c.query(
      `SELECT gift_id, name_ar, name_en, emoji, coins_cost, tier, animation_key, sound_key, sort_order, is_active
       FROM gift_catalog ORDER BY sort_order, gift_id`
    );
    const map = new Map();
    for (const r of res.rows) {
      map.set(r.gift_id, {
        giftId: r.gift_id,
        name: r.name_ar,
        nameEn: r.name_en || '',
        emoji: r.emoji || '',
        coinsCost: Number(r.coins_cost),
        tier: r.tier,
        animationKey: r.animation_key || '',
        soundKey: r.sound_key || '',
        sortOrder: Number(r.sort_order) || 0,
        isActive: Boolean(r.is_active)
      });
    }
    // A database without the seed rows still has to be able to price a gift.
    if (map.size === 0) for (const g of DEFAULT_GIFT_CATALOG) map.set(g.giftId, { ...g });
    return map;
  }

  async _giftCatalogTx(c) {
    // Read on every use, inside the caller's own transaction. The catalog is admin-edited data, and a
    // copy memoized on the instance meant a second instance kept pricing gifts from the catalog it
    // loaded at boot: an admin raised a gift to 300 in one process and the other went on selling it
    // at 250 until it restarted. One small indexed SELECT per read is the price of being right across
    // instances, and the table is a few dozen rows.
    return this._loadGiftCatalogTx(c);
  }

  async _resolveGiftForPriceTx(c, { giftId, coinsCost, allowMediaUnlock = false }) {
    if (allowMediaUnlock && String(giftId || '').trim().startsWith('media_')) {
      const price = Number(coinsCost);
      if (!Number.isInteger(price) || price <= 0 || price > MAX_PAID_MEDIA_COINS) {
        throw new CallEngineError('INVALID_MEDIA_PRICE', 'سعر فتح المحتوى المدفوع غير صالح', 400);
      }
      return { giftId: String(giftId).trim(), name: 'فتح محتوى خاص 🔓', coinsCost: price };
    }
    const catalog = await this._giftCatalogTx(c);
    const resolved = resolveGiftPrice(catalog, { giftId, coinsCost });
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
    return this._withTx(async (c) => {
      const catalog = await this._giftCatalogTx(c);
      const gifts = Array.from(catalog.values())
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

  async getGiftDiscountPercent(uid) {
    // Two reads that do not have to agree with each other to be useful: a tier that changes between
    // them changes a discount by one step, and the price still comes from the server.
    return this._read((c) => this._giftDiscountPercentTx(c, uid));
  }

  async replaceGiftCatalog(entries, { actorUid = 'system' } = {}) {
    const normalized = normalizeGiftCatalog(entries);
    return this._withTx(async (c) => {
      // Serialize replaces against each other. The DELETE below only takes row locks on rows that
      // exist, so on an empty catalog two concurrent replaces both reach the INSERT and the second
      // one dies on the primary key (23505) instead of writing the other catalog. A table lock is
      // the guarantee the reader is promised: one of the two saves, never a mixture and never a
      // rejection. EXCLUSIVE still lets plain SELECTs read the catalog while a replace runs.
      await c.query('LOCK TABLE gift_catalog IN EXCLUSIVE MODE');
      // Read what is about to be deleted inside the same transaction, so the audit row can name the
      // ids this replace removes and how many past gifts point at each of them.
      const kept = new Set(normalized.map((g) => g.giftId));
      const existing = await c.query('SELECT gift_id FROM gift_catalog');
      const removedGiftIds = existing.rows.map((r) => r.gift_id).filter((id) => !kept.has(id)).sort();
      const removedGiftEventCounts = {};
      for (const id of removedGiftIds) removedGiftEventCounts[id] = 0;
      if (removedGiftIds.length > 0) {
        const counts = await c.query(
          `SELECT gift_id, COUNT(*)::int AS n FROM gift_events WHERE gift_id = ANY($1::text[]) GROUP BY gift_id`,
          [removedGiftIds]
        );
        for (const row of counts.rows) removedGiftEventCounts[row.gift_id] = Number(row.n) || 0;
      }
      await c.query('DELETE FROM gift_catalog');
      for (const g of normalized) {
        await c.query(
          `INSERT INTO gift_catalog (gift_id, name_ar, name_en, emoji, coins_cost, tier, animation_key, sound_key, sort_order, is_active, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [g.giftId, g.name, g.nameEn, g.emoji, g.coinsCost, g.tier, g.animationKey, g.soundKey, g.sortOrder, g.isActive, actorUid]
        );
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'GIFT_CATALOG_REPLACED','gift_catalog',$2)`,
        [actorUid, JSON.stringify({
          gifts: normalized.map((g) => ({ giftId: g.giftId, coinsCost: g.coinsCost, isActive: g.isActive })),
          removedGiftIds,
          removedGiftEventCounts
        })]
      );
      // No local copy to refresh: every read loads the rows, so there is nothing here that can go
      // stale against another instance.
      return normalized.map((g) => ({ ...g }));
    });
  }

  async listGiftFeedPage({ limit = 20, streamId = null, before = null } = {}) {
    const cursor = normalizeGiftFeedCursor(before);
    // A first page is bounded exactly as it was; a paging caller may ask for more.
    const safeLimit = Math.max(1, Math.min(cursor ? MAX_GIFT_FEED_PAGE : MAX_GIFT_FEED_LIMIT, Number(limit) || 20));
    const streamKey = String(streamId || '').trim() || null;
    return this._withTx(async (c) => {
      // One row over the page size, so the caller is told whether there is another page without a
      // second count query. The cursor compares the whole (created_at, id) key, the same key the
      // ORDER BY uses, so rows recorded in the same millisecond page cleanly.
      const res = await c.query(
        `SELECT id, sender_uid, sender_name, recipient_uid, recipient_name, gift_id, gift_name, coins_cost, stream_id, created_at
         FROM gift_events
         WHERE ${GIFT_EVENT_PUBLIC_SQL}
           AND ($1::text IS NULL OR stream_id = $1)
           AND ($2::bigint IS NULL OR (created_at, id) < (to_timestamp($2::double precision/1000), $3::text))
         ORDER BY created_at DESC, id DESC LIMIT $4`,
        [streamKey, cursor ? cursor.createdAtMs : null, cursor ? cursor.id : null, safeLimit + 1]
      );
      const gifts = res.rows.slice(0, safeLimit).map((r) => ({
        id: r.id,
        senderUid: r.sender_uid,
        senderName: r.sender_name,
        recipientUid: r.recipient_uid,
        recipientName: r.recipient_name,
        giftId: r.gift_id,
        giftName: r.gift_name,
        coinsCost: Number(r.coins_cost),
        streamId: r.stream_id,
        createdAtMs: new Date(r.created_at).getTime()
      }));
      const nextCursor = res.rows.length > gifts.length && gifts.length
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
   * What a broadcast's gifts came to, read off `gift_events.stream_id` - the column every gift has
   * been filed against since the wallet route started resolving the live room, and which nothing
   * read back until now. The realtime engine's `diamondsReceived` is a display counter that starts
   * at zero on a restart and disappears with the room; this is the same question asked of the rows
   * the ledger wrote, so it survives both.
   */
  async getStreamGiftTotals({ streamId } = {}) {
    const key = String(streamId || '').trim();
    const empty = {
      streamId: key, complete: true, coinsTotal: 0, giftCount: 0, uniqueSenders: 0,
      firstGiftAtMs: null, lastGiftAtMs: null, topGifts: [], recipients: []
    };
    if (!key) return empty;
    return this._withTx(async (c) => {
      const [totals, top, recipients] = await Promise.all([
        c.query(
          `SELECT COALESCE(SUM(coins_cost), 0)::bigint AS coins_total,
                  COUNT(*)::int AS gift_count,
                  COUNT(DISTINCT sender_uid)::int AS unique_senders,
                  MIN(created_at) AS first_at,
                  MAX(created_at) AS last_at
             FROM gift_events WHERE ${GIFT_EVENT_PUBLIC_SQL} AND stream_id = $1`,
          [key]
        ),
        c.query(
          `SELECT gift_id,
                  (ARRAY_AGG(gift_name ORDER BY created_at DESC))[1] AS gift_name,
                  COUNT(*)::int AS gift_count,
                  COALESCE(SUM(coins_cost), 0)::bigint AS coins
             FROM gift_events WHERE ${GIFT_EVENT_PUBLIC_SQL} AND stream_id = $1
            GROUP BY gift_id
            ORDER BY coins DESC, gift_count DESC, gift_id ASC
            LIMIT $2`,
          [key, TOP_GIFTS_IN_STREAM_TOTALS]
        ),
        c.query(
          `SELECT recipient_uid,
                  (ARRAY_AGG(recipient_name ORDER BY created_at DESC))[1] AS recipient_name,
                  COUNT(*)::int AS gift_count,
                  COALESCE(SUM(coins_cost), 0)::bigint AS coins
             FROM gift_events WHERE ${GIFT_EVENT_PUBLIC_SQL} AND stream_id = $1
            GROUP BY recipient_uid
            ORDER BY coins DESC, recipient_uid ASC`,
          [key]
        )
      ]);
      const row = totals.rows[0] || {};
      return {
        streamId: key,
        // Always true here: this store reads the whole gift_events history, so the only store that can
        // answer with a partial total is the memory one, and it says so itself.
        complete: true,
        coinsTotal: Number(row.coins_total || 0),
        giftCount: Number(row.gift_count || 0),
        uniqueSenders: Number(row.unique_senders || 0),
        firstGiftAtMs: row.first_at ? new Date(row.first_at).getTime() : null,
        lastGiftAtMs: row.last_at ? new Date(row.last_at).getTime() : null,
        topGifts: top.rows.map((r) => ({
          giftId: r.gift_id,
          giftName: r.gift_name || '',
          count: Number(r.gift_count),
          coins: Number(r.coins)
        })),
        recipients: recipients.rows.map((r) => ({
          uid: r.recipient_uid,
          name: r.recipient_name || '',
          gifts: Number(r.gift_count),
          coins: Number(r.coins)
        }))
      };
    });
  }

  /** The host a recorded broadcast session belongs to, for a stream that is no longer live. */
  async getBroadcastSessionHost({ streamId } = {}) {
    const key = String(streamId || '').trim();
    if (!key) return null;
    return this._withTx(async (c) => {
      const res = await c.query(`SELECT host_uid FROM broadcast_sessions WHERE stream_id = $1`, [key]);
      return res.rows[0]?.host_uid || null;
    });
  }

  async getRankTiers() {
    return this._read((c) => this._getRankTiersTx(c));
  }

  /**
   * Read the tiers on a transaction the caller already holds. Calling getRankTiers() from inside a
   * transaction asks the pool for a second connection while the first is still checked out; with
   * concurrency at or above PG_POOL_MAX every slot is held by an outer transaction waiting for a
   * free one, and the pool deadlocks until the connect timeout (measured: 500s at 50 concurrent
   * requests with a pool of 20, clean at a pool of 100).
   */
  async _getRankTiersTx(c) {
    const res = await c.query(`SELECT tier, name_ar, name_en, min_score FROM rank_tiers ORDER BY min_score`);
    if (res.rows.length === 0) return DEFAULT_RANK_TIERS.map((t) => ({ ...t }));
    return res.rows.map((r) => ({ tier: r.tier, name: r.name_ar, nameEn: r.name_en || '', minScore: Number(r.min_score) }));
  }

  async setRankTiers(tiers, { actorUid = 'system' } = {}) {
    const normalized = validateRankTiers(tiers);
    return this._withTx(async (c) => {
      // Serialize replaces against each other, the same way replaceGiftCatalog does and for the same
      // reason: the DELETE only locks rows that exist, so two concurrent saves both reach the INSERT
      // and the second dies on the primary key (23505) instead of writing its catalog. An admin got a
      // refused save for saving at the same time as another admin. EXCLUSIVE still lets plain
      // SELECTs read the tiers while a replace runs.
      await c.query('LOCK TABLE rank_tiers IN EXCLUSIVE MODE');
      await c.query('DELETE FROM rank_tiers');
      for (const t of normalized) {
        await c.query(
          `INSERT INTO rank_tiers (tier, name_ar, name_en, min_score, updated_by) VALUES ($1,$2,$3,$4,$5)`,
          [t.tier, t.name, t.nameEn, t.minScore, actorUid]
        );
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'RANK_TIERS_REPLACED','rank_tiers',$2)`,
        [actorUid, JSON.stringify({ tiers: normalized.map((t) => ({ tier: t.tier, minScore: t.minScore })) })]
      );
      return normalized.map((t) => ({ ...t }));
    });
  }

  async _rankInputsTx(c, uid) {
    // purchasedCoins is money spent, not total_accumulated_points: that counter also carries every
    // free grant, so reading it let a never-paying account reach a paying tier and take the discount
    // off the host's and the platform's share. See _purchasedCoinsSync for the same rule in memory.
    const paidRes = await c.query(
      `SELECT
         COALESCE((SELECT SUM(coins_credited) FROM iap_transactions
                    WHERE uid = $1 AND NOT is_voided), 0)::bigint AS packs,
         COALESCE((SELECT SUM(g.coins_credited) FROM subscription_grants g
                    WHERE g.uid = $1
                      AND NOT EXISTS (SELECT 1 FROM ledger_entries e
                                       WHERE e.uid = $1
                                         AND e.idempotency_key = 'sub_clawback_' || g.grant_key)), 0)::bigint AS grants`,
      [uid]
    );
    const walletRes = await c.query(
      `SELECT total_accumulated_points, total_points_spent FROM wallet_accounts WHERE uid = $1`,
      [uid]
    );
    const activityRes = await c.query(
      `SELECT activity_type, COALESCE(SUM(activity_count), 0)::bigint AS total
       FROM daily_activity_counters WHERE uid = $1 GROUP BY activity_type`,
      [uid]
    );
    const counts = { GIFT_SENT: 0, GIFT_RECEIVED: 0, MATCH_COMPLETED: 0, STREAM_WATCHED: 0 };
    for (const row of activityRes.rows) {
      if (counts[row.activity_type] !== undefined) counts[row.activity_type] = Number(row.total);
    }
    return {
      purchasedCoins: Number(paidRes.rows[0]?.packs || 0) + Number(paidRes.rows[0]?.grants || 0),
      spentCoins: Number(walletRes.rows[0]?.total_points_spent || 0),
      giftsSent: counts.GIFT_SENT,
      giftsReceived: counts.GIFT_RECEIVED,
      callsCompleted: counts.MATCH_COMPLETED
    };
  }

  /** How much this account's rank takes off a gift price. 0 for the first tier. */
  async _giftDiscountPercentTx(c, uid) {
    if (!this.rankGiftDiscountEnabled) return 0;
    const inputs = await this._rankInputsTx(c, uid);
    const tiers = await this._getRankTiersTx(c);
    const score = computeRankScore(inputs, this.rankWeights || DEFAULT_RANK_WEIGHTS);
    const resolved = resolveRankTier(score, tiers);
    const index = tiers.findIndex((t) => t.tier === resolved.tier);
    return giftDiscountPercentForIndex(index);
  }

  async getUserRank(uid) {
    return this._withTx(async (c) => {
      const inputs = await this._rankInputsTx(c, uid);
      const tiers = await this._getRankTiersTx(c);
      const score = computeRankScore(inputs, this.rankWeights || DEFAULT_RANK_WEIGHTS);
      const resolved = resolveRankTier(score, tiers);
      const index = tiers.findIndex((t) => t.tier === resolved.tier);
      return {
        ...resolved,
        giftDiscountPercent: this.rankGiftDiscountEnabled ? giftDiscountPercentForIndex(index) : 0,
        inputs
      };
    });
  }

  /**
   * The creator leaderboard in one statement. The score is the same arithmetic as
   * `computeRankScore`, spelled out in SQL so the ordering and the positions are the database's
   * and a page does not depend on how many rows the process happens to hold. Only the page and
   * the viewer's own row come back, and the viewer's row comes back even when it is far outside
   * the page, so the card can say where the account stands.
   */
  async getCreatorLeaderboard({ limit, viewerUid = null } = {}) {
    const safeLimit = clampLeaderboardLimit(limit);
    return this._withTx(async (c) => {
      const tiers = await this._getRankTiersTx(c);
      const w = this.rankWeights || DEFAULT_RANK_WEIGHTS;
      const res = await c.query(
        `WITH totals AS (
           SELECT w.uid,
                  GREATEST(
                    COALESCE((SELECT SUM(t2.coins_credited) FROM iap_transactions t2
                               WHERE t2.uid = w.uid AND NOT t2.is_voided), 0)
                    + COALESCE((SELECT SUM(g2.coins_credited) FROM subscription_grants g2
                                 WHERE g2.uid = w.uid
                                   AND NOT EXISTS (SELECT 1 FROM ledger_entries e2
                                                    WHERE e2.uid = w.uid
                                                      AND e2.idempotency_key = 'sub_clawback_' || g2.grant_key)), 0)
                  , 0)::bigint AS purchased,
                  GREATEST(COALESCE(w.total_points_spent, 0), 0)::bigint AS spent,
                  COALESCE(SUM(CASE WHEN d.activity_type = 'GIFT_SENT' THEN d.activity_count ELSE 0 END), 0)::bigint AS gifts_sent,
                  COALESCE(SUM(CASE WHEN d.activity_type = 'GIFT_RECEIVED' THEN d.activity_count ELSE 0 END), 0)::bigint AS gifts_received,
                  COALESCE(SUM(CASE WHEN d.activity_type = 'MATCH_COMPLETED' THEN d.activity_count ELSE 0 END), 0)::bigint AS calls_completed
             FROM wallet_accounts w
             LEFT JOIN daily_activity_counters d ON d.uid = w.uid
            GROUP BY w.uid, w.total_points_spent
         ), scored AS (
           SELECT t.uid,
                  LEAST($6::bigint,
                        t.purchased * $1::bigint + t.spent * $2::bigint + t.gifts_sent * $3::bigint
                        + t.gifts_received * $4::bigint + t.calls_completed * $5::bigint) AS score
             FROM totals t
             JOIN users u ON u.uid = t.uid
            WHERE t.uid <> $7
              AND u.deleted_at IS NULL
              AND u.status = 'ACTIVE'
              AND u.profile_visibility <> 'PRIVATE'
         ), ranked AS (
           SELECT s.uid, s.score,
                  ROW_NUMBER() OVER (ORDER BY s.score DESC, s.uid ASC) AS position,
                  COUNT(*) OVER () AS total_ranked
             FROM scored s
            WHERE s.score > 0
         )
         SELECT r.uid, r.score, r.position, r.total_ranked, u.display_name, u.country_code
           FROM ranked r
           JOIN users u ON u.uid = r.uid
          WHERE r.position <= $8 OR r.uid = $9
          ORDER BY r.position`,
        [
          Number(w.purchasedCoins) || 0,
          Number(w.spentCoins) || 0,
          Number(w.giftSent) || 0,
          Number(w.giftReceived) || 0,
          Number(w.callCompleted) || 0,
          RANK_LIMITS.maxScore,
          PLATFORM_TREASURY_UID,
          safeLimit,
          viewerUid || ''
        ]
      );
      const rows = res.rows || [];
      const totalRanked = rows.length ? Number(rows[0].total_ranked) || 0 : 0;
      const entries = [];
      let me = null;
      for (const row of rows) {
        const shaped = shapeLeaderboardEntry({
          uid: row.uid,
          displayName: row.display_name,
          countryCode: row.country_code,
          score: Number(row.score) || 0,
          position: Number(row.position) || 0
        }, tiers);
        if (shaped.position <= safeLimit) entries.push(shaped);
        if (viewerUid && row.uid === viewerUid) me = shaped;
      }
      return shapeLeaderboardResponse({ entries, totalRanked, me });
    });
  }

  /** The Postgres twin of `recordAuthAudit`: one audit row, then the caller sees its 403. */
  /** The call-config audit row, Postgres side. Same diff and same action name as the memory store. */
  async recordCallConfigChange({ actorUid, previous = {}, next = {} }) {
    const keys = [...new Set([...Object.keys(previous || {}), ...Object.keys(next || {})])]
      .filter((k) => !sameConfigValue((previous || {})[k], (next || {})[k]));
    if (keys.length === 0) return { ok: true, changed: [] };
    const changed = {};
    for (const k of keys) changed[k] = { from: (previous || {})[k] ?? null, to: (next || {})[k] ?? null };
    return this._withTx(async (c) => {
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1, 'UPDATE_CALL_CONFIG', 'call_config', $2)`,
        [actorUid, JSON.stringify({ changed })]
      );
      return { ok: true, changed: keys };
    });
  }

  async recordAuthAudit({ actorUid = '', action = 'ADMIN_AUTH_REFUSED', targetId = 'admin_auth', details = {} } = {}) {
    return this._withTx(async (c) => {
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1, $2, $3, $4)`,
        [actorUid || 'unknown', action, targetId || 'admin_auth', JSON.stringify(details || {})]
      );
      return { ok: true };
    });
  }

  /** The stream-end audit row, Postgres side. Same refusal and same key as the memory store. */
  async recordStreamEndedAudit({ actorUid = '', streamId = '', details = {}, dedupeKey = null } = {}) {
    const actor = String(actorUid || '').trim();
    if (!actor) {
      throw new CallEngineError('AUDIT_ACTOR_REQUIRED', 'سجل إغلاق البث يحتاج فاعلاً', 500);
    }
    const target = String(streamId || '').trim();
    if (!target) {
      throw new CallEngineError('AUDIT_TARGET_REQUIRED', 'سجل إغلاق البث يحتاج معرّف البث', 500);
    }
    return this._withTx(async (c) => {
      const key = dedupeKey ? String(dedupeKey) : `stream-ended:${target}`;
      // One insert, and the partial unique index (migration 041) decides what a duplicate is. A
      // read-then-insert let two processes ending the same stream both see nothing and both write,
      // so the trail could carry two lines for one end; the conflict is now resolved by the
      // database, which is the only place it can be resolved once two transactions are involved.
      const inserted = await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details)
         VALUES ($1,'STREAM_ENDED',$2,$3)
         ON CONFLICT ((details->>'dedupeKey')) WHERE action = 'STREAM_ENDED' DO NOTHING
         RETURNING id`,
        [actor, target, JSON.stringify({ ...(details || {}), dedupeKey: key })]
      );
      return { ok: true, duplicate: inserted.rowCount === 0 };
    });
  }

  async getPublicProfile(uid, { viewerUid = null, viewerIsStaff = false } = {}) {
    return this._withTx(async (c) => {
      const userRes = await c.query(
        `SELECT uid, display_name, profile_visibility, is_agent, deleted_at FROM users WHERE uid = $1`,
        [uid]
      );
      const profileRow = userRes.rows[0];
      if (isProfileHiddenFrom(profileRow && { uid: profileRow.uid, profileVisibility: profileRow.profile_visibility }, { viewerUid, viewerIsStaff })) {
        throw new CallEngineError('PROFILE_HIDDEN', 'هذا الحساب اختار إخفاء ملفه الشخصي', 403);
      }
      const inputs = await this._rankInputsTx(c, uid);
      const tiers = await this._getRankTiersTx(c);
      const rank = resolveRankTier(computeRankScore(inputs, this.rankWeights || DEFAULT_RANK_WEIGHTS), tiers);
      const countRes = await c.query(
        `SELECT COUNT(*)::int AS n FROM gift_events WHERE recipient_uid = $1 AND ${GIFT_EVENT_PUBLIC_SQL}`,
        [uid]
      );
      const recentRes = await c.query(
        `SELECT gift_id, gift_name, coins_cost, sender_name, created_at
         FROM gift_events WHERE recipient_uid = $1 AND ${GIFT_EVENT_PUBLIC_SQL} ORDER BY created_at DESC LIMIT 10`,
        [uid]
      );
      // The same derivation the memory store publishes: one badge per account, computed from the
      // account row and the program flag, so a screen never matches on a display string.
      const badge = resolveAccountBadge(
        profileRow && { isAgent: profileRow.is_agent === true, deletedAt: profileRow.deleted_at },
        { enabled: this._agentRewardsEnabledSync() }
      );
      return {
        uid,
        displayName: userRes.rows[0]?.display_name || '',
        ...(badge ? { badge } : {}),
        rank: {
          tier: rank.tier,
          name: rank.name,
          nameEn: rank.nameEn,
          score: rank.score,
          progress: rank.progress,
          nextTier: rank.nextTier
        },
        giftsReceivedCount: Number(countRes.rows[0]?.n || 0),
        recentGifts: recentRes.rows.map((r) => ({
          giftId: r.gift_id,
          giftName: r.gift_name,
          coinsCost: Number(r.coins_cost),
          senderName: r.sender_name,
          createdAtMs: new Date(r.created_at).getTime()
        }))
      };
    });
  }


  /**
   * The same projection as the memory store's, for the same reason (H48): the identity line under
   * a ban or a role change, and nothing beyond it. Read straight off the users row - not through
   * _ensureUserTx, which inserts a missing account and would turn a mistyped uid into a 200.
   */
  async getAdminAccountSummary(uid) {
    const res = await this.pool.query(
      `SELECT uid, display_name, status, is_host, agency_name
         FROM users
        WHERE uid = $1 AND deleted_at IS NULL`,
      [String(uid || '').trim()]
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      uid: row.uid,
      displayName: row.display_name || '',
      status: row.status || 'ACTIVE',
      isHost: Boolean(row.is_host),
      agencyName: row.agency_name || null
    };
  }

  async updateEconomyConfig({ reviewerUid, hostCommissionPercent, agentCommissionPercent, payoutHoldHours, coinTransferCoinsPerUsd }) {
    return this._withTx(async (c) => {
      const current = await this._getEconomyConfigTx(c);
      // The transfer rate: undefined leaves it, null clears it, a number has to be a positive
      // integer so the coin-to-cent answer does not depend on rounding.
      let rate = current.coinTransferCoinsPerUsd ?? null;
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
      const holdHours = payoutHoldHours !== undefined && payoutHoldHours !== null
        ? normalizePayoutHoldHours(payoutHoldHours)
        : current.payoutHoldHoursOverride;
      const nextHost = hostCommissionPercent !== undefined ? hostCommissionPercent : current.hostCommissionPercent;
      const nextAgent = agentCommissionPercent !== undefined ? agentCommissionPercent : current.agentCommissionPercent;
      const split = validateCommissionPair(nextHost, nextAgent, current.minPlatformPercent);

      // Every field this call does not edit is written back with the value that was already in
      // force. Leaving them out made the row take the column defaults instead, so saving the
      // commission split silently reset the daily free cap (25 in the table against the code's 30)
      // and would have reset the payout rate and floor the same way.
      await c.query(
        `INSERT INTO economy_config (id, host_commission_percent, agent_commission_percent, platform_commission_percent,
                                     daily_free_reward_cap_coins, coins_per_usd, min_payout_coins, payout_hold_hours,
                                     coin_transfer_coins_per_usd, updated_by, updated_at)
         VALUES (1,$1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
         ON CONFLICT (id) DO UPDATE SET
           host_commission_percent = EXCLUDED.host_commission_percent,
           agent_commission_percent = EXCLUDED.agent_commission_percent,
           platform_commission_percent = EXCLUDED.platform_commission_percent,
           daily_free_reward_cap_coins = EXCLUDED.daily_free_reward_cap_coins,
           coins_per_usd = EXCLUDED.coins_per_usd,
           min_payout_coins = EXCLUDED.min_payout_coins,
           payout_hold_hours = EXCLUDED.payout_hold_hours,
           coin_transfer_coins_per_usd = EXCLUDED.coin_transfer_coins_per_usd,
           updated_by = EXCLUDED.updated_by,
           updated_at = NOW()`,
        [
          split.hostCommissionPercent,
          split.agentCommissionPercent,
          split.platformCommissionPercent,
          current.dailyFreeRewardCapCoins,
          current.coinsPerUsd,
          current.minPayoutCoins,
          holdHours,
          rate,
          reviewerUid
        ]
      );

      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'UPDATE_ECONOMY_CONFIG','economy_config',$2)`,
        [reviewerUid, JSON.stringify(split)]
      );

      return { ...current, ...split };
    });
  }

  // ==========================================================
  // Broadcast badges (Postgres store)
  // ==========================================================
  async _getBadgeLevelsTx(client) {
    const res = await client.query(`SELECT level, name_ar, name_en, min_broadcast_seconds, min_total_views FROM badge_levels ORDER BY level`);
    if (res.rowCount === 0) return DEFAULT_BADGE_LEVELS.map((l) => ({ ...l }));
    return res.rows.map((r) => ({
      level: Number(r.level),
      nameAr: r.name_ar,
      nameEn: r.name_en || '',
      minBroadcastSeconds: Number(r.min_broadcast_seconds),
      minTotalViews: Number(r.min_total_views)
    }));
  }

  async getBadgeLevels() {
    return this._read((c) => this._getBadgeLevelsTx(c));
  }

  async updateBadgeLevels({ reviewerUid, levels }) {
    return this._withTx(async (c) => {
      const validated = validateBadgeLevels(levels);
      // Same serialization as the other two replaces: without it, two admins saving badge levels at
      // once leave one of them with a 23505 on badge_levels_pkey, because the DELETE locks only the
      // rows that exist and both inserts then write the same levels. This one is reachable from the
      // admin screen, so the refusal lands in front of an admin as "تعذر حفظ مستويات الشارات".
      await c.query('LOCK TABLE badge_levels IN EXCLUSIVE MODE');
      await c.query(`DELETE FROM badge_levels`);
      for (const l of validated) {
        await c.query(
          `INSERT INTO badge_levels (level, name_ar, name_en, min_broadcast_seconds, min_total_views, updated_by, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,NOW())`,
          [l.level, l.nameAr, l.nameEn, l.minBroadcastSeconds, l.minTotalViews, reviewerUid]
        );
      }
      // Re-derive every stored level from the new config so levels always match totals + config.
      const statsRes = await c.query(`SELECT uid, total_broadcast_seconds, total_views, current_level FROM broadcaster_stats FOR UPDATE`);
      for (const row of statsRes.rows) {
        const next = computeBadgeLevel(
          { totalBroadcastSeconds: Number(row.total_broadcast_seconds), totalViews: Number(row.total_views) },
          validated
        );
        if (next !== Number(row.current_level)) {
          await c.query(`UPDATE broadcaster_stats SET current_level=$2, updated_at=NOW() WHERE uid=$1`, [row.uid, next]);
        }
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'UPDATE_BADGE_LEVELS','badge_levels',$2)`,
        [reviewerUid, JSON.stringify({ levels: validated })]
      );
      return validated.map((l) => ({ ...l }));
    });
  }

  async _badgeStatusForTx(client, uid) {
    const levels = await this._getBadgeLevelsTx(client);
    const res = await client.query(
      `SELECT total_broadcast_seconds, total_views, current_level FROM broadcaster_stats WHERE uid = $1`,
      [uid]
    );
    const r = res.rows[0];
    const stats = {
      uid,
      totalBroadcastSeconds: r ? Number(r.total_broadcast_seconds) : 0,
      totalViews: r ? Number(r.total_views) : 0,
      currentLevel: r ? Number(r.current_level) : 0
    };
    return { stats, ...badgeProgress(stats, levels) };
  }

  async getMyBadgeStatus(uid) {
    return this._withTx(async (c) => {
      await this._ensureUserTx(c, { uid });
      return this._badgeStatusForTx(c, uid);
    });
  }

  async recordBroadcastSession({ streamId, hostUid, startedAtMs, endedAtMs, totalJoins = 0, peakViewers = 0 }) {
    return this._withTx(async (c) => {
      const safeStreamId = String(streamId || '').trim();
      const safeHost = String(hostUid || '').trim();
      if (!safeStreamId || !safeHost) {
        throw new CallEngineError('INVALID_BROADCAST_SESSION', 'بيانات جلسة البث غير مكتملة', 400);
      }
      const start = Number(startedAtMs);
      const end = Number(endedAtMs);
      let durationSeconds = Math.floor((end - start) / 1000);
      if (!Number.isFinite(durationSeconds) || durationSeconds < 0) durationSeconds = 0;
      if (durationSeconds > MAX_BROADCAST_SESSION_SECONDS) durationSeconds = MAX_BROADCAST_SESSION_SECONDS;
      const joins = Math.max(0, Math.min(Math.floor(Number(totalJoins) || 0), MAX_SESSION_JOINS));
      const peak = Math.max(0, Math.min(Math.floor(Number(peakViewers) || 0), MAX_SESSION_JOINS));

      await this._ensureUserTx(c, { uid: safeHost });
      const ins = await c.query(
        `INSERT INTO broadcast_sessions (id, stream_id, host_uid, started_at_ms, ended_at_ms, duration_seconds, total_joins, peak_viewers)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (stream_id) DO NOTHING RETURNING id`,
        [`bs_${crypto.randomUUID()}`, safeStreamId, safeHost, Number.isFinite(start) ? start : 0, Number.isFinite(end) ? end : 0, durationSeconds, joins, peak]
      );
      if (ins.rowCount === 0) {
        return { duplicate: true, levelUp: null, ...(await this._badgeStatusForTx(c, safeHost)) };
      }

      const levels = await this._getBadgeLevelsTx(c);
      const up = await c.query(
        `INSERT INTO broadcaster_stats (uid, total_broadcast_seconds, total_views, current_level, updated_at)
         VALUES ($1,$2,$3,0,NOW())
         ON CONFLICT (uid) DO UPDATE SET
           total_broadcast_seconds = broadcaster_stats.total_broadcast_seconds + EXCLUDED.total_broadcast_seconds,
           total_views = broadcaster_stats.total_views + EXCLUDED.total_views,
           updated_at = NOW()
         RETURNING total_broadcast_seconds, total_views, current_level`,
        [safeHost, durationSeconds, joins]
      );
      const prevLevel = Number(up.rows[0].current_level);
      const totals = {
        totalBroadcastSeconds: Number(up.rows[0].total_broadcast_seconds),
        totalViews: Number(up.rows[0].total_views)
      };
      const newLevel = computeBadgeLevel(totals, levels);
      if (newLevel !== prevLevel) {
        await c.query(`UPDATE broadcaster_stats SET current_level=$2, updated_at=NOW() WHERE uid=$1`, [safeHost, newLevel]);
      }
      const levelUp = newLevel > prevLevel ? { fromLevel: prevLevel, toLevel: newLevel } : null;
      if (levelUp) {
        await c.query(
          `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ('system_badges','BADGE_LEVEL_UP',$1,$2)`,
          [safeHost, JSON.stringify({ fromLevel: prevLevel, toLevel: newLevel, streamId: safeStreamId })]
        );
      }
      return { duplicate: false, levelUp, ...(await this._badgeStatusForTx(c, safeHost)) };
    });
  }

  /** Every account's two entitlement values, one page at a time, for the claims backfill. */
  // Postgres twin of the memory store's listUserStatuses: the column carries a CHECK, so a row is
  // always one of the three words the client parses.
  async listUserStatuses({ limit = 500, offset = 0 } = {}) {
    return this._withTx(async (c) => {
      // `deleted_at` comes back rather than filtering the row out: the row is exactly the one whose
      // document has to be repaired to DELETED, and the status column cannot say so.
      const res = await c.query(
        `SELECT uid, status, deleted_at FROM users WHERE uid <> $1 ORDER BY uid LIMIT $2 OFFSET $3`,
        [PLATFORM_TREASURY_UID, Number(limit) || 500, Number(offset) || 0]
      );
      return res.rows.map((r) => ({
        uid: r.uid,
        status: String(r.status || 'ACTIVE').toUpperCase(),
        deletedAt: r.deleted_at ? Number(r.deleted_at) : null
      }));
    });
  }

  async listEntitlementSnapshot({ limit = 500, offset = 0 } = {}) {
    return this._withTx(async (c) => {
      const res = await c.query(
        `SELECT u.uid,
                COALESCE(sb.active_until > NOW(), FALSE) AS vip_active,
                COALESCE(st.current_level, 0) AS lvl
         FROM users u
         LEFT JOIN subscriptions sb ON sb.uid = u.uid
         LEFT JOIN broadcaster_stats st ON st.uid = u.uid
         WHERE u.uid <> $1
         ORDER BY u.uid
         LIMIT $2 OFFSET $3`,
        [PLATFORM_TREASURY_UID, Number(limit) || 500, Number(offset) || 0]
      );
      return res.rows.map((r) => ({
        uid: r.uid,
        vipActive: r.vip_active === true,
        broadcastLevel: Number(r.lvl) || 0
      }));
    });
  }

  async listBadgeUsers({ phoneOnly = true } = {}) {
    return this._withTx(async (c) => {
      const res = await c.query(
        `SELECT u.uid, u.display_name, u.phone_number, u.phone_verified, u.email_verified,
                COALESCE(s.total_broadcast_seconds, 0) AS tbs,
                COALESCE(s.total_views, 0) AS tv,
                COALESCE(s.current_level, 0) AS lvl
         FROM users u
         LEFT JOIN broadcaster_stats s ON s.uid = u.uid
         WHERE u.uid <> $1 AND ($2::boolean = false OR u.phone_number <> '')
         ORDER BY tbs DESC, tv DESC
         LIMIT $3`,
        [PLATFORM_TREASURY_UID, Boolean(phoneOnly), BADGE_ADMIN_USERS_LIMIT]
      );
      return res.rows.map((r) => ({
        uid: r.uid,
        displayName: r.display_name,
        phoneNumber: r.phone_number || '',
        // A super admin reading this list has to be able to tell a proved number from a typed one.
        phoneVerified: r.phone_verified === true,
        emailVerified: r.email_verified === true,
        totalBroadcastSeconds: Number(r.tbs),
        totalViews: Number(r.tv),
        currentLevel: Number(r.lvl)
      }));
    });
  }

  async ensureUser(input) {
    return this._withTx((c) => this._ensureUserTx(c, input));
  }

  async getUserGateState(uid) {
    return this._withTx((c) => this._ensureUserTx(c, { uid }));
  }

  /**
   * The same gate state without a write transaction: two plain SELECTs, no upsert, no row locks.
   * Null when the user has no row yet, so the caller can fall back to the creating path once.
   */
  async getUserGateStateReadOnly(uid) {
    const safeUid = String(uid || '').trim();
    if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
    const userRes = await this.pool.query('SELECT * FROM users WHERE uid = $1', [safeUid]);
    if (userRes.rowCount === 0) return null;
    const walletRes = await this.pool.query('SELECT * FROM wallet_accounts WHERE uid = $1', [safeUid]);
    return {
      user: this._mapUser(userRes.rows[0]),
      wallet: walletRes.rowCount ? this._mapWallet(walletRes.rows[0]) : null
    };
  }

  async markAccessRevokePending({ uid, atMs = Date.now() } = {}) {
    const safeUid = String(uid || '').trim();
    if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
    await this.pool.query('UPDATE users SET access_revoke_pending_ms = $2 WHERE uid = $1', [safeUid, Number(atMs)]);
    return { uid: safeUid, accessRevokePendingMs: Number(atMs) };
  }

  async clearAccessRevokePending({ uid } = {}) {
    const safeUid = String(uid || '').trim();
    if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
    await this.pool.query('UPDATE users SET access_revoke_pending_ms = NULL WHERE uid = $1', [safeUid]);
    return { uid: safeUid, accessRevokePendingMs: null };
  }

  /** The same mark on the database path: one UPDATE, no token work. */
  async markSessionsValidAfter({ uid, atMs = Date.now() } = {}) {
    const safeUid = String(uid || '').trim();
    if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
    // GREATEST for the same reason as the memory twin: a smaller write must not lower a mark that
    // already refused tokens.
    const res = await this.pool.query(
      'UPDATE users SET sessions_valid_after_ms = GREATEST(sessions_valid_after_ms, $2), updated_at = NOW() WHERE uid = $1 RETURNING *',
      [safeUid, Number(atMs)]
    );
    // No row means nothing was marked: say so instead of answering with a 0 that reads like a mark.
    if (res.rowCount === 0) return { uid: safeUid, sessionsValidAfterMs: null, matched: false };
    return { uid: res.rows[0].uid, sessionsValidAfterMs: Number(res.rows[0].sessions_valid_after_ms || 0), matched: true };
  }

  async markUnderageLockPending({ uid, atMs = Date.now() } = {}) {
    const safeUid = String(uid || '').trim();
    if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
    await this.pool.query('UPDATE users SET underage_lock_pending_ms = $2 WHERE uid = $1', [safeUid, Number(atMs)]);
    return { uid: safeUid, underageLockPendingMs: Number(atMs) };
  }

  async clearUnderageLockPending({ uid } = {}) {
    const safeUid = String(uid || '').trim();
    if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
    await this.pool.query('UPDATE users SET underage_lock_pending_ms = NULL WHERE uid = $1', [safeUid]);
    return { uid: safeUid, underageLockPendingMs: null };
  }

  async assertUserCanOperate(uid, { requireAgeVerified = true } = {}) {
    return this._withTx(async (c) => {
      const { user, wallet } = await this._ensureUserTx(c, { uid });
      if (requireAgeVerified) {
        assertAdultVerified(user);
      } else {
        assertAccountActive(user);
      }
      return { user, wallet };
    });
  }

  async getIapTransaction(purchaseToken) {
    return this._withTx(async (c) => {
      const res = await c.query(`SELECT * FROM iap_transactions WHERE purchase_token = $1`, [purchaseToken]);
      if (res.rowCount === 0) return null;
      const r = res.rows[0];
      return {
        purchaseToken: r.purchase_token,
        orderId: r.order_id,
        uid: r.uid,
        packageId: r.package_id,
        productId: r.product_id,
        coinsCredited: Number(r.coins_credited),
        amountMicros: Number(r.amount_micros),
        currencyCode: r.currency_code,
        amountSource: r.amount_source || 'catalog_usd',
        purchaseState: r.purchase_state,
        acknowledged: r.acknowledged,
        obfuscatedExternalAccountId: r.obfuscated_external_account_id,
        isVoided: Boolean(r.is_voided),
        voidedAt: r.voided_at,
        voidedReason: r.voided_reason,
        verificationSource: r.verification_source,
        verifiedAt: r.verified_at
      };
    });
  }

  async markIapAcknowledged(purchaseToken) {
    const res = await this.pool.query(
      `UPDATE iap_transactions SET acknowledged = TRUE WHERE purchase_token = $1`,
      [purchaseToken]
    );
    return res.rowCount > 0;
  }

  async getActiveBoostUntil(uid) {
    const res = await this.pool.query(
      `SELECT max(created_at) AS latest FROM ledger_entries WHERE uid = $1 AND entry_type = ANY($2)`,
      [uid, BOOST_ENTRY_TYPES]
    );
    const latest = res.rows[0]?.latest ? new Date(res.rows[0].latest).getTime() : 0;
    return boostExpiryFrom(latest);
  }


  async _subscriptionViewTx(c, uid) {
    const res = await c.query(`SELECT * FROM subscriptions WHERE uid = $1`, [uid]);
    const row = res.rows[0] || null;
    const plan = row ? resolveSubscriptionPlan(row.plan_id) : null;
    const until = row?.active_until ? new Date(row.active_until).getTime() : 0;
    const active = until > this.now();
    return {
      active,
      planId: row?.plan_id || null,
      productId: row?.product_id || null,
      activeUntilMs: until,
      autoRenewing: Boolean(row?.auto_renewing),
      badge: active && plan ? plan.badge : null,
      coinsPerPeriod: plan ? plan.coinsPerPeriod : 0,
      includesMonthlyBoost: Boolean(plan?.includesMonthlyBoost)
    };
  }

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
    return this._withTx(async (c) => {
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
      const otherOwner = await c.query(
        `SELECT 1 FROM subscription_grants WHERE purchase_token = $1 AND uid <> $2 LIMIT 1`,
        [purchaseToken, uid]
      );
      if (otherOwner.rowCount > 0) {
        throw new CallEngineError('DUPLICATE_PURCHASE_TOKEN_OTHER_USER', 'رمز الاشتراك مسجل لحساب مستخدم آخر', 409);
      }
      // A period that does not end later than one already granted on this token is the same
      // period. The grant key alone cannot decide that: it carries the order id, and a period
      // replayed under a different order id would insert a second row and credit the coins twice.
      const samePeriod = await c.query(
        `SELECT coins_credited FROM subscription_grants
          WHERE purchase_token = $1 AND grant_key <> $2 AND period_end >= to_timestamp(($3 - 60000) / 1000.0)
          LIMIT 1`,
        [purchaseToken, grantKey, until]
      );
      if (samePeriod.rowCount > 0) {
        const { wallet } = await this._ensureUserTx(c, { uid, displayName, email });
        return {
          wallet,
          creditedCoins: Number(samePeriod.rows[0].coins_credited) || 0,
          duplicate: true,
          duplicatePeriod: true,
          subscription: await this._subscriptionViewTx(c, uid)
        };
      }
      const insGrant = await c.query(
        `INSERT INTO subscription_grants (grant_key, uid, plan_id, purchase_token, order_id, coins_credited, period_end)
         VALUES ($1,$2,$3,$4,$5,$6,to_timestamp($7 / 1000.0))
         ON CONFLICT (grant_key) DO NOTHING
         RETURNING *`,
        [grantKey, uid, plan.planId, purchaseToken, orderId, Number(plan.coinsPerPeriod) || 0, until]
      );
      if (insGrant.rowCount === 0) {
        const existing = await c.query(`SELECT * FROM subscription_grants WHERE grant_key = $1`, [grantKey]);
        const exRow = existing.rows[0];
        if (exRow && exRow.uid === uid) {
          const { wallet } = await this._ensureUserTx(c, { uid, displayName, email });
          return {
            wallet,
            creditedCoins: Number(exRow.coins_credited),
            duplicate: true,
            subscription: await this._subscriptionViewTx(c, uid)
          };
        }
        throw new CallEngineError('DUPLICATE_SUBSCRIPTION_TOKEN_OTHER_USER', 'رمز الاشتراك مسجل لحساب مستخدم آخر', 409);
      }
      const { user, wallet } = await this._ensureUserTx(c, { uid, displayName, email });
      assertAccountActive(user);
      const coins = Number(plan.coinsPerPeriod) || 0;
      const upd = await c.query(
        `UPDATE wallet_accounts
         SET points_balance = points_balance + $1,
             total_accumulated_points = total_accumulated_points + $1,
             updated_at = NOW()
         WHERE uid = $2
         RETURNING *`,
        [coins, uid]
      );
      const updatedWallet = this._mapWallet(upd.rows[0]);
      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'SUBSCRIPTION_GRANT','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
        [
          crypto.randomUUID(),
          uid,
          coins,
          updatedWallet.pointsBalance,
          `sub_grant_${grantKey}`,
          orderId || purchaseToken,
          `نقاط العضوية الشهرية (+${coins} نقطة)`,
          JSON.stringify({ planId: plan.planId, productId: plan.productId, orderId, purchaseToken, activeUntilMs: until, paidCoins: coins }),
          this.now()
        ]
      );
      await c.query(
        `INSERT INTO subscriptions (uid, plan_id, product_id, active_until, auto_renewing, last_order_id, last_purchase_token, price_usd, verification_source, updated_at)
         VALUES ($1,$2,$3,to_timestamp($4 / 1000.0),$5,$6,$7,$8,$9,NOW())
         ON CONFLICT (uid) DO UPDATE SET
           plan_id = EXCLUDED.plan_id,
           product_id = EXCLUDED.product_id,
           active_until = GREATEST(subscriptions.active_until, EXCLUDED.active_until),
           auto_renewing = EXCLUDED.auto_renewing,
           last_order_id = EXCLUDED.last_order_id,
           last_purchase_token = EXCLUDED.last_purchase_token,
           price_usd = EXCLUDED.price_usd,
           verification_source = EXCLUDED.verification_source,
           updated_at = NOW()`,
        [uid, plan.planId, plan.productId, until, Boolean(autoRenewing), orderId, purchaseToken, Number(priceUsd) || 0, verificationSource]
      );
      if (plan.includesMonthlyBoost) {
        await c.query(
          `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
           VALUES ($1,$2,'SUBSCRIPTION_BOOST','POINTS',0,$3,$4,$5,$6,$7, to_timestamp($8::double precision/1000))`,
          [
            crypto.randomUUID(),
            uid,
            updatedWallet.pointsBalance,
            `sub_boost_${grantKey}`,
            orderId || purchaseToken,
            'تعزيز مجاني ضمن العضوية (24 ساعة)',
            JSON.stringify({ planId: plan.planId, purchaseToken, orderId }),
            this.now()
          ]
        );
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details)
         VALUES ($1, 'SUBSCRIPTION_GRANTED', $2, $3)`,
        [uid, plan.planId, JSON.stringify({ coins, activeUntilMs: until, orderId, autoRenewing })]
      );
      return {
        wallet: updatedWallet,
        creditedCoins: coins,
        duplicate: false,
        subscription: await this._subscriptionViewTx(c, uid)
      };
    });
  }

  async getSubscription(uid) {
    return this._read((c) => this._subscriptionViewTx(c, uid));
  }

  /** Which account already redeemed this Play purchase token, or null. See the memory store's. */
  async getSubscriptionUidByPurchaseToken(purchaseToken) {
    if (!purchaseToken) return null;
    return this._read(async (c) => {
      const res = await c.query(
        `SELECT uid FROM subscription_grants WHERE purchase_token = $1 LIMIT 1`,
        [purchaseToken]
      );
      return res.rowCount > 0 ? res.rows[0].uid : null;
    });
  }

  async endSubscription(uid, { reason = 'EXPIRED' } = {}) {
    return this._withTx(async (c) => {
      const res = await c.query(
        `UPDATE subscriptions
         SET auto_renewing = FALSE, active_until = LEAST(active_until, NOW()), updated_at = NOW()
         WHERE uid = $1
         RETURNING *`,
        [uid]
      );
      const ended = res.rowCount > 0;
      if (ended) {
        await c.query(
          `INSERT INTO audit_logs (actor_uid, action, target_id, details)
           VALUES ($1, 'SUBSCRIPTION_ENDED', $2, $3)`,
          [uid, reason, JSON.stringify({ reason })]
        );
      }
      return { ended, subscription: await this._subscriptionViewTx(c, uid) };
    });
  }

  async voidSubscription({ purchaseToken, reason = 'RTDN_SUBSCRIPTION_REVOKED', clawback = true }) {
    return this._withTx(async (c) => {
      const gres = await c.query(`SELECT * FROM subscription_grants WHERE purchase_token = $1`, [purchaseToken]);
      if (gres.rowCount === 0) {
        throw new CallEngineError('SUBSCRIPTION_NOT_FOUND', 'الاشتراك غير موجود', 404);
      }
      const uid = gres.rows[0].uid;
      await this._ensureUserTx(c, { uid });
      let coinsClawedBack = 0;
      let addedDebt = 0;
      if (clawback) {
        for (const g of gres.rows) {
          const key = `sub_clawback_${g.grant_key}`;
          const seen = await c.query(`SELECT delta FROM ledger_entries WHERE idempotency_key = $1`, [key]);
          if (seen.rowCount > 0) continue;
          const { wallet } = await this._ensureUserTx(c, { uid });
          const coins = Number(g.coins_credited) || 0;
          const paidAvailable = Math.max(0, wallet.pointsBalance - (wallet.freeCoinsRemaining || 0));
          const clawedPaid = Math.min(paidAvailable, coins);
          const clawedFree = Math.min(wallet.freeCoinsRemaining || 0, coins - clawedPaid);
          const deducted = clawedPaid + clawedFree;
          const debt = coins - deducted;
          const upd = await c.query(
            `UPDATE wallet_accounts
             SET points_balance = points_balance - $1,
                 free_coins_remaining = GREATEST(0, free_coins_remaining - $2),
                 debt_coins = debt_coins + $3,
                 updated_at = NOW()
             WHERE uid = $4 RETURNING *`,
            [deducted, clawedFree, debt, uid]
          );
          const after = this._mapWallet(upd.rows[0]);
          await c.query(
            `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
             VALUES ($1,$2,'SUBSCRIPTION_CLAWBACK','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
            [crypto.randomUUID(), uid, -deducted, after.pointsBalance, key, purchaseToken, `استرداد اشتراك (-${coins} نقطة)`, JSON.stringify({ purchaseToken, reason, coins, deducted, clawedPaid, clawedFree, debt }),
              this.now()
            ]
          );
          coinsClawedBack += coins;
          addedDebt += debt;
        }
      }
      await c.query(
        `UPDATE subscriptions SET auto_renewing = FALSE, active_until = LEAST(active_until, NOW()), updated_at = NOW() WHERE uid = $1`,
        [uid]
      );
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ('system', 'SUBSCRIPTION_VOIDED', $1, $2)`,
        [uid, JSON.stringify({ purchaseToken, reason, clawback, coinsClawedBack, addedDebt })]
      );
      return { ok: true, uid, coinsClawedBack, addedDebt, subscription: await this._subscriptionViewTx(c, uid) };
    });
  }

  /**
   * The same availability the memory store computes, against Postgres.
   *
   * One helper, called by the wallet summary and by the payout check, so the number a user is shown
   * and the number the payout is refused against cannot drift apart.
   */
  async _earningsAvailabilityTx(c, uid, wallet) {
    // Only the withdrawable part of each earnings bucket is money, and only the withdrawable part of
    // a recent credit can be unsettled: subtracting a non-withdrawable credit from a withdrawable
    // total would under-report what the host can actually take.
    const earningsCoins = (wallet.hostEarningsWithdrawableCoins || 0) + (wallet.subAgentsEarningsWithdrawableCoins || 0);
    const config = await this._getEconomyConfigTx(c);
    const holdMs = resolvePayoutHoldMs({ overrideHours: config.payoutHoldHoursOverride, env: this.env });
    let unsettledCoins = 0;
    if (holdMs > 0) {
      const cutoffIso = new Date(this.now() - holdMs).toISOString();
      const uRes = await c.query(
        `SELECT COALESCE(SUM(COALESCE(NULLIF(metadata->>'withdrawableCoins', '')::int, 0)), 0) AS unsettled FROM ledger_entries
         WHERE uid = $1 AND bucket IN ('HOST_EARNINGS','AGENCY_EARNINGS') AND delta > 0
           AND entry_type <> 'WITHDRAWAL_REFUND' AND created_at > $2`,
        [uid, cutoffIso]
      );
      unsettledCoins = Number(uRes.rows[0]?.unsettled || 0);
    }
    return {
      availableEarningsCoins: Math.max(0, earningsCoins - unsettledCoins),
      unsettledCoins,
      settlementHoldHours: Math.round(holdMs / 3600000)
    };
  }

  async setCoinTransferSwitch({ actorUid, uid, enabled, reason = null }) {
    const next = enabled === true;
    const why = String(reason || '').trim();
    if (next && !why) {
      throw new CallEngineError('COIN_TRANSFER_REASON_REQUIRED', 'تشغيل تحويل العملات يحتاج سبباً مسجلاً', 400);
    }
    // The same refusal as the memory store: the rate is set before the first account is opened, so
    // no account can end up with the payout route closed and no rate to transfer at.
    if (next) {
      const rateRes = await this.pool.query(`SELECT coin_transfer_coins_per_usd FROM economy_config LIMIT 1`);
      const rate = rateRes.rowCount ? rateRes.rows[0].coin_transfer_coins_per_usd : null;
      if (rate === null || rate === undefined) {
        throw new CallEngineError(
          'COIN_TRANSFER_RATE_REQUIRED',
          'لازم تحدد سعر تحويل العملات قبل ما تفتح الخيار للحساب.',
          409
        );
      }
    }
    return this._withTx(async (c) => {
      const res = await c.query(
        `UPDATE users
            SET coin_transfer_enabled = $2,
                coin_transfer_enabled_at = CASE WHEN $2 THEN NOW() ELSE NULL END,
                coin_transfer_enabled_by = CASE WHEN $2 THEN $3 ELSE NULL END
          WHERE uid = $1
          RETURNING uid, coin_transfer_enabled`,
        [uid, next, String(actorUid || '')]
      );
      if (res.rowCount === 0) throw new CallEngineError('USER_NOT_FOUND', 'لا يوجد حساب بهذا المعرّف.', 404);
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,$2,$3,$4)`,
        [String(actorUid || ''), next ? 'COIN_TRANSFER_ENABLED' : 'COIN_TRANSFER_DISABLED', uid, JSON.stringify({ reason: why || null })]
      );
      return { uid, enabled: next };
    });
  }

  async isCoinTransferEnabled({ uid }) {
    const res = await this.pool.query(`SELECT coin_transfer_enabled FROM users WHERE uid = $1`, [uid]);
    return res.rowCount > 0 && res.rows[0].coin_transfer_enabled === true;
  }

  /**
   * The transfer, in one transaction: the earned debit, the treasury credit, both ledger rows and
   * the transfer row commit together or not at all, so a half-move cannot exist. The unique index on
   * (uid, client_request_key) is what settles two racing resends: the loser reads the winner's row.
   */
  async createCoinTransfer({ uid, coins, clientRateCoinsPerUsd, idempotencyKey = null }) {
    const key = String(idempotencyKey || '').trim();
    if (!key) throw new CallEngineError('IDEMPOTENCY_KEY_REQUIRED', 'طلب التحويل يحتاج مفتاح إعادة محاولة', 400);
    const readTransfer = async (q) => {
      const prior = await q(`SELECT * FROM coin_transfers WHERE uid = $1 AND client_request_key = $2 LIMIT 1`, [uid, key]);
      if (prior.rowCount === 0) return null;
      const row = prior.rows[0];
      if (Number(row.coins) !== Number(coins)) {
        throw new CallEngineError('IDEMPOTENCY_KEY_REUSED', 'مفتاح إعادة المحاولة استُخدم بمبلغ مختلف', 409, {
          transferId: row.id,
          coins: Number(row.coins)
        });
      }
      return { transfer: this._mapCoinTransfer(row), duplicate: true };
    };
    const already = await readTransfer((sql, params) => this.pool.query(sql, params));
    if (already) return already;
    try {
      return await this._withTx(async (c) => {
        const replay = await readTransfer((sql, params) => c.query(sql, params));
        if (replay) return replay;
        const userRes = await c.query(`SELECT coin_transfer_enabled FROM users WHERE uid = $1`, [uid]);
        if (userRes.rowCount === 0) throw new CallEngineError('USER_NOT_FOUND', 'لا يوجد حساب بهذا المعرّف.', 404);
        if (userRes.rows[0].coin_transfer_enabled !== true) {
          throw new CallEngineError('COIN_TRANSFER_DISABLED', 'خيار تحويل العملات غير مفعّل لهذا الحساب', 403);
        }
        const config = await this._getEconomyConfigTx(c);
        const rate = Number(config.coinTransferCoinsPerUsd);
        if (!Number.isFinite(rate) || rate <= 0) {
          throw new CallEngineError('COIN_TRANSFER_RATE_UNSET', 'سعر تحويل العملات غير محدد بعد', 409);
        }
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
        const { wallet } = await this._ensureUserTx(c, { uid });
        const availability = await this._earningsAvailabilityTx(c, uid, wallet);
        if (availability.availableEarningsCoins < amount) {
          throw new CallEngineError('INSUFFICIENT_EARNINGS', 'رصيد الأرباح القابل للتحويل غير كافٍ', 402, {
            availableEarnings: availability.availableEarningsCoins,
            unsettledCoins: availability.unsettledCoins,
            settlementHoldHours: availability.settlementHoldHours,
            requested: amount
          });
        }
        // The row is locked before it is read, so two transfers on one account serialise here rather
        // than both reading the same balance and both believing it is enough.
        const lockedRes = await c.query(
          `SELECT host_earnings_coins, sub_agents_earnings_coins,
                  host_earnings_withdrawable_coins, sub_agents_earnings_withdrawable_coins
             FROM wallet_accounts WHERE uid = $1 FOR UPDATE`,
          [uid]
        );
        const locked = lockedRes.rows[0];
        const fromAgency = Math.min(Number(locked.sub_agents_earnings_withdrawable_coins || 0), amount);
        const fromHost = amount - fromAgency;
        if (fromHost > Number(locked.host_earnings_withdrawable_coins || 0)) {
          // The availability read and the locked row disagree: refuse rather than debit a bucket
          // past zero, and say which number moved.
          throw new CallEngineError('INSUFFICIENT_EARNINGS', 'رصيد الأرباح القابل للتحويل غير كافٍ', 402, {
            availableEarnings: availability.availableEarningsCoins,
            requested: amount
          });
        }
        const upd = await c.query(
          `UPDATE wallet_accounts
              SET sub_agents_earnings_coins = sub_agents_earnings_coins - $2,
                  sub_agents_earnings_withdrawable_coins = sub_agents_earnings_withdrawable_coins - $2,
                  host_earnings_coins = host_earnings_coins - $3,
                  host_earnings_withdrawable_coins = host_earnings_withdrawable_coins - $3,
                  updated_at = NOW()
            WHERE uid = $1
            RETURNING *`,
          [uid, fromAgency, fromHost]
        );
        const after = this._mapWallet(upd.rows[0]);
        const transferId = `cointx_${crypto.randomUUID()}`;
        const usdCents = Math.floor((amount * 100) / rate);
        for (const debit of coinTransferDebits({ uid, key, fromHost, fromAgency, wallet: after, rate, usdCents })) {
          await c.query(
            `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
             VALUES ($1,$2,'COIN_TRANSFER_DEBIT',$3,$4,$5,$6,$7,$8,$9, to_timestamp($10::double precision/1000))`,
            [crypto.randomUUID(), uid, debit.bucket, debit.delta, debit.balanceAfter, debit.idempotencyKey,
              transferId, 'تحويل أرباح إلى المنصة', JSON.stringify(debit.metadata), this.now()]
          );
        }
        await this._creditPlatformRevenueTx(c, {
          amount,
          idempotencyKey: `coin-transfer-credit:${uid}:${key}`,
          referenceId: transferId,
          description: 'تحويل أرباح من وكيل',
          metadata: { rateCoinsPerUsd: rate, usdCents, fromUid: uid }
        });
        const inserted = await c.query(
          `INSERT INTO coin_transfers (id, uid, coins, rate_coins_per_usd, usd_cents, from_host_coins, from_agency_coins, status, client_request_key)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'COMPLETED',$8)
           RETURNING *`,
          [transferId, uid, amount, rate, usdCents, fromHost, fromAgency, key]
        );
        await c.query(
          `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'COIN_TRANSFER_SENT',$2,$3)`,
          [uid, transferId, JSON.stringify({ coins: amount, rateCoinsPerUsd: rate, usdCents })]
        );
        return { transfer: this._mapCoinTransfer(inserted.rows[0]), duplicate: false };
      });
    } catch (err) {
      // Two resends race past the replay read above; the unique index decides, and the loser is the
      // same attempt, so it answers with the winner's row instead of failing.
      if (err && (err.code === '23505' || err.code === 'IDEMPOTENCY_KEY_REUSED')) {
        const again = await readTransfer((sql, params) => this.pool.query(sql, params));
        if (again) return again;
      }
      throw err;
    }
  }

  _mapCoinTransfer(row) {
    return {
      id: row.id,
      uid: row.uid,
      coins: Number(row.coins),
      rateCoinsPerUsd: Number(row.rate_coins_per_usd),
      usdCents: Number(row.usd_cents),
      fromHostCoins: Number(row.from_host_coins || 0),
      fromAgencyCoins: Number(row.from_agency_coins || 0),
      status: row.status,
      createdAtMs: row.created_at ? new Date(row.created_at).getTime() : null
    };
  }

  // ---- the agent program, against Postgres ------------------------------------------------

  _agentRewardsEnabledSync() {
    return resolveAgentRewardsEnabled(this.env);
  }

  _mapGiftGrant(row) {
    return {
      id: row.id,
      agentUid: row.agent_uid,
      giftId: row.gift_id,
      giftName: row.gift_name || '',
      coinsValue: Number(row.coins_value || 0),
      status: row.status,
      issuanceId: row.issuance_id || null,
      transferredToUid: row.transferred_to_uid || null,
      transferredAtMs: row.transferred_at ? new Date(row.transferred_at).getTime() : null,
      transferKey: row.transfer_key || null,
      createdAtMs: row.created_at ? new Date(row.created_at).getTime() : null
    };
  }

  _mapRewardIssuance(row) {
    return {
      id: row.id,
      uid: row.uid,
      coins: Number(row.coins || 0),
      giftId: row.gift_id || null,
      giftName: row.gift_name || '',
      giftQuantity: Number(row.gift_quantity || 0),
      reasonCode: row.reason_code,
      note: row.note || '',
      actorUid: row.actor_uid || '',
      createdAtMs: row.created_at ? new Date(row.created_at).getTime() : null
    };
  }

  async issueAgentReward({ actorUid = '', uid, coins = 0, giftId = null, giftQuantity = 0, reasonCode, note = '', idempotencyKey }) {
    if (!this._agentRewardsEnabledSync()) {
      throw new CallEngineError('FEATURE_DISABLED', 'ميزة الوكلاء متوقفة مؤقتاً (AGENT_REWARDS_ENABLED) حتى يشغّلها المالك.', 503, { feature: 'AGENT_REWARDS_ENABLED' });
    }
    const targetUid = String(uid || '').trim();
    if (!targetUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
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
    const key = String(idempotencyKey || '').trim();
    if (!key) throw new CallEngineError('IDEMPOTENCY_KEY_REQUIRED', 'طلب المكافأة يحتاج مفتاح إعادة محاولة', 400);
    const trimmedNote = normalizeRewardNote(note);

    return this._withTx(async (c) => {
      const replay = await c.query(
        `SELECT * FROM agent_reward_issuances WHERE uid = $1 AND client_request_key = $2 LIMIT 1`,
        [targetUid, key]
      );
      if (replay.rowCount > 0) {
        const row = replay.rows[0];
        if (Number(row.coins) !== amount || Number(row.gift_quantity) !== quantity || String(row.gift_id || '') !== wantedGiftId) {
          throw new CallEngineError('IDEMPOTENCY_KEY_REUSED', 'مفتاح إعادة المحاولة استُخدم بمكافأة مختلفة', 409, { issuanceId: row.id });
        }
        return { issuance: this._mapRewardIssuance(row), grants: [], duplicate: true };
      }
      const target = await c.query(`SELECT uid, is_agent, deleted_at FROM users WHERE uid = $1`, [targetUid]);
      if (target.rowCount === 0 || target.rows[0].deleted_at) {
        throw new CallEngineError('USER_NOT_FOUND', 'لا يوجد حساب بهذا المعرّف.', 404);
      }
      if (target.rows[0].is_agent !== true) {
        throw new CallEngineError('REWARD_TARGET_NOT_AGENT', 'المكافأة تُصرف لحساب وكيل فقط', 409);
      }
      // The catalog read goes through the same resolver the send path uses, so a gift id the
      // platform does not sell is refused here too.
      const catalogRes = await c.query(
        `SELECT gift_id, name_ar, coins_cost, is_active FROM gift_catalog WHERE gift_id = $1`,
        [wantedGiftId]
      );
      let gift = null;
      if (wantedGiftId) {
        const row = catalogRes.rows[0];
        if (!row) throw new CallEngineError('UNKNOWN_GIFT_ID', 'معرف الهدية غير معتمد في كتالوج الخادم', 400);
        if (row.is_active === false) throw new CallEngineError('GIFT_UNAVAILABLE', 'هذه الهدية غير متاحة حالياً', 400);
        gift = { giftId: row.gift_id, name: row.name_ar, coinsCost: Number(row.coins_cost) };
      }
      const issuanceId = `rew_${crypto.randomUUID()}`;
      const nowMs = this.now();
      if (amount > 0) {
        const upd = await c.query(
          `UPDATE wallet_accounts
              SET points_balance = points_balance + $2,
                  total_accumulated_points = total_accumulated_points + $2,
                  updated_at = NOW()
            WHERE uid = $1
            RETURNING *`,
          [targetUid, amount]
        );
        if (upd.rowCount === 0) {
          // A wallet row is created by the first credit; an agent with none gets one here so the
          // reward has somewhere to land instead of failing on a missing row.
          const { wallet } = await this._ensureUserTx(c, { uid: targetUid });
          const again = await c.query(
            `UPDATE wallet_accounts
                SET points_balance = points_balance + $2,
                    total_accumulated_points = total_accumulated_points + $2,
                    updated_at = NOW()
              WHERE uid = $1
              RETURNING *`,
            [targetUid, amount]
          );
          if (again.rowCount === 0) throw new CallEngineError('WALLET_NOT_FOUND', 'لا يوجد محفظة لهذا الحساب', 409, { balance: wallet.pointsBalance });
        }
        const after = this._mapWallet((upd.rowCount > 0 ? upd : await c.query(`SELECT * FROM wallet_accounts WHERE uid = $1`, [targetUid])).rows[0]);
        await c.query(
          `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
           VALUES ($1,$2,'PLATFORM_REWARD','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
          [crypto.randomUUID(), targetUid, amount, after.pointsBalance, `agent_reward:${targetUid}:${key}`, issuanceId,
            `مكافأة من المنصة (${reason}) +${amount} نقطة`,
            JSON.stringify({ issuanceId, reasonCode: reason, issuedBy: String(actorUid || ''), note: trimmedNote, freeCoins: 0 }),
            this.now()]
        );
      }
      const grants = [];
      for (let i = 0; i < quantity; i += 1) {
        const inserted = await c.query(
          `INSERT INTO agent_gift_grants (id, agent_uid, gift_id, gift_name, coins_value, issuance_id, status, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,'HELD', to_timestamp($7::double precision/1000))
           RETURNING *`,
          [`agg_${crypto.randomUUID()}`, targetUid, gift.giftId, gift.name || '', Number(gift.coinsCost) || 0, issuanceId, nowMs]
        );
        grants.push(this._mapGiftGrant(inserted.rows[0]));
      }
      const ins = await c.query(
        `INSERT INTO agent_reward_issuances
           (id, uid, coins, gift_id, gift_quantity, reason_code, note, actor_uid, client_request_key, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, to_timestamp($10::double precision/1000))
         RETURNING *`,
        [issuanceId, targetUid, amount, gift ? gift.giftId : null, quantity, reason, trimmedNote, String(actorUid || ''), key, nowMs]
      );
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'AGENT_REWARD_ISSUED',$2,$3)`,
        [String(actorUid || ''), targetUid, JSON.stringify({ issuanceId, coins: amount, giftId: gift ? gift.giftId : null, giftQuantity: quantity, reasonCode: reason, note: trimmedNote })]
      );
      return { issuance: this._mapRewardIssuance(ins.rows[0]), grants, duplicate: false };
    });
  }

  async transferAgentCoins({ uid, recipientUid, coins, note = '', idempotencyKey }) {
    if (!this._agentRewardsEnabledSync()) {
      throw new CallEngineError('FEATURE_DISABLED', 'ميزة الوكلاء متوقفة مؤقتاً (AGENT_REWARDS_ENABLED) حتى يشغّلها المالك.', 503, { feature: 'AGENT_REWARDS_ENABLED' });
    }
    const fromUid = String(uid || '').trim();
    const toUid = String(recipientUid || '').trim();
    if (!toUid) throw new CallEngineError('INVALID_RECIPIENT', 'مستلم التحويل مطلوب', 400);
    if (toUid === fromUid) throw new CallEngineError('INVALID_RECIPIENT', 'لا يمكن تحويل العملات إلى الحساب نفسه', 400);
    if (toUid === PLATFORM_TREASURY_UID) {
      throw new CallEngineError('INVALID_RECIPIENT', 'استخدم خيار إرسال الكوينز للتحويل إلى المنصة', 400);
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
    const trimmedNote = normalizeRewardNote(note);

    const readTransfer = async (q) => {
      const prior = await q(`SELECT * FROM agent_coin_transfers WHERE from_uid = $1 AND client_request_key = $2 LIMIT 1`, [fromUid, key]);
      if (prior.rowCount === 0) return null;
      const row = prior.rows[0];
      if (Number(row.coins) !== amount || row.to_uid !== toUid) {
        throw new CallEngineError('IDEMPOTENCY_KEY_REUSED', 'مفتاح إعادة المحاولة استُخدم بتحويل مختلف', 409, { transferId: row.id });
      }
      return { transfer: publicAgentTransfer({ id: row.id, fromUid: row.from_uid, toUid: row.to_uid, coins: Number(row.coins), note: row.note || '', createdAtMs: row.created_at ? new Date(row.created_at).getTime() : null }), duplicate: true };
    };
    const already = await readTransfer((sql, params) => this.pool.query(sql, params));
    if (already) return already;

    try {
      return await this._withTx(async (c) => {
        const replay = await readTransfer((sql, params) => c.query(sql, params));
        if (replay) return replay;
        const senderRes = await c.query(`SELECT uid, is_agent, deleted_at FROM users WHERE uid = $1`, [fromUid]);
        if (senderRes.rowCount === 0 || senderRes.rows[0].deleted_at) {
          throw new CallEngineError('USER_NOT_FOUND', 'لا يوجد حساب بهذا المعرّف.', 404);
        }
        if (senderRes.rows[0].is_agent !== true) {
          throw new CallEngineError('AGENT_ONLY', 'هذه الميزة للحسابات الوكيلة فقط: عملات المستخدم تبقى داخل حسابه.', 403, { badge: null });
        }
        const recipientRes = await c.query(`SELECT uid, deleted_at FROM users WHERE uid = $1`, [toUid]);
        if (recipientRes.rowCount === 0 || recipientRes.rows[0].deleted_at) {
          throw new CallEngineError('RECIPIENT_NOT_FOUND', 'المستلم غير موجود', 404);
        }
        await this._ensureUserTx(c, { uid: fromUid });
        await this._ensureUserTx(c, { uid: toUid });
        // Both rows are locked in one statement, ordered by uid, so two transfers between the same
        // pair cannot deadlock and neither can read a balance the other is about to change.
        const locked = await c.query(
          `SELECT uid, points_balance, free_coins_remaining FROM wallet_accounts
            WHERE uid IN ($1,$2) ORDER BY uid FOR UPDATE`,
          [fromUid, toUid]
        );
        const senderRow = locked.rows.find((r) => r.uid === fromUid);
        const recipientRow = locked.rows.find((r) => r.uid === toUid);
        const balance = Number(senderRow?.points_balance || 0);
        if (balance < amount) {
          throw new CallEngineError('INSUFFICIENT_COINS', 'رصيد النقاط غير كافٍ للتحويل', 402, { balance, requested: amount });
        }
        const fundedFree = Math.min(Number(senderRow?.free_coins_remaining || 0), amount);
        const outRes = await c.query(
          `UPDATE wallet_accounts
              SET points_balance = points_balance - $2,
                  free_coins_remaining = free_coins_remaining - $3,
                  updated_at = NOW()
            WHERE uid = $1 RETURNING *`,
          [fromUid, amount, fundedFree]
        );
        const inRes = await c.query(
          `UPDATE wallet_accounts
              SET points_balance = points_balance + $2,
                  free_coins_remaining = free_coins_remaining + $3,
                  updated_at = NOW()
            WHERE uid = $1 RETURNING *`,
          [toUid, amount, fundedFree]
        );
        const afterOut = this._mapWallet(outRes.rows[0]);
        const afterIn = this._mapWallet(inRes.rows[0]);
        const transferId = `agtx_${crypto.randomUUID()}`;
        const nowMs = this.now();
        await c.query(
          `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
           VALUES ($1,$2,'AGENT_TRANSFER_OUT','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
          [crypto.randomUUID(), fromUid, -amount, afterOut.pointsBalance, `agent_transfer_out:${fromUid}:${key}`, transferId,
            `تحويل عملات إلى حساب (+${amount} للمستلم)`, JSON.stringify({ transferId, toUid, freeCoins: fundedFree, note: trimmedNote }), this.now()]
        );
        await c.query(
          `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
           VALUES ($1,$2,'AGENT_TRANSFER_IN','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
          [crypto.randomUUID(), toUid, amount, afterIn.pointsBalance, `agent_transfer_in:${fromUid}:${key}`, transferId,
            `عملات محوّلة من وكيل (+${amount} نقطة)`, JSON.stringify({ transferId, fromUid, freeCoins: fundedFree, note: trimmedNote }), this.now()]
        );
        const ins = await c.query(
          `INSERT INTO agent_coin_transfers (id, from_uid, to_uid, coins, note, client_request_key, created_at)
           VALUES ($1,$2,$3,$4,$5,$6, to_timestamp($7::double precision/1000))
           RETURNING *`,
          [transferId, fromUid, toUid, amount, trimmedNote, key, nowMs]
        );
        await c.query(
          `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'AGENT_COINS_TRANSFERRED',$2,$3)`,
          [fromUid, toUid, JSON.stringify({ transferId, coins: amount, freeCoins: fundedFree })]
        );
        return {
          transfer: publicAgentTransfer({ id: ins.rows[0].id, fromUid, toUid, coins: amount, note: trimmedNote, createdAtMs: nowMs }),
          duplicate: false,
          senderWallet: afterOut
        };
      });
    } catch (err) {
      if (err && err.code === '23505') {
        const again = await readTransfer((sql, params) => this.pool.query(sql, params));
        if (again) return again;
      }
      throw err;
    }
  }

  async transferAgentGift({ uid, grantId, recipientUid, idempotencyKey }) {
    if (!this._agentRewardsEnabledSync()) {
      throw new CallEngineError('FEATURE_DISABLED', 'ميزة الوكلاء متوقفة مؤقتاً (AGENT_REWARDS_ENABLED) حتى يشغّلها المالك.', 503, { feature: 'AGENT_REWARDS_ENABLED' });
    }
    const fromUid = String(uid || '').trim();
    const toUid = String(recipientUid || '').trim();
    const key = String(idempotencyKey || '').trim();
    if (!key) throw new CallEngineError('IDEMPOTENCY_KEY_REQUIRED', 'طلب التحويل يحتاج مفتاح إعادة محاولة', 400);
    if (!toUid) throw new CallEngineError('INVALID_RECIPIENT', 'مستلم الهدية مطلوب', 400);
    if (toUid === fromUid) throw new CallEngineError('INVALID_RECIPIENT', 'لا يمكن إرسال الهدية إلى الحساب نفسه', 400);
    return this._withTx(async (c) => {
      const senderRes = await c.query(`SELECT uid, is_agent, deleted_at FROM users WHERE uid = $1`, [fromUid]);
      if (senderRes.rowCount === 0 || senderRes.rows[0].deleted_at) {
        throw new CallEngineError('USER_NOT_FOUND', 'لا يوجد حساب بهذا المعرّف.', 404);
      }
      if (senderRes.rows[0].is_agent !== true) {
        throw new CallEngineError('AGENT_ONLY', 'هذه الميزة للحسابات الوكيلة فقط: عملات المستخدم تبقى داخل حسابه.', 403, { badge: null });
      }
      const replay = await c.query(
        `SELECT * FROM agent_gift_grants WHERE agent_uid = $1 AND transfer_key = $2 LIMIT 1`,
        [fromUid, key]
      );
      if (replay.rowCount > 0) {
        const row = replay.rows[0];
        if (row.transferred_to_uid !== toUid) {
          throw new CallEngineError('IDEMPOTENCY_KEY_REUSED', 'مفتاح إعادة المحاولة استُخدم بتحويل مختلف', 409, { grantId: row.id });
        }
        return { grant: this._mapGiftGrant(row), duplicate: true };
      }
      const recipientRes = await c.query(`SELECT uid, deleted_at FROM users WHERE uid = $1`, [toUid]);
      if (recipientRes.rowCount === 0 || recipientRes.rows[0].deleted_at) {
        throw new CallEngineError('RECIPIENT_NOT_FOUND', 'المستلم غير موجود', 404);
      }
      const grantRes = await c.query(
        `SELECT * FROM agent_gift_grants WHERE id = $1 AND agent_uid = $2 FOR UPDATE`,
        [String(grantId || '').trim(), fromUid]
      );
      if (grantRes.rowCount === 0) {
        throw new CallEngineError('GIFT_GRANT_NOT_FOUND', 'لا توجد هدية بهذا المعرّف في حسابك', 404);
      }
      const grant = grantRes.rows[0];
      if (grant.status !== 'HELD') {
        throw new CallEngineError('GIFT_GRANT_ALREADY_TRANSFERRED', 'هذه الهدية أُرسلت بالفعل', 409, { transferredToUid: grant.transferred_to_uid });
      }
      const upd = await c.query(
        `UPDATE agent_gift_grants
            SET status = 'TRANSFERRED', transferred_to_uid = $2, transferred_at = NOW(), transfer_key = $3
          WHERE id = $1 AND status = 'HELD'
          RETURNING *`,
        [grant.id, toUid, key]
      );
      if (upd.rowCount === 0) {
        throw new CallEngineError('GIFT_GRANT_ALREADY_TRANSFERRED', 'هذه الهدية أُرسلت بالفعل', 409);
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'AGENT_GIFT_TRANSFERRED',$2,$3)`,
        [fromUid, toUid, JSON.stringify({ grantId: grant.id, giftId: grant.gift_id, issuanceId: grant.issuance_id })]
      );
      return { grant: this._mapGiftGrant(upd.rows[0]), duplicate: false };
    });
  }

  async getAgentPayoutMethod(uid) {
    if (!this._agentRewardsEnabledSync()) {
      throw new CallEngineError('FEATURE_DISABLED', 'ميزة الوكلاء متوقفة مؤقتاً (AGENT_REWARDS_ENABLED) حتى يشغّلها المالك.', 503, { feature: 'AGENT_REWARDS_ENABLED' });
    }
    const res = await this.pool.query(`SELECT * FROM agent_payout_methods WHERE uid = $1`, [String(uid || '').trim()]);
    if (res.rowCount === 0) return null;
    const row = res.rows[0];
    return {
      uid: row.uid,
      method: row.method,
      label: row.label || '',
      note: row.note || '',
      setBy: row.set_by || '',
      setAtMs: row.set_at ? new Date(row.set_at).getTime() : null
    };
  }

  async setAgentPayoutMethod({ actorUid = '', uid, method, label = '', note = '', reason }) {
    if (!this._agentRewardsEnabledSync()) {
      throw new CallEngineError('FEATURE_DISABLED', 'ميزة الوكلاء متوقفة مؤقتاً (AGENT_REWARDS_ENABLED) حتى يشغّلها المالك.', 503, { feature: 'AGENT_REWARDS_ENABLED' });
    }
    const targetUid = String(uid || '').trim();
    const normalized = normalizeAgentPayoutMethod(method);
    if (!normalized) {
      throw new CallEngineError('INVALID_PAYOUT_METHOD', 'طريقة السحب غير معروفة', 400, { allowed: AGENT_PAYOUT_METHODS });
    }
    const why = String(reason || '').trim();
    if (!why) {
      throw new CallEngineError('PAYOUT_METHOD_REASON_REQUIRED', 'سبب تحديد طريقة السحب مطلوب', 400);
    }
    const trimmedLabel = String(label || '').trim().slice(0, 120);
    const trimmedNote = normalizeRewardNote(note);
    return this._withTx(async (c) => {
      const target = await c.query(`SELECT uid, is_agent, deleted_at FROM users WHERE uid = $1`, [targetUid]);
      if (target.rowCount === 0 || target.rows[0].deleted_at) {
        throw new CallEngineError('USER_NOT_FOUND', 'لا يوجد حساب بهذا المعرّف.', 404);
      }
      if (target.rows[0].is_agent !== true) {
        throw new CallEngineError('PAYOUT_METHOD_TARGET_NOT_AGENT', 'طريقة السحب تُسجّل لحساب وكيل فقط', 409);
      }
      const res = await c.query(
        `INSERT INTO agent_payout_methods (uid, method, label, note, set_by, set_at)
         VALUES ($1,$2,$3,$4,$5,NOW())
         ON CONFLICT (uid) DO UPDATE
           SET method = EXCLUDED.method, label = EXCLUDED.label, note = EXCLUDED.note,
               set_by = EXCLUDED.set_by, set_at = NOW()
         RETURNING *`,
        [targetUid, normalized, trimmedLabel, trimmedNote, String(actorUid || '')]
      );
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'AGENT_PAYOUT_METHOD_SET',$2,$3)`,
        [String(actorUid || ''), targetUid, JSON.stringify({ method: normalized, hasLabel: trimmedLabel !== '', reason: why })]
      );
      const row = res.rows[0];
      return {
        uid: row.uid,
        method: row.method,
        label: row.label || '',
        note: row.note || '',
        setBy: row.set_by || '',
        setAtMs: row.set_at ? new Date(row.set_at).getTime() : null
      };
    });
  }

  /** The program's view of one wallet, against Postgres. Null while the flag is off. */
  async _agentRewardsViewTx(c, uid, user) {
    if (!this._agentRewardsEnabledSync()) return null;
    const held = await c.query(
      `SELECT * FROM agent_gift_grants WHERE agent_uid = $1 AND status = 'HELD' ORDER BY created_at DESC LIMIT 20`,
      [uid]
    );
    const heldCount = await c.query(
      `SELECT COUNT(*)::int AS n FROM agent_gift_grants WHERE agent_uid = $1 AND status = 'HELD'`,
      [uid]
    );
    const received = await c.query(
      `SELECT * FROM agent_gift_grants WHERE transferred_to_uid = $1 AND status = 'TRANSFERRED' ORDER BY transferred_at DESC LIMIT 20`,
      [uid]
    );
    const receivedCount = await c.query(
      `SELECT COUNT(*)::int AS n FROM agent_gift_grants WHERE transferred_to_uid = $1 AND status = 'TRANSFERRED'`,
      [uid]
    );
    return {
      canTransfer: user.isAgent === true,
      heldGiftCount: Number(heldCount.rows[0]?.n || 0),
      heldGifts: held.rows.map((r) => publicGiftGrant(this._mapGiftGrant(r))),
      receivedGiftCount: Number(receivedCount.rows[0]?.n || 0),
      receivedGifts: received.rows.map((r) => publicGiftGrant(this._mapGiftGrant(r)))
    };
  }

  async getWalletSummary(uid, limit = 50) {
    return this._withTx(async (c) => {
      const { user, wallet } = await this._ensureUserTx(c, { uid });
      const txRes = await c.query(
        `SELECT * FROM ledger_entries WHERE uid = $1 ORDER BY created_at DESC LIMIT $2`,
        [uid, Math.max(1, Math.min(200, Number(limit) || 50))]
      );
      const availability = await this._earningsAvailabilityTx(c, uid, wallet);
      const config = await this._getEconomyConfigTx(c);
      const rate = Number(config.coinTransferCoinsPerUsd);
      const badge = resolveAccountBadge(user, { enabled: this._agentRewardsEnabledSync() });
      const agentRewards = await this._agentRewardsViewTx(c, uid, user);
      return {
        user,
        wallet,
        ...(badge ? { badge } : {}),
        // Absent while the program is off, so an old client sees exactly today's payload.
        ...(agentRewards ? { agentRewards } : {}),
        // Absent, not false: an account without the switch gets no key at all.
        ...(user.coinTransferEnabled === true
          ? {
              coinTransfer: {
                rateCoinsPerUsd: Number.isFinite(rate) && rate > 0 ? rate : null,
                availableCoins: availability.availableEarningsCoins,
                unsettledCoins: availability.unsettledCoins,
                settlementHoldHours: availability.settlementHoldHours
              }
            }
          : {}),
        // The number createPayoutRequest checks: earnings out of the settlement hold.
        earningsAvailability: availability,
        subscription: await this._subscriptionViewTx(c, uid),
        transactions: txRes.rows.map((e) => ({
          id: Number(e.id),
          entryUuid: e.entry_uuid,
          uid: e.uid,
          type: e.entry_type,
          entryType: e.entry_type,
          bucket: e.bucket,
          amount: Number(e.delta),
          delta: Number(e.delta),
          balanceAfter: Number(e.balance_after),
          idempotencyKey: e.idempotency_key,
          referenceId: e.reference_id || null,
          description: e.description,
          metadata: typeof e.metadata === 'string' ? JSON.parse(e.metadata) : (e.metadata || {}),
          timestamp: e.created_at ? new Date(e.created_at).getTime() : this.now(),
          createdAtMs: e.created_at ? new Date(e.created_at).getTime() : this.now()
        }))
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
    return this._withTx(async (c) => {
      const coins = Number(coinsCredited);
      if (!purchaseToken || !Number.isInteger(coins) || coins <= 0) {
        throw new CallEngineError('INVALID_IAP_PAYLOAD', 'بيانات شراء Google Play غير صالحة', 400);
      }
      const { user, wallet } = await this._ensureUserTx(c, { uid, displayName, email });
      assertAccountActive(user);

      const charge = resolveIapAmount({ priceUsd, amountMicros, currencyCode });
      const insTx = await c.query(
        `INSERT INTO iap_transactions
          (purchase_token, order_id, uid, package_id, product_id, coins_credited, amount_micros, currency_code, amount_source, purchase_state, acknowledged, obfuscated_external_account_id, verification_source)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (purchase_token) DO NOTHING
         RETURNING *`,
        [purchaseToken, orderId, uid, packageId, productId, coins, charge.amountMicros, charge.currencyCode, charge.amountSource, purchaseState, acknowledged, obfuscatedExternalAccountId, verificationSource]
      );
      if (insTx.rowCount === 0) {
        const existing = await c.query(`SELECT * FROM iap_transactions WHERE purchase_token = $1`, [purchaseToken]);
        const exRow = existing.rows[0];
        if (exRow && exRow.uid === uid) {
          return { wallet, creditedCoins: Number(exRow.coins_credited), duplicate: true, alreadyCredited: true };
        }
        throw new CallEngineError('DUPLICATE_PURCHASE_TOKEN_OTHER_USER', 'رمز الشراء مسجل لحساب مستخدم آخر', 409);
      }

      const currentDebt = wallet.debtCoins || 0;
      const debtSettled = Math.min(currentDebt, coins);
      const coinsToCredit = coins - debtSettled;

      // The row for this token is already inserted above, so "first" means no other row.
      // With the bonus switched off there is no query at all, so nothing else has to know.
      let firstPurchaseBonusCoins = 0;
      if (this.firstPurchaseBonusPercent > 0) {
        const prior = await c.query(
          `SELECT 1 FROM iap_transactions WHERE uid = $1 AND purchase_token <> $2 LIMIT 1`,
          [uid, purchaseToken]
        );
        if (prior.rowCount === 0) {
          firstPurchaseBonusCoins = Math.min(
            FIRST_PURCHASE_BONUS_MAX_COINS,
            Math.floor((coins * this.firstPurchaseBonusPercent) / 100)
          );
        }
      }

      const upd = await c.query(
        `UPDATE wallet_accounts
         SET points_balance = points_balance + $1,
             debt_coins = debt_coins - $2,
             total_accumulated_points = total_accumulated_points + $3,
             updated_at = NOW()
         WHERE uid = $4
         RETURNING *`,
        [coinsToCredit, debtSettled, coins, uid]
      );
      let updatedWallet = this._mapWallet(upd.rows[0]);

      if (debtSettled > 0) {
        await c.query(
          `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
           VALUES ($1,$2,'PURCHASE_DEBT_SETTLEMENT','DEBT',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
          [crypto.randomUUID(), uid, -debtSettled, updatedWallet.debtCoins, `debt_settle_${purchaseToken}`, orderId || purchaseToken, `سداد مديونية سابقة من شحن Google Play (-${debtSettled} نقطة دين)`, JSON.stringify({ purchaseToken, debtSettled }),
            this.now()
          ]
        );
      }

      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'PURCHASE','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
        [crypto.randomUUID(), uid, coinsToCredit, updatedWallet.pointsBalance, `iap_${purchaseToken}`, orderId || purchaseToken, debtSettled > 0 ? `شحن Google Play (+${coins} نقطة، سدد منها ${debtSettled} دين، والمضاف ${coinsToCredit})` : `شحن Google Play (+${coins} نقطة)`, JSON.stringify({ packageId, productId, verificationSource, debtSettled, paidCoins: coinsToCredit }),
          this.now()
        ]
      );

      if (firstPurchaseBonusCoins > 0) {
        const bonusUpd = await c.query(
          `UPDATE wallet_accounts
           SET points_balance = points_balance + $1,
               free_coins_remaining = free_coins_remaining + $1,
               total_accumulated_points = total_accumulated_points + $1,
               updated_at = NOW()
           WHERE uid = $2
           RETURNING *`,
          [firstPurchaseBonusCoins, uid]
        );
        updatedWallet = this._mapWallet(bonusUpd.rows[0]);
        await c.query(
          `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
           VALUES ($1,$2,'FIRST_PURCHASE_BONUS','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
          [
            crypto.randomUUID(),
            uid,
            firstPurchaseBonusCoins,
            updatedWallet.pointsBalance,
            `iap_bonus_${purchaseToken}`,
            orderId || purchaseToken,
            `مكافأة أول شحنة (+${firstPurchaseBonusCoins} نقطة، ${this.firstPurchaseBonusPercent}%)`,
            JSON.stringify({ purchaseToken, packageId, percent: this.firstPurchaseBonusPercent, freeCoins: firstPurchaseBonusCoins }),
            this.now()
          ]
        );
      }

      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details)
         VALUES ($1, 'IAP_PURCHASE_CREDITED', $2, $3)`,
        [uid, packageId, JSON.stringify({ coinsCredited: coins, debtSettled, orderId, firstPurchaseBonusCoins })]
      );

      return { wallet: updatedWallet, creditedCoins: coins, debtSettled, firstPurchaseBonusCoins, duplicate: false, alreadyCredited: false };
    });
  }

  async holdCoins({ uid, amount, purpose = 'MATCH_HOLD', referenceId = null, idempotencyKey }) {
    return this._withTx(async (c) => {
      const holdAmount = Number(amount);
      if (!Number.isInteger(holdAmount) || holdAmount <= 0) {
        throw new CallEngineError('INVALID_AMOUNT', 'قيمة الحجز يجب أن تكون عدداً صحيحاً موجباً', 400);
      }
      const key = String(idempotencyKey || `hold_${uid}_${crypto.randomUUID()}`);
      await this._lockIdempotencyKeyTx(c, key);
      const existingHold = await c.query(`SELECT * FROM ledger_holds WHERE idempotency_key = $1`, [key]);
      if (existingHold.rowCount > 0) {
        const h = this._mapHold(existingHold.rows[0]);
        const { wallet } = await this._ensureUserTx(c, { uid: h.uid });
        return { hold: h, wallet, duplicate: true };
      }

      const { user, wallet } = await this._ensureUserTx(c, { uid });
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

      // Free coins are spent first, and the hold records how much of it was free so a release can
      // put it back on that side even if a purchase lands while it is held.
      const freeHeld = Math.min(wallet.freeCoinsRemaining || 0, holdAmount);
      const upd = await c.query(
        `UPDATE wallet_accounts
         SET points_balance = points_balance - $1,
             free_coins_remaining = free_coins_remaining - $3,
             held_coins = held_coins + $1,
             updated_at = NOW()
         WHERE uid = $2 AND points_balance >= $1 AND free_coins_remaining >= $3
         RETURNING *`,
        [holdAmount, uid, freeHeld]
      );
      if (upd.rowCount === 0) {
        throw new CallEngineError('INSUFFICIENT_COINS', 'رصيد النقاط غير كافٍ', 402);
      }
      const updatedWallet = this._mapWallet(upd.rows[0]);
      const holdId = `hold_${crypto.randomUUID()}`;
      const ins = await c.query(
        `INSERT INTO ledger_holds (hold_id, uid, purpose, reference_id, amount_coins, idempotency_key, free_coins_held)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [holdId, uid, String(purpose || 'MATCH_HOLD'), referenceId, holdAmount, key, freeHeld]
      );

      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'HOLD_RESERVE','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
        [crypto.randomUUID(), uid, -holdAmount, updatedWallet.pointsBalance, `hold_res_${key}`, holdId, `حجز مؤقت (${purpose}) (-${holdAmount} نقطة)`, JSON.stringify({ holdId, purpose, referenceId, freeCoins: freeHeld }),
          this.now()
        ]
      );

      return { hold: this._mapHold(ins.rows[0]), wallet: updatedWallet, duplicate: false };
    });
  }

  async captureHold(args) {
    return this._withTx((c) => this._captureHoldTx(c, args));
  }

  async _captureHoldTx(c, {
    holdId,
    captureAmount = null,
    entryType = 'MATCH_SPEND',
    description = null,
    creditPlatformRevenue = true,
    idempotencyKey = null
  }) {
    const hRes = await c.query(`SELECT * FROM ledger_holds WHERE hold_id = $1 FOR UPDATE`, [holdId]);
    if (hRes.rowCount === 0) throw new CallEngineError('HOLD_NOT_FOUND', 'سجل الحجز غير موجود', 404);
    const hold = this._mapHold(hRes.rows[0]);
    const capKey = String(idempotencyKey || `capture_${holdId}`);

    if (hold.status !== 'ACTIVE') {
      const existingCap = await c.query(`SELECT 1 FROM ledger_entries WHERE idempotency_key IN ($1, $2)`, [`${capKey}_cap`, `${capKey}_rel`]);
      if (hold.status === 'CAPTURED' && existingCap.rowCount > 0) {
        const { wallet } = await this._ensureUserTx(c, { uid: hold.uid });
        return { hold, wallet, duplicate: true };
      }
      throw new CallEngineError('HOLD_ALREADY_SETTLED', 'تمت تسوية هذا الحجز مسبقاً', 409);
    }

    const remaining = hold.amountCoins - hold.capturedCoins - hold.releasedCoins;
    const toCapture = captureAmount === null || captureAmount === undefined ? remaining : Number(captureAmount);
    if (!Number.isInteger(toCapture) || toCapture < 0 || toCapture > remaining) {
      throw new CallEngineError('INVALID_CAPTURE_AMOUNT', 'مبلغ الالتقاط يتجاوز الرصيد المحجوز', 400);
    }
    const toRelease = remaining - toCapture;

    await this._ensureUserTx(c, { uid: hold.uid });
    // The captured coins are spent, so their free part leaves the hold without coming back; the
    // released part returns to the wallet on the side it was taken from.
    const freeOfCaptured = Math.min(hold.freeCoinsHeld || 0, toCapture);
    const freeOfReleased = Math.min((hold.freeCoinsHeld || 0) - freeOfCaptured, toRelease);
    const upd = await c.query(
      `UPDATE wallet_accounts
       SET held_coins = held_coins - $1,
           points_balance = points_balance + $2,
           total_points_spent = total_points_spent + $3,
           free_coins_remaining = free_coins_remaining + $5,
           updated_at = NOW()
       WHERE uid = $4 AND held_coins >= $1
       RETURNING *`,
      [remaining, toRelease, toCapture, hold.uid, freeOfReleased]
    );
    if (upd.rowCount === 0) throw new CallEngineError('HELD_BALANCE_CORRUPT', 'رصيد الحجز غير متطابق', 409);
    const updatedWallet = this._mapWallet(upd.rows[0]);

    const hUpd = await c.query(
      `UPDATE ledger_holds
       SET captured_coins = captured_coins + $1,
           released_coins = released_coins + $2,
           free_coins_held = GREATEST(0, free_coins_held - $4),
           status = 'CAPTURED',
           settled_at = NOW()
       WHERE hold_id = $3 RETURNING *`,
      [toCapture, toRelease, holdId, freeOfCaptured + freeOfReleased]
    );

    if (toRelease > 0) {
      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'HOLD_RELEASE','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
        [crypto.randomUUID(), hold.uid, toRelease, updatedWallet.pointsBalance, `${capKey}_rel`, holdId, `فك جزء غير مستخدم من الحجز (+${toRelease} نقطة)`, JSON.stringify({ holdId, freeCoins: freeOfReleased }),
          this.now()
        ]
      );
    }
    if (toCapture > 0) {
      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,$3,'HELD_POINTS',$4,$5,$6,$7,$8,$9, to_timestamp($10::double precision/1000))`,
        [crypto.randomUUID(), hold.uid, entryType, -toCapture, updatedWallet.heldCoins, `${capKey}_cap`, hold.referenceId || holdId, description || `تأكيد خصم محجوز (${toCapture} نقطة)`, JSON.stringify({ holdId, purpose: hold.purpose, freeCoins: freeOfCaptured }),
          this.now()
        ]
      );
      if (creditPlatformRevenue) {
        await this._creditPlatformRevenueTx(c, {
          amount: toCapture,
          idempotencyKey: `${capKey}_plat`,
          referenceId: hold.referenceId || holdId,
          description: `إيراد منصة من التزام محجوز (${entryType}) (+${toCapture} نقطة)`,
          metadata: { uid: hold.uid, holdId, entryType }
        });
      }
    }

    return { hold: this._mapHold(hUpd.rows[0]), wallet: updatedWallet, duplicate: false };
  }

  /**
   * Give back coins that were already captured for a match that never started.
   * Used when the second capture of a pair fails after the first one took money.
   */
  async refundMatchCapture(args) {
    return this._withTx((c) => this._refundMatchCaptureTx(c, args));
  }

  async _refundMatchCaptureTx(c, { uid, amount, matchId, reason = 'MATCH_FAILED', description = null }) {
    const safeAmount = Number(amount);
    if (!Number.isInteger(safeAmount) || safeAmount <= 0) {
      throw new CallEngineError('INVALID_REFUND_AMOUNT', 'مبلغ الاسترداد غير صالح', 400);
    }
    const key = `match_refund_${matchId}_${uid}`;
    await this._lockIdempotencyKeyTx(c, key);
    const dupRes = await c.query(`SELECT * FROM ledger_entries WHERE idempotency_key = $1`, [key]);
    if (dupRes.rowCount > 0) {
      const { wallet } = await this._ensureUserTx(c, { uid });
      return { wallet, duplicate: true };
    }
    const upd = await c.query(
      `UPDATE wallet_accounts SET points_balance = points_balance + $1, free_coins_remaining = free_coins_remaining + $1, total_points_spent = GREATEST(0, total_points_spent - $1), updated_at = NOW() WHERE uid = $2 RETURNING *`,
      [safeAmount, uid]
    );
    await c.query(
      `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
       VALUES ($1,$2,'MATCH_REFUND','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
      [
        crypto.randomUUID(),
        uid,
        safeAmount,
        Number(upd.rows[0].points_balance),
        key,
        matchId,
        description || `استرداد نقاط مطابقة لم تبدأ (+${safeAmount} نقطة)`,
        JSON.stringify({ matchId, reason, freeCoins: safeAmount }),
        this.now()
      ]
    );
    // Clamp the reversal to what the treasury actually holds; wallet_accounts.platform_revenue_coins
    // has CHECK (platform_revenue_coins >= 0), so reversing more than that used to violate the
    // CHECK, roll the whole transaction back and leave the user charged for a match that never
    // started. The uncovered part is minted as PLATFORM_ABSORBED_REFUND, which reconcileLedger
    // already counts as a mint, so conservation stays exact.
    await this._ensureUserTx(c, { uid: PLATFORM_TREASURY_UID });
    const treRes = await c.query(
      `SELECT platform_revenue_coins FROM wallet_accounts WHERE uid = $1 FOR UPDATE`,
      [PLATFORM_TREASURY_UID]
    );
    const reversable = Math.min(safeAmount, Math.max(0, Number(treRes.rows[0]?.platform_revenue_coins || 0)));
    const absorbed = safeAmount - reversable;
    if (reversable > 0) {
      await this._creditPlatformRevenueTx(c, {
        amount: -reversable,
        idempotencyKey: `${key}_plat`,
        referenceId: matchId,
        description: `تسوية إيراد منصة بعد استرداد مطابقة (-${reversable} نقطة)`,
        metadata: { uid, matchId, reason, absorbedByPlatform: absorbed },
        allowNegative: true
      });
    }
    if (absorbed > 0) {
      const tot = await c.query(
        `SELECT COALESCE(SUM(delta), 0) AS total FROM ledger_entries WHERE uid = $1 AND bucket = 'PLATFORM_ABSORBED_REFUNDS'`,
        [PLATFORM_TREASURY_UID]
      );
      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'PLATFORM_ABSORBED_REFUND','PLATFORM_ABSORBED_REFUNDS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
        [crypto.randomUUID(), PLATFORM_TREASURY_UID, absorbed, Number(tot.rows[0].total) + absorbed, `${key}_absorbed`, matchId,
          `المنصة تحملت فرق استرداد مطابقة (${absorbed} نقطة)`, JSON.stringify({ uid, matchId, reason, absorbedByPlatform: absorbed }),
          this.now()
          ]
      );
    }
    return { wallet: this._mapWallet(upd.rows[0]), duplicate: false, absorbedByPlatform: absorbed };
  }

  async settleMatchHolds({ captures, refunds }) {
    return this._withTx(async (c) => {
      let callerCapture;
      for (const capture of captures) callerCapture = await this._captureHoldTx(c, capture);
      const filterRefunds = [];
      for (const refund of refunds) filterRefunds.push(await this._refundMatchCaptureTx(c, refund));
      return { callerCapture, filterRefunds };
    });
  }

  async releaseHold({ holdId, reason = 'HOLD_RELEASED', idempotencyKey = null }) {
    return this._withTx(async (c) => {
      const hRes = await c.query(`SELECT * FROM ledger_holds WHERE hold_id = $1 FOR UPDATE`, [holdId]);
      if (hRes.rowCount === 0) throw new CallEngineError('HOLD_NOT_FOUND', 'سجل الحجز غير موجود', 404);
      const hold = this._mapHold(hRes.rows[0]);
      if (hold.status === 'RELEASED') {
        const { wallet } = await this._ensureUserTx(c, { uid: hold.uid });
        return { hold, wallet, duplicate: true };
      }
      if (hold.status !== 'ACTIVE') {
        throw new CallEngineError('HOLD_ALREADY_SETTLED', 'لا يمكن فك حجز تم التقاطه مسبقاً', 409);
      }

      const remaining = hold.amountCoins - hold.capturedCoins - hold.releasedCoins;
      // Computed before the row goes in so the row can record which side comes back.
      const freeRestored = Math.min(hold.freeCoinsHeld || 0, remaining);
      const { wallet: preWallet } = await this._ensureUserTx(c, { uid: hold.uid });
      const relKey = String(idempotencyKey || `rel_${holdId}`);

      // The ledger row goes in before the wallet moves. The ledger is append-only, so a release that
      // credited the wallet with no row behind it could never be repaired, and ON CONFLICT DO
      // NOTHING let exactly that happen on a key collision. A collision now leaves the wallet
      // untouched and reports the duplicate; a hold short of its own release throws, as captureHold
      // does for the same corruption, instead of clamping to zero.
      const ins = await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'HOLD_RELEASE','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING entry_uuid`,
        [crypto.randomUUID(), hold.uid, remaining, preWallet.pointsBalance + remaining, relKey, holdId, `استرجاع حجز غير مستخدم (${reason}) (+${remaining} نقطة)`, JSON.stringify({ holdId, reason, freeCoins: freeRestored }),
          this.now()
        ]
      );
      if (ins.rowCount === 0) {
        const { wallet } = await this._ensureUserTx(c, { uid: hold.uid });
        return { hold, wallet, duplicate: true };
      }

      const upd = await c.query(
        `UPDATE wallet_accounts
         SET held_coins = held_coins - $1,
             points_balance = points_balance + $1,
             free_coins_remaining = free_coins_remaining + $3,
             updated_at = NOW()
         WHERE uid = $2 AND held_coins >= $1 RETURNING *`,
        [remaining, hold.uid, freeRestored]
      );
      if (upd.rowCount === 0) throw new CallEngineError('HELD_BALANCE_CORRUPT', 'رصيد الحجز غير متطابق', 409);
      const updatedWallet = this._mapWallet(upd.rows[0]);
      const hUpd = await c.query(
        `UPDATE ledger_holds SET released_coins = released_coins + $1, free_coins_held = GREATEST(0, free_coins_held - $3), status = 'RELEASED', settled_at = NOW() WHERE hold_id = $2 RETURNING *`,
        [remaining, holdId, freeRestored]
      );

      return { hold: this._mapHold(hUpd.rows[0]), wallet: updatedWallet, duplicate: false };
    });
  }

  async spendCoins({ uid, amount, entryType = 'MATCH_SPEND', description, idempotencyKey, referenceId = null, metadata = {}, fromClient = true }) {
    return this._withTx(async (c) => {
      const entryTypeAllowed = fromClient
        ? ALLOWED_CLIENT_SPEND_ENTRY_TYPES.has(entryType)
        : (ALLOWED_CLIENT_SPEND_ENTRY_TYPES.has(entryType) || SERVER_ONLY_SPEND_ENTRY_TYPES.has(entryType));
      if (!entryTypeAllowed) {
        throw new CallEngineError('INVALID_ENTRY_TYPE', 'نوع عملية الخصم غير مسموح به', 400, { entryType });
      }
      const spendAmount = Number(amount);
      if (!Number.isInteger(spendAmount) || spendAmount <= 0) {
        throw new CallEngineError('INVALID_AMOUNT', 'قيمة الخصم غير صالحة', 400);
      }
      const key = String(idempotencyKey || `spend_${uid}_${crypto.randomUUID()}`);
      await this._lockIdempotencyKeyTx(c, key);
      const existing = await c.query(`SELECT * FROM ledger_entries WHERE idempotency_key = $1`, [key]);
      if (existing.rowCount > 0) {
        const { wallet } = await this._ensureUserTx(c, { uid });
        return { wallet, duplicate: true };
      }

      const { user, wallet } = await this._ensureUserTx(c, { uid });
      assertAdultVerified(user);
      if ((wallet.debtCoins || 0) > 0) {
        throw new CallEngineError('ACCOUNT_HAS_DEBT', 'لا يمكن استخدام النقاط لوجود مديونية مستردات على الحساب. يرجى سداد المديونية أولاً.', 403, {
          debtCoins: wallet.debtCoins
        });
      }
      if (wallet.pointsBalance < spendAmount) {
        throw new CallEngineError('INSUFFICIENT_COINS', 'رصيد النقاط غير كافٍ لإتمام العملية', 402);
      }

      const freeSpent = Math.min(wallet.freeCoinsRemaining || 0, spendAmount);
      const upd = await c.query(
        `UPDATE wallet_accounts
         SET points_balance = points_balance - $1,
             free_coins_remaining = free_coins_remaining - $3,
             total_points_spent = total_points_spent + $1,
             updated_at = NOW()
         WHERE uid = $2 AND points_balance >= $1 AND free_coins_remaining >= $3
         RETURNING *`,
        [spendAmount, uid, freeSpent]
      );
      const updatedWallet = this._mapWallet(upd.rows[0]);
      const safeDescription = sanitizeSpendDescription(entryType, description);
      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,$3,'POINTS',$4,$5,$6,$7,$8,$9, to_timestamp($10::double precision/1000))`,
        [crypto.randomUUID(), uid, entryType, -spendAmount, updatedWallet.pointsBalance, key, referenceId, safeDescription, JSON.stringify({ ...metadata, freeCoins: freeSpent, paidCoins: spendAmount - freeSpent }),
          this.now()
        ]
      );

      await this._creditPlatformRevenueTx(c, {
        amount: spendAmount,
        idempotencyKey: `${key}_plat`,
        referenceId,
        description: `إيراد منصة (${entryType}) (+${spendAmount} نقطة)`,
        metadata: { uid, entryType }
      });

      return { wallet: updatedWallet, duplicate: false };
    });
  }

  async claimDailyBonus({ uid, deviceId = null }) {
    return this._withTx(async (c) => {
      const { user, wallet } = await this._ensureUserTx(c, { uid });
      assertAccountActive(user);
      const nowMs = this.now();
      if (wallet.lastDailyClaimMs > 0 && nowMs - wallet.lastDailyClaimMs < DAILY_CLAIM_COOLDOWN_MS) {
        throw new CallEngineError('DAILY_BONUS_COOLDOWN', 'تم استلام المكافأة اليومية بالفعل. حاول بعد 24 ساعة.', 429);
      }

      const config = await this._getEconomyConfigTx(c);
      const dayKey = new Date(nowMs).toISOString().slice(0, 10);
      const deviceHash = requireDeviceHash(deviceId);

      if (deviceHash) {
        const dRes = await c.query(
          `SELECT * FROM daily_device_claims WHERE device_hash = $1 AND day_key = $2 FOR UPDATE`,
          [deviceHash, dayKey]
        );
        const dRow = dRes.rows[0];
        if (dRow) {
          const lastDevMs = Number(dRow.last_daily_claim_ms || 0);
          if (lastDevMs > 0 && nowMs - lastDevMs < DAILY_CLAIM_COOLDOWN_MS) {
            throw new CallEngineError('DAILY_BONUS_DEVICE_COOLDOWN', 'تم استلام المكافأة اليومية على هذا الجهاز بالفعل اليوم.', 429);
          }
          if (Number(dRow.free_coins_claimed || 0) + DAILY_BONUS_COINS > config.dailyFreeRewardCapCoins) {
            throw new CallEngineError('DAILY_REWARD_CAP_REACHED', 'تم بلوغ الحد الأقصى اليومي للنقاط المجانية على هذا الجهاز.', 429);
          }
        }
      }

      const freeRes = await c.query(
        `SELECT COALESCE(SUM(delta), 0)::bigint AS total_free
         FROM ledger_entries
         WHERE uid = $1 AND entry_type IN ('DAILY_FREE', 'MISSION_REWARD')
           AND (
             metadata->>'dayKey' = $2
             OR (metadata->>'dayKey' IS NULL AND created_at >= ($2 || 'T00:00:00Z')::timestamptz AND created_at < (($2::date + INTERVAL '1 day')::timestamptz))
           )`,
        [uid, dayKey]
      );
      const userFreeToday = Number(freeRes.rows[0]?.total_free || 0);
      if (userFreeToday + DAILY_BONUS_COINS > config.dailyFreeRewardCapCoins) {
        throw new CallEngineError('DAILY_REWARD_CAP_REACHED', 'تم بلوغ الحد الأقصى اليومي للنقاط المجانية لهذا الحساب.', 429);
      }

      const upd = await c.query(
        `UPDATE wallet_accounts
         SET points_balance = points_balance + $1,
             free_coins_remaining = free_coins_remaining + $1,
             total_accumulated_points = total_accumulated_points + $1,
             last_daily_claim_ms = $2,
             updated_at = NOW()
         WHERE uid = $3 RETURNING *`,
        [DAILY_BONUS_COINS, nowMs, uid]
      );
      const updatedWallet = this._mapWallet(upd.rows[0]);

      if (deviceHash) {
        await c.query(
          `INSERT INTO daily_device_claims (device_hash, day_key, last_daily_claim_ms, free_coins_claimed)
           VALUES ($1,$2,$3,$4)
           ON CONFLICT (device_hash, day_key) DO UPDATE SET
             last_daily_claim_ms = EXCLUDED.last_daily_claim_ms,
             free_coins_claimed = daily_device_claims.free_coins_claimed + $4,
             updated_at = NOW()`,
          [deviceHash, dayKey, nowMs, DAILY_BONUS_COINS]
        );
      }

      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, description, metadata, created_at)
         VALUES ($1,$2,'DAILY_FREE','POINTS',$3,$4,$5,$6,$7, to_timestamp($8::double precision/1000))`,
        [crypto.randomUUID(), uid, DAILY_BONUS_COINS, updatedWallet.pointsBalance, `daily_${uid}_${dayKey}_${nowMs}`, `مكافأة الدخول اليومي (+${DAILY_BONUS_COINS} نقطة)`, JSON.stringify({ dayKey, freeCoins: DAILY_BONUS_COINS }),
          this.now()
        ]
      );
      return { wallet: updatedWallet, creditedCoins: DAILY_BONUS_COINS };
    });
  }

  async claimMissionReward({ uid, missionId, deviceId = null }) {
    return this._withTx(async (c) => {
      const cleanId = String(missionId || '').trim();
      const mission = SERVER_MISSION_CATALOG[cleanId];
      if (!mission) {
        throw new CallEngineError('INVALID_MISSION', 'معرف المهمة غير صالح أو غير موثق من الخادم', 400);
      }
      const { user } = await this._ensureUserTx(c, { uid });
      assertAccountActive(user);

      const nowMs = this.now();
      const dayKey = new Date(nowMs).toISOString().slice(0, 10);
      const idempotencyKey = `mission_${uid}_${dayKey}_${cleanId}`;
      await this._lockIdempotencyKeyTx(c, idempotencyKey);
      const existing = await c.query(`SELECT * FROM ledger_entries WHERE idempotency_key = $1`, [idempotencyKey]);
      if (existing.rowCount > 0) {
        throw new CallEngineError('MISSION_ALREADY_CLAIMED', 'تم استلام مكافأة هذه المهمة اليوم بالفعل.', 409);
      }

      const actRes = await c.query(
        `SELECT activity_count FROM daily_activity_counters WHERE uid = $1 AND day_key = $2 AND activity_type = $3`,
        [uid, dayKey, mission.requiredActivity]
      );
      const activityCount = Number(actRes.rows[0]?.activity_count || 0);
      if (activityCount < mission.minCount) {
        throw new CallEngineError(
          'MISSION_NOT_VERIFIED',
          `لم يتم تسجيل نشاط فعلي كافٍ على الخادم لإكمال مهمة (${mission.description}).`,
          403
        );
      }

      const config = await this._getEconomyConfigTx(c);
      const rewardCoins = mission.rewardCoins;
      const freeRes = await c.query(
        `SELECT COALESCE(SUM(delta), 0)::bigint AS total_free
         FROM ledger_entries
         WHERE uid = $1 AND entry_type IN ('DAILY_FREE', 'MISSION_REWARD')
           AND (
             metadata->>'dayKey' = $2
             OR (metadata->>'dayKey' IS NULL AND created_at >= ($2 || 'T00:00:00Z')::timestamptz AND created_at < (($2::date + INTERVAL '1 day')::timestamptz))
           )`,
        [uid, dayKey]
      );
      const userFreeToday = Number(freeRes.rows[0]?.total_free || 0);
      if (userFreeToday + rewardCoins > config.dailyFreeRewardCapCoins) {
        throw new CallEngineError('DAILY_REWARD_CAP_REACHED', 'تم بلوغ الحد الأقصى اليومي للنقاط المجانية لهذا الحساب.', 429);
      }

      const deviceHash = hashDeviceId(deviceId);
      if (deviceHash) {
        const dRes = await c.query(
          `SELECT free_coins_claimed FROM daily_device_claims WHERE device_hash = $1 AND day_key = $2 FOR UPDATE`,
          [deviceHash, dayKey]
        );
        const claimedOnDevice = Number(dRes.rows[0]?.free_coins_claimed || 0);
        if (claimedOnDevice + rewardCoins > config.dailyFreeRewardCapCoins) {
          throw new CallEngineError('DAILY_REWARD_CAP_REACHED', 'تم بلوغ الحد الأقصى اليومي للنقاط المجانية على هذا الجهاز.', 429);
        }
        await c.query(
          `INSERT INTO daily_device_claims (device_hash, day_key, last_daily_claim_ms, free_coins_claimed)
           VALUES ($1,$2,0,$3)
           ON CONFLICT (device_hash, day_key) DO UPDATE SET
             free_coins_claimed = daily_device_claims.free_coins_claimed + $3,
             updated_at = NOW()`,
          [deviceHash, dayKey, rewardCoins]
        );
      }

      const upd = await c.query(
        `UPDATE wallet_accounts
         SET points_balance = points_balance + $1,
             free_coins_remaining = free_coins_remaining + $1,
             total_accumulated_points = total_accumulated_points + $1,
             updated_at = NOW()
         WHERE uid = $2 RETURNING *`,
        [rewardCoins, uid]
      );
      const updatedWallet = this._mapWallet(upd.rows[0]);
      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'MISSION_REWARD','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
        [crypto.randomUUID(), uid, rewardCoins, updatedWallet.pointsBalance, idempotencyKey, cleanId, `مكافأة مهمة يومية موثقة (${cleanId}) (+${rewardCoins} نقطة)`, JSON.stringify({ dayKey, missionId: cleanId, freeCoins: rewardCoins }),
          this.now()
        ]
      );
      return { wallet: updatedWallet, creditedCoins: rewardCoins };
    });
  }

  /** The rate an agent will actually be paid: its primary's live rate, or its own when it has none. */
  async _liveAgentRateTx(c, agentUid) {
    const mem = await c.query(`SELECT parent_agent_uid FROM agency_memberships WHERE uid = $1`, [agentUid]);
    const parentUid = mem.rows[0]?.parent_agent_uid || null;
    const holderUid = parentUid || agentUid;
    const holder = await c.query(`SELECT agent_commission_percent, deleted_at FROM users WHERE uid = $1`, [holderUid]);
    if (holder.rowCount === 0 || holder.rows[0].deleted_at) {
      const own = await c.query(`SELECT agent_commission_percent FROM users WHERE uid = $1`, [agentUid]);
      const config = await this._getEconomyConfigTx(c);
      return Number(own.rows[0]?.agent_commission_percent ?? config.agentCommissionPercent);
    }
    return Number(holder.rows[0].agent_commission_percent);
  }

  /**
   * Every host rate below an agent, at any depth.
   *
   * The memory store has the same walk as `_attributedHostRatesSync`. A primary's rate applies to the
   * hosts of the agents under it, so the ceiling it must respect is set by the whole subtree; a
   * direct-children scan would read no hosts for a primary that works through secondaries and would
   * let it set any rate it liked. `role` is filtered at the end, not on the way down, because a host
   * can hang below a host and its rate clips a gift to it like any other.
   */
  async _attributedHostRatesTx(client, agentUid) {
    const res = await client.query(
      `WITH RECURSIVE below AS (
         SELECT uid, role FROM agency_memberships WHERE parent_agent_uid = $1
         UNION
         SELECT m.uid, m.role FROM agency_memberships m JOIN below ON m.parent_agent_uid = below.uid
       )
       SELECT u.host_commission_percent FROM below
         JOIN users u ON u.uid = below.uid
        WHERE below.role = 'HOST'`,
      [agentUid]
    );
    return res.rows.map((r) => Number(r.host_commission_percent));
  }

  /**
   * The highest agent rate this primary can offer without the split clipping it.
   *
   * One rule, three callers now: the admin rate change, the invite, and the accept. A second copy of
   * this arithmetic that disagreed by one point would be the defect it exists to prevent.
   */
  async _agentRateCeilingForPrimaryTx(client, primaryUid, config = null) {
    const ceilingConfig = config || await this._getEconomyConfigTx(client);
    const rates = await this._attributedHostRatesTx(client, primaryUid);
    // With no hosts yet the economy default stands in, exactly as the admin path does it: a rate set
    // before attribution cannot be the one that clips later, because attribution checks the pair.
    const maxHostRate = rates.length > 0 ? Math.max(...rates) : ceilingConfig.hostCommissionPercent;
    return { maxHostRate, ceiling: agentRateCeiling(maxHostRate, ceilingConfig.minPlatformPercent) };
  }

  /**
   * Expire one stale offer BEFORE the transaction that is about to refuse it opens.
   *
   * The refusal throws and the transaction rolls back with it, so a state written inside that
   * transaction is rolled back too - which leaves a row reading PENDING for ever while every attempt
   * to use it is refused. The transition is therefore its own autocommitted statement, with its audit
   * row. No lock is held here, so it cannot deadlock against the `FOR UPDATE` the accept takes next.
   */
  async _expireStaleInviteBeforeTx(inviteId) {
    const id = String(inviteId || '');
    if (!id) return;
    const upd = await this.pool.query(
      `UPDATE agency_invites SET state = 'EXPIRED', decided_at = NOW()
        WHERE id = $1 AND state = 'PENDING' AND expires_at <= to_timestamp($2::double precision/1000)
        RETURNING inviter_uid, expires_at`,
      [id, this.now()]
    );
    if (upd.rowCount > 0) {
      await this.pool.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ('system','AGENCY_INVITE_EXPIRED',$1,$2)`,
        [id, JSON.stringify({
          inviterUid: upd.rows[0].inviter_uid,
          expiresAtMs: new Date(upd.rows[0].expires_at).getTime()
        })]
      );
    }
  }

  _mapAgencyInviteRow(row) {
    return {
      id: row.id,
      agencyId: row.agency_id,
      inviterUid: row.inviter_uid,
      inviteePhone: row.invitee_phone || '',
      inviteeEmail: row.invitee_email || '',
      commissionPercent: Number(row.commission_percent),
      state: row.state,
      createdAtMs: new Date(row.created_at).getTime(),
      expiresAtMs: new Date(row.expires_at).getTime(),
      decidedAtMs: row.decided_at ? new Date(row.decided_at).getTime() : null,
      acceptedUid: row.accepted_uid || null
    };
  }

  /**
   * An invite past its expiry is expired, not pending.
   *
   * The transition is written on the read that noticed it, because there is no scheduler: an accept
   * path that only compared timestamps would leave a row reading PENDING for ever while refusing
   * every attempt to use it. `FOR UPDATE` is not needed here - the UPDATE is guarded on the state it
   * read, so a racing accept either wins the row first or is refused by that guard.
   */
  async _expireInviteIfStaleTx(c, invite) {
    if (invite.state !== 'PENDING' || invite.expiresAtMs > this.now()) return invite;
    const upd = await c.query(
      `UPDATE agency_invites SET state = 'EXPIRED', decided_at = NOW()
        WHERE id = $1 AND state = 'PENDING' RETURNING decided_at`,
      [invite.id]
    );
    if (upd.rowCount > 0) {
      invite.state = 'EXPIRED';
      invite.decidedAtMs = new Date(upd.rows[0].decided_at).getTime();
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ('system','AGENCY_INVITE_EXPIRED',$1,$2)`,
        [invite.id, JSON.stringify({ inviterUid: invite.inviterUid, expiresAtMs: invite.expiresAtMs })]
      );
    }
    return invite;
  }

  async assignHostToSubAgent({ actorUid, hostUid, subAgentUid = null, isAdmin = false }) {
    return this._withTx(async (c) => {
      let membership = null;
      if (subAgentUid) {
        const m = await c.query(`SELECT uid, agency_id, parent_agent_uid, role FROM agency_memberships WHERE uid = $1`, [subAgentUid]);
        // A host's attribution row lives in the same table, and re-pricing it is not a sub-agent
      // operation: it would let an agent change what a host's row pays them.
      if (m.rowCount === 0 || ['HOST', 'AGENT'].includes(m.rows[0].role)) throw new CallEngineError('SUB_AGENT_NOT_FOUND', 'الوكيل الفرعي غير موجود', 404);
        membership = m.rows[0];
      }
      const before = await c.query(`SELECT sub_agent_uid FROM users WHERE uid = $1`, [hostUid]);
      if (before.rowCount === 0) throw new CallEngineError('USER_NOT_FOUND', 'المستخدم غير موجود', 404);
      const previous = before.rows[0].sub_agent_uid || null;
      let ownsAgency = Boolean(membership) && membership.parent_agent_uid === actorUid;
      if (!membership && previous) {
        const cur = await c.query(`SELECT parent_agent_uid FROM agency_memberships WHERE uid = $1`, [previous]);
        ownsAgency = cur.rowCount > 0 && cur.rows[0].parent_agent_uid === actorUid;
      }
      if (!isAdmin && !ownsAgency) {
        throw new CallEngineError('NOT_AGENCY_OWNER', 'إسناد المضيف متاح لمالك الوكالة أو الإدارة فقط', 403);
      }
      // Moment three: attribution puts two independently set rates into the same arithmetic, so it is
      // refused here rather than clamped. Same rule and same code as the memory store.
      if (membership && resolveAgenciesEnabled(this.env)) {
        const hostRow = await c.query(`SELECT host_commission_percent FROM users WHERE uid = $1`, [hostUid]);
        const cfg = await this._getEconomyConfigTx(c);
        const hostRate = Number(hostRow.rows[0]?.host_commission_percent ?? cfg.hostCommissionPercent);
        const agentRate = await this._liveAgentRateTx(c, membership.uid);
        const ceiling = agentRateCeiling(hostRate, cfg.minPlatformPercent);
        if (agentRate > ceiling) {
          throw new CallEngineError('ATTRIBUTION_RATES_CLIP',
            `لا يمكن إسناد هذا المضيف: نسبة الوكيل ${agentRate}% مع نسبة المضيف ${hostRate}% تتجاوز الحد ${ceiling}% فتُقتطع عمولته بلا إشعار. عدّل إحدى النسبتين أولاً.`,
            409, { hostUid, agentUid: membership.uid, hostRate, agentRate, ceiling });
        }
      }
      // An agent's own row is not a host row: moving it would re-home the agency itself.
      const hostRowBefore = await c.query(`SELECT role FROM agency_memberships WHERE uid = $1`, [hostUid]);
      if (hostRowBefore.rowCount > 0 && hostRowBefore.rows[0].role === 'AGENT') {
        throw new CallEngineError('NOT_A_HOST', 'هذا الحساب وكيل ولا يمكن إسناده كمضيف', 409);
      }
      const res = await c.query(
        `UPDATE users SET sub_agent_uid = $1, agency_id = COALESCE($2, agency_id), updated_at = NOW()
          WHERE uid = $3 RETURNING *`,
        [subAgentUid || null, membership ? membership.agency_id : null, hostUid]
      );
      // The row follows the profile, because the row is what the split pays on. Only a HOST row is
      // touched: a sub-agent's own row is not this route's to move or delete.
      if (subAgentUid) {
        await c.query(
          `INSERT INTO agency_memberships (uid, agency_id, role, parent_agent_uid, commission_percent)
           SELECT $1, m.agency_id, 'HOST', m.uid, m.commission_percent
             FROM agency_memberships m WHERE m.uid = $2
           ON CONFLICT (uid) DO UPDATE
             SET parent_agent_uid = EXCLUDED.parent_agent_uid,
                 agency_id = EXCLUDED.agency_id
             WHERE agency_memberships.role = 'HOST'`,
          [hostUid, subAgentUid]
        );
      } else {
        await c.query(`DELETE FROM agency_memberships WHERE uid = $1 AND role = 'HOST'`, [hostUid]);
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'HOST_SUB_AGENT_REASSIGNED',$2,$3)`,
        [actorUid, hostUid, JSON.stringify({ from: previous, to: subAgentUid || null })]
      );
      return { user: this._mapUser(res.rows[0]), previousSubAgentUid: previous };
    });
  }

  async applyForHost({ uid, agencyName = '', agentCode = '' }) {
    return this._withTx(async (c) => {
      const { user } = await this._ensureUserTx(c, { uid });
      assertAdultVerified(user);
      const cleanAgency = String(agencyName || '').trim();
      const code = String(agentCode || '').trim();
      // A recruiting code only attributes the host when it belongs to an actual sub-agent, and the
      // agency of that sub-agent is the agency the host joins. An unknown code attributes nobody.
      let attributedSubAgent = null;
      let recruiterAgencyId = null;
      if (code) {
        const r = await c.query(
          `SELECT u.uid, m.agency_id
             FROM users u JOIN agency_memberships m ON m.uid = u.uid
            WHERE u.referral_code = $1 AND u.uid <> $2
            LIMIT 1`,
          [code, uid]
        );
        if (r.rowCount > 0) {
          attributedSubAgent = r.rows[0].uid;
          recruiterAgencyId = r.rows[0].agency_id;
        }
      }
      const res = await c.query(
        `UPDATE users
         SET host_status = CASE WHEN is_host = FALSE AND host_status <> 'APPROVED' THEN 'PENDING' ELSE host_status END,
             agency_name = CASE WHEN $1 <> '' THEN $1 ELSE agency_name END,
             agency_id = COALESCE($3, agency_id),
             sub_agent_uid = COALESCE(sub_agent_uid, $4),
             updated_at = NOW()
         WHERE uid = $2 RETURNING *`,
        [cleanAgency, uid, recruiterAgencyId, attributedSubAgent]
      );
      // The row records the attribution that was KEPT, not the one the code pointed at: when the host
      // already had one, COALESCE kept it and the code changed nothing.
      const keptAttribution = res.rows[0].sub_agent_uid || null;
      if (keptAttribution) {
        // Attribution has to exist as a membership row: that row is what the gift split reads when
        // the host is paid, and what the agency dashboard counts. First binding wins (COALESCE on
        // the existing parent) and an existing row keeps its role and its rate, so a sub-agent who
        // becomes a host is not demoted or re-priced by their own application.
        await c.query(
          `INSERT INTO agency_memberships (uid, agency_id, role, parent_agent_uid, commission_percent)
           SELECT $1, m.agency_id, 'HOST', m.uid, m.commission_percent
             FROM agency_memberships m WHERE m.uid = $2
           ON CONFLICT (uid) DO UPDATE
             SET parent_agent_uid = COALESCE(agency_memberships.parent_agent_uid, EXCLUDED.parent_agent_uid)`,
          [uid, keptAttribution]
        );
      }
      const agentCodeOutcome = !code
        ? 'NO_CODE'
        : attributedSubAgent && keptAttribution === attributedSubAgent ? 'APPLIED'
          : attributedSubAgent ? 'KEPT_EXISTING' : 'UNKNOWN_CODE';
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'HOST_APPLICATION_SUBMITTED',$2,$3)`,
        [uid, uid, JSON.stringify({ agencyName: cleanAgency, subAgentUid: keptAttribution, agentCode: code || null, agentCodeOutcome })]
      );
      return { user: this._mapUser(res.rows[0]), agentCodeOutcome };
    });
  }

  async sendGiftAtomic({ senderUid, recipientUid, giftId, giftName = null, coinsCost = null, idempotencyKey, streamId = null, allowMediaUnlock = false, mediaRecovery = null }) {
    return this._withTx(async (c) => {
      if (!recipientUid || senderUid === recipientUid) {
        throw new CallEngineError('INVALID_RECIPIENT', 'لا يمكن إرسال الهدية لهذا المستلم', 400);
      }

      const sender = await this._ensureUserTx(c, { uid: senderUid });
      assertAdultVerified(sender.user);
      if ((sender.wallet.debtCoins || 0) > 0) {
        throw new CallEngineError('ACCOUNT_HAS_DEBT', 'لا يمكن إرسال الهدايا لوجود مديونية مستردات على الحساب.', 403, {
          debtCoins: sender.wallet.debtCoins
        });
      }

      const catalogGift = await this._resolveGiftForPriceTx(c, { giftId, coinsCost, allowMediaUnlock });
      const listCost = catalogGift.coinsCost;
      // Rank is a real benefit: each tier above the first takes 2% off the list price. A paid
      // image is another user's price, so the platform's discount never applies to it.
      const giftDiscountPercent = allowMediaUnlock ? 0 : await this._giftDiscountPercentTx(c, senderUid);
      // The same function the gift list publishes with: the number shown is the number charged.
      const cost = giftPriceForUser({ listCoinsCost: listCost, discountPercent: giftDiscountPercent });
      const authoritativeGiftName = catalogGift.name;

      const key = String(idempotencyKey || `gift_${senderUid}_${crypto.randomUUID()}`);
      await this._lockIdempotencyKeyTx(c, key);
      const existing = await c.query(`SELECT * FROM ledger_entries WHERE idempotency_key = $1`, [key]);
      if (existing.rowCount > 0) {
        const { wallet } = await this._ensureUserTx(c, { uid: senderUid });
        return { senderWallet: wallet, duplicate: true, coinsCost: cost, listCoinsCost: listCost, giftDiscountPercent };
      }

      // A gift to a uid that does not exist used to create a user row, which parked coins on a
      // ghost account and let a suspended or blocked recipient keep earning. A paid-media unlock is
      // the exception: its recipient is the seller of the media, and a seller who has never been
      // paid has no row yet. A deleted seller is still refused there, before the charge.
      if (allowMediaUnlock) {
        const deletedSeller = await c.query(`SELECT 1 FROM users WHERE uid = $1 AND deleted_at IS NOT NULL`, [recipientUid]);
        if (deletedSeller.rowCount > 0) {
          throw new CallEngineError('SELLER_ACCOUNT_DELETED', 'لا يمكن شراء محتوى من حساب محذوف', 409);
        }
      } else {
        const recipientRow = await c.query(`SELECT 1 FROM users WHERE uid = $1 AND deleted_at IS NULL`, [recipientUid]);
        if (recipientRow.rowCount === 0) {
          throw new CallEngineError('RECIPIENT_NOT_FOUND', 'المستلم غير موجود', 404);
        }
      }
      const recipient = await this._ensureUserTx(c, { uid: recipientUid });
      const blockRes = await c.query(
        `SELECT 1 FROM user_blocks
          WHERE (blocker_uid = $1 AND blocked_uid = $2) OR (blocker_uid = $2 AND blocked_uid = $1)
          LIMIT 1`,
        [recipientUid, senderUid]
      );
      assertGiftRecipientEligible({ recipient: recipient.user, blocked: blockRes.rowCount > 0 });
      if (sender.wallet.pointsBalance < cost) {
        throw new CallEngineError('INSUFFICIENT_COINS', 'رصيد النقاط غير كافٍ لإرسال هذه الهدية', 402);
      }

      const config = await this._getEconomyConfigTx(c);
      const agMemRes = await c.query(`SELECT parent_agent_uid, commission_percent FROM agency_memberships WHERE uid = $1`, [recipientUid]);
      const parentUid = agMemRes.rows[0]?.parent_agent_uid || null;
      // A deleted agent earns nothing: the same rule as the memory store. The membership row stays
      // as the record of the contract; the host's share is untouched because a sale with no agent
      // sends the agent's cut to the platform instead.
      const parentGone = parentUid
        ? (await c.query(`SELECT 1 FROM users WHERE uid = $1 AND deleted_at IS NOT NULL`, [parentUid])).rowCount > 0
        : false;
      const agent = parentUid && !parentGone ? await this._ensureUserTx(c, { uid: parentUid }) : null;

      // The rate that pays is read live from the primary above this host's agent, not from the copy
      // taken at attribution. Same walk as the memory store, one query per hop.
      const agenciesOn = resolveAgenciesEnabled(this.env);
      const agentParentRes = agent && agenciesOn
        ? await c.query(`SELECT parent_agent_uid FROM agency_memberships WHERE uid = $1`, [agent.user.uid])
        : { rows: [] };
      const primaryUid = agentParentRes.rows[0]?.parent_agent_uid || null;
      const primaryGone = primaryUid
        ? (await c.query(`SELECT 1 FROM users WHERE uid = $1 AND deleted_at IS NOT NULL`, [primaryUid])).rowCount > 0
        : false;
      const primary = primaryUid && !primaryGone ? await this._ensureUserTx(c, { uid: primaryUid }) : null;
      // Same rule as the memory store: flag off keeps the frozen rate off the host's membership row.
      const liveAgentRate = agent
        ? (agenciesOn
          ? Number((primary ? primary.user : agent.user).agentCommissionPercent ?? config.agentCommissionPercent)
          : Number(agMemRes.rows[0]?.commission_percent ?? agent.user.agentCommissionPercent
            ?? config.agentCommissionPercent))
        : 0;

      const split = computeRevenueSplit({
        cost,
        hostCommissionPercent: recipient.user.hostCommissionPercent || config.hostCommissionPercent,
        agentCommissionPercent: liveAgentRate,
        hasAgent: Boolean(agent),
        minPlatformPercent: config.minPlatformPercent
      });
      // A paid image is a direct sale between two users, not a stream gift: the seller
      // receives the whole price and the platform takes no cut.
      const hostShare = allowMediaUnlock ? cost : split.hostShare;
      const agentShare = allowMediaUnlock ? 0 : split.agentShare;
      const platformShare = allowMediaUnlock ? 0 : split.platformShare;

      // Free-first, with the withdrawable share proportional to the paid part of the payment and
      // floored on the withdrawable side so the two sides always sum to the share.
      const fundedFreeCoins = Math.min(sender.wallet.freeCoinsRemaining || 0, cost);
      const fundedPaidCoins = cost - fundedFreeCoins;
      const hostWithdrawable = cost > 0 ? Math.floor((hostShare * fundedPaidCoins) / cost) : 0;
      const agentWithdrawable = cost > 0 ? Math.floor((agentShare * fundedPaidCoins) / cost) : 0;

      // Same rule as the memory store: a pair that clips is paid at the ceiling's rate and recorded,
      // never refused and never silent.
      if (split.clipped) {
        await c.query(
          `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'AGENCY_RATE_CLIPPED',$2,$3)`,
          [senderUid, recipientUid, JSON.stringify({
            hostUid: recipientUid,
            agentUid: agent ? agent.user.uid : null,
            primaryUid: primary ? primary.user.uid : null,
            hostRate: Number(recipient.user.hostCommissionPercent || config.hostCommissionPercent),
            agentRateRequested: split.agentRateRequested,
            agentRateApplied: split.agentRateApplied,
            minPlatformPercent: config.minPlatformPercent
          })]
        );
      }
      const sUpd = await c.query(
        `UPDATE wallet_accounts SET points_balance = points_balance - $1, free_coins_remaining = free_coins_remaining - $3, total_points_spent = total_points_spent + $1, updated_at = NOW() WHERE uid = $2 AND points_balance >= $1 AND free_coins_remaining >= $3 RETURNING *`,
        [cost, senderUid, fundedFreeCoins]
      );
      const rUpd = await c.query(
        `UPDATE wallet_accounts SET host_earnings_coins = host_earnings_coins + $1, host_earnings_withdrawable_coins = host_earnings_withdrawable_coins + $3, updated_at = NOW() WHERE uid = $2 RETURNING *`,
        [hostShare, recipientUid, hostWithdrawable]
      );

      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'GIFT_SENT','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
        [crypto.randomUUID(), senderUid, -cost, Number(sUpd.rows[0].points_balance), key, streamId || recipientUid, giftDiscountPercent > 0 ? `إرسال هدية ${authoritativeGiftName} (-${cost} نقطة، خصم رتبة ${giftDiscountPercent}% من ${listCost})` : `إرسال هدية ${authoritativeGiftName} (-${cost} نقطة)`, JSON.stringify({ recipientUid, giftId: catalogGift.giftId, streamId, listCoinsCost: listCost, giftDiscountPercent, fundedFreeCoins, fundedPaidCoins, ...(allowMediaUnlock && mediaRecovery ? { mediaRecovery } : {}) }),
          this.now()
        ]
      );
      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'GIFT_RECEIVE','HOST_EARNINGS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
        [crypto.randomUUID(), recipientUid, hostShare, Number(rUpd.rows[0].host_earnings_coins), `${key}_rx`, streamId || senderUid, `أرباح هدية ${authoritativeGiftName} (+${hostShare} نقطة أرباح)`, JSON.stringify({ senderUid, giftId: catalogGift.giftId, streamId, withdrawableCoins: hostWithdrawable }),
          this.now()
        ]
      );

      if (agent && agentShare > 0) {
        const primarySplit = primary
          ? splitAgentShare({
            agentShare,
            withdrawableShare: agentWithdrawable,
            primaryCutPercent: primary.user.primaryCutPercent
          })
          : null;
        const aUpd = await c.query(
          `UPDATE wallet_accounts SET sub_agents_earnings_coins = sub_agents_earnings_coins + $1, sub_agents_earnings_withdrawable_coins = sub_agents_earnings_withdrawable_coins + $3, updated_at = NOW() WHERE uid = $2 RETURNING *`,
          [primarySplit ? primarySplit.agentShare : agentShare, parentUid,
            primarySplit ? primarySplit.agentWithdrawable : agentWithdrawable]
        );
        await c.query(
          `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
           VALUES ($1,$2,'AGENT_COMMISSION','AGENCY_EARNINGS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
          [crypto.randomUUID(), parentUid, primarySplit ? primarySplit.agentShare : agentShare,
            Number(aUpd.rows[0].sub_agents_earnings_coins), `${key}_ag`, recipientUid,
            `عمولة وكالة على هدية مضيف (+${primarySplit ? primarySplit.agentShare : agentShare} نقطة)`,
            JSON.stringify({
              hostUid: recipientUid,
              giftId: catalogGift.giftId,
              giftKey: key,
              commissionRole: 'AGENT',
              agentRateRequested: split.agentRateRequested,
              agentRateApplied: split.agentRateApplied,
              clipped: split.clipped,
              primaryCutPercent: primarySplit ? readPrimaryCutPercent(primary.user.primaryCutPercent) : null,
              withdrawableCoins: primarySplit ? primarySplit.agentWithdrawable : agentWithdrawable
            }),
            this.now()
            ]
        );
        if (primarySplit && primarySplit.primaryShare > 0) {
          const pUpd = await c.query(
            `UPDATE wallet_accounts SET sub_agents_earnings_coins = sub_agents_earnings_coins + $1, sub_agents_earnings_withdrawable_coins = sub_agents_earnings_withdrawable_coins + $3, updated_at = NOW() WHERE uid = $2 RETURNING *`,
            [primarySplit.primaryShare, primaryUid, primarySplit.primaryWithdrawable]
          );
          await c.query(
            `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
             VALUES ($1,$2,'AGENT_COMMISSION','AGENCY_EARNINGS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
            [crypto.randomUUID(), primaryUid, primarySplit.primaryShare, Number(pUpd.rows[0].sub_agents_earnings_coins),
              `${key}_agp`, recipientUid, `حصة الوكيل الأول من عمولة وكيل تابع (+${primarySplit.primaryShare} نقطة)`,
              JSON.stringify({
                hostUid: recipientUid,
                giftId: catalogGift.giftId,
                giftKey: key,
                commissionRole: 'PRIMARY',
                agentUid: parentUid,
                primaryCutPercent: readPrimaryCutPercent(primary.user.primaryCutPercent),
                withdrawableCoins: primarySplit.primaryWithdrawable
              }),
              this.now()
              ]
          );
        }
      }

      if (platformShare > 0) {
        await this._creditPlatformRevenueTx(c, {
          amount: platformShare,
          idempotencyKey: `${key}_plat`,
          referenceId: streamId || recipientUid,
          description: `حصة المنصة من هدية ${authoritativeGiftName} (+${platformShare} نقطة)`,
          metadata: { senderUid, recipientUid, giftId: catalogGift.giftId }
        });
      }

      // A private paid-content unlock is a purchase, not a gift: no activity and no gift event, for
      // the same reason as the memory store. The purchase keeps its own ledger rows.
      if (!allowMediaUnlock) {
        await this._recordActivityTx(c, { uid: senderUid, activityType: 'GIFT_SENT', count: 1 });
        await this._recordActivityTx(c, { uid: recipientUid, activityType: 'GIFT_RECEIVED', count: 1 });
        await c.query(
          // The visibility column is named with the value its default gave it until now, so this path
          // keeps publishing exactly what it published before; the default moves to private, so a
          // writer that forgets the column is private rather than public.
          `INSERT INTO gift_events (id, sender_uid, sender_name, recipient_uid, recipient_name, gift_id, gift_name, coins_cost, stream_id, is_public)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            `gift_evt_${crypto.randomUUID()}`,
            senderUid,
            sender.user.displayName || '',
            recipientUid,
            recipient.user.displayName || '',
            catalogGift.giftId,
            authoritativeGiftName,
            cost,
            streamId,
            true
          ]
        );
      }

      return {
        senderWallet: this._mapWallet(sUpd.rows[0]),
        recipientEarningsAdded: hostShare,
        agentCommissionAdded: agentShare,
        platformRevenueAdded: platformShare,
        coinsCost: cost,
        listCoinsCost: listCost,
        giftDiscountPercent,
        giftName: authoritativeGiftName,
        duplicate: false
      };
    });
  }

  // One open submission per account, no resubmission after an approval, and a cooldown after a
  // rejection. It takes the runner so the same rule can be read before phase 1 (the pool) and
  // re-asserted inside the transaction that writes (the client), with one copy of it.
  async _assertAgeSubmissionAllowedVia(query, uid, nowMs) {
    const priorRes = await query(
      `SELECT status, submitted_at, reviewed_at FROM age_verifications WHERE uid = $1`,
      [uid]
    );
    if (priorRes.rowCount === 0) return;
    const prior = priorRes.rows[0];
    const priorStatus = String(prior.status || '').toUpperCase();
    if (priorStatus === 'PENDING_REVIEW') {
      throw new CallEngineError('AGE_VERIFICATION_PENDING', 'يوجد طلب تحقق قيد المراجعة بالفعل.', 409, {
        submittedAtMs: prior.submitted_at ? new Date(prior.submitted_at).getTime() : null
      });
    }
    if (priorStatus === 'APPROVED') {
      throw new CallEngineError('AGE_ALREADY_VERIFIED', 'هذا الحساب موثّق بالفعل.', 409);
    }
    if (priorStatus === 'REJECTED') {
      const reviewedAtMs = prior.reviewed_at ? new Date(prior.reviewed_at).getTime() : 0;
      const nextAvailableAtMs = reviewedAtMs + AGE_VERIFICATION_RESUBMIT_COOLDOWN_MS;
      if (nextAvailableAtMs > nowMs) {
        throw new CallEngineError('AGE_VERIFICATION_COOLDOWN', ageCooldownSentence(nextAvailableAtMs - nowMs), 429, {
          nextAvailableAtMs
        });
      }
    }
  }

  async _ageProviderAttemptTimes(uid, windowMs) {
    const res = await this.pool.query(
      `SELECT created_at FROM audit_logs
       WHERE action = 'AGE_PROVIDER_ATTEMPT' AND target_id = $1 AND created_at > NOW() - ($2::bigint * INTERVAL '1 millisecond')
       ORDER BY created_at ASC`,
      [uid, windowMs]
    );
    return res.rows.map((r) => new Date(r.created_at).getTime());
  }

  // The memory store's twin: short and forgiving, then long and absolute. Both windows are counted in
  // the database's own clock, so the bound cannot drift with the process's.
  async _assertAgeProviderAttemptAllowed(uid, nowMs = this.now()) {
    const shortAttempts = await this._ageProviderAttemptTimes(uid, AGE_PROVIDER_ATTEMPT_WINDOW_MS);
    const dayAttempts = await this._ageProviderAttemptTimes(uid, AGE_PROVIDER_ATTEMPT_DAY_MS);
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

  async submitAgeVerification({ uid, displayName = '', email = '', dob, acceptedTermsAt, acceptedPrivacyAt, deviceId = null }) {
    const nowMs = this.now();
    // `deviceId` stays in the signature because callers pass it, and it is deliberately unused: a
    // birth-date error never touches a device. The device lock belongs to an admin ban and to the
    // report threshold, so the age path neither writes one nor is refused by one.
    void deviceId;

    // The ban is the more important fact and costs nothing to establish, so it comes first: a banned
    // account hears ACCOUNT_BANNED, never a rate limit it should not be able to probe. A row that
    // does not exist yet is left to phase 1, which creates it and runs the same check.
    const knownUser = await this.pool.query('SELECT * FROM users WHERE uid = $1', [uid]);
    if (knownUser.rowCount > 0) assertAccountActive(this._mapUser(knownUser.rows[0]));

    // The submission rules and the date itself are read before the paid-call bound: see the memory
    // store's twin for why, and neither writes, so neither can move the clear.
    await this._assertAgeSubmissionAllowedVia((sql, params) => this.pool.query(sql, params), uid, nowMs);
    computeExactAgeFromDob(dob, nowMs);

    // Before phase 1, so a rate-limited attempt clears nothing. Same rule as the memory store's.
    if (this.ageVerificationProvider && typeof this.ageVerificationProvider.verify === 'function') {
      await this._assertAgeProviderAttemptAllowed(uid, nowMs);
    }

    const preCheck = await this._withTx(async (c) => {
      const { user } = await this._ensureUserTx(c, { uid, displayName, email });
      // The account row is locked for the rest of this transaction, so two submissions at the same
      // instant cannot interleave their checks. This is not enough on its own: the write below runs
      // in a later transaction, so the decision that matters is re-asserted there, on the row itself.
      await c.query(`SELECT 1 FROM users WHERE uid = $1 FOR UPDATE`, [uid]);
      assertAccountActive(user);
      // Same rule as the memory store: the birth-date lock is neither permanent nor a device rule. A
      // lock set for an underage submission may be corrected, and the device lock - which belongs to
      // an admin ban and to the report threshold - is not consulted on this path at all.
      const lockedForAge = Boolean(user.underageLocked)
        && String(user.underageLockedReason || '') === 'UNDERAGE_SUBMISSION';
      if (user.underageLocked && !lockedForAge) {
        throw new CallEngineError(
          'UNDERAGE_LOCKED',
          'عذراً، هذا الحساب مقيد لعدم استيفاء شرط العمر (+18 سنة).',
          403
        );
      }
      if (lockedForAge) {
        const attemptsRes = await c.query(
          `SELECT created_at FROM audit_logs
           WHERE action = 'UNDERAGE_ATTEMPT_LOCKED' AND target_id = $1 AND created_at > NOW() - ($2::bigint * INTERVAL '1 millisecond')
           ORDER BY created_at ASC`,
          [uid, AGE_CORRECTION_WINDOW_MS]
        );
        if (attemptsRes.rowCount >= AGE_CORRECTION_MAX_ATTEMPTS_PER_WINDOW) {
          const oldestMs = new Date(attemptsRes.rows[0].created_at).getTime();
          throw new CallEngineError(
            'AGE_CORRECTION_RATE_LIMITED',
            ageCorrectionLimitedSentence(oldestMs + AGE_CORRECTION_WINDOW_MS - nowMs),
            429,
            { nextAvailableAtMs: oldestMs + AGE_CORRECTION_WINDOW_MS }
          );
        }
      }

      const ageCheck = computeExactAgeFromDob(dob, nowMs);
      if (!ageCheck.isAdult) {
        await c.query(
          `UPDATE users
           SET underage_locked = TRUE,
               underage_locked_reason = 'UNDERAGE_SUBMISSION',
               underage_locked_at = $1,
               age_verified = FALSE,
               age_verification_status = 'REJECTED_UNDERAGE',
               dob = $2,
               age_years = $3,
               updated_at = NOW()
           WHERE uid = $4`,
          [nowMs, ageCheck.normalizedDob, ageCheck.ageYears, uid]
        );
        await c.query(
          `INSERT INTO age_verifications (uid, display_name, email, dob, age_years, status, reviewer_uid, rejection_reason, accepted_terms_at, accepted_privacy_at, reviewed_at)
           VALUES ($1,$2,$3,$4,$5,'REJECTED_UNDERAGE','system_age_gate','العمر المحسوب أقل من 18 عاماً',$6,$7,NOW())
           ON CONFLICT (uid) DO UPDATE SET
             dob = EXCLUDED.dob,
             age_years = EXCLUDED.age_years,
             status = 'REJECTED_UNDERAGE',
             reviewer_uid = 'system_age_gate',
             rejection_reason = 'العمر المحسوب أقل من 18 عاماً',
             reviewed_at = NOW()`,
          [uid, user.displayName, user.email, ageCheck.normalizedDob, ageCheck.ageYears, Number(acceptedTermsAt || nowMs), Number(acceptedPrivacyAt || nowMs)]
        );
        // No date of birth in the details, for the reason the memory store gives: audit_logs has no
        // retention job, so this row is what survives the account, and the age in years is the part
        // the row needs.
        await c.query(
          `INSERT INTO audit_logs (actor_uid, action, target_id, details)
           VALUES ($1,'UNDERAGE_ATTEMPT_LOCKED',$2,$3)`,
          [uid, uid, JSON.stringify({ ageYears: ageCheck.ageYears, deviceLocked: false })]
        );
        return { underageLockedNow: true, ageYears: ageCheck.ageYears };
      }

      // A corrected date that makes the person 18 or over clears the birth-date lock, in the same
      // transaction that would otherwise have refused them, so the correction cannot half-apply.
      if (lockedForAge) {
        await c.query(
          `UPDATE users
           SET underage_locked = FALSE, underage_locked_reason = NULL, underage_locked_at = NULL, updated_at = NOW()
           WHERE uid = $1`,
          [uid]
        );
        await c.query(
          `INSERT INTO audit_logs (actor_uid, action, target_id, details)
           VALUES ($1,'UNDERAGE_LOCK_CLEARED_BY_CORRECTION',$2,$3)`,
          [uid, uid, JSON.stringify({ ageYears: ageCheck.ageYears })]
        );
      }

      if (!acceptedTermsAt || !acceptedPrivacyAt) {
        throw new CallEngineError('LEGAL_CONSENT_REQUIRED', 'الموافقة على الشروط وسياسة الخصوصية مطلوبة', 400);
      }
      // The same rule as the memory store, in the transaction the Postgres path runs.
      await this._assertAgeSubmissionAllowedVia((sql, params) => c.query(sql, params), uid, nowMs);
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
      await this.pool.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'AGE_PROVIDER_ATTEMPT',$2,$3)`,
        [uid, uid, JSON.stringify({ ageYears: ageCheck.ageYears })]
      );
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

    return this._withTx(async (c) => {
      const { user } = await this._ensureUserTx(c, { uid, displayName, email });
      const isApproved = providerOutcome.status === 'APPROVED';
      const reviewerUid = providerOutcome.status === 'PENDING_REVIEW' ? null : `provider:${providerOutcome.provider}`;
      // The pending check above runs in an earlier transaction, so between that check and this write
      // a second submission can pass the same check. The row decides instead: this insert only
      // overwrites a row that is REJECTED, which is the one state a resubmission may replace. A
      // concurrent submission that finds a PENDING_REVIEW row changes nothing, gets no row back, and
      // is refused below - which is what stops the second write from silently replacing the first.
      const res = await c.query(
        `INSERT INTO age_verifications (uid, display_name, email, dob, age_years, status, reviewer_uid, rejection_reason, accepted_terms_at, accepted_privacy_at, reviewed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (uid) DO UPDATE SET
           dob = EXCLUDED.dob,
           age_years = EXCLUDED.age_years,
           status = EXCLUDED.status,
           reviewer_uid = EXCLUDED.reviewer_uid,
           rejection_reason = EXCLUDED.rejection_reason,
           accepted_terms_at = EXCLUDED.accepted_terms_at,
           accepted_privacy_at = EXCLUDED.accepted_privacy_at,
           submitted_at = NOW(),
           reviewed_at = EXCLUDED.reviewed_at
         WHERE age_verifications.status = 'REJECTED'
         RETURNING *`,
        [
          uid,
          user.displayName,
          user.email,
          ageCheck.normalizedDob,
          ageCheck.ageYears,
          providerOutcome.status,
          reviewerUid,
          providerOutcome.rejectionReason,
          Number(acceptedTermsAt),
          Number(acceptedPrivacyAt),
          providerOutcome.status === 'PENDING_REVIEW' ? null : new Date(nowMs).toISOString()
        ]
      );
      const written = Array.isArray(res.rows) ? res.rows[0] : null;
      if (!written) {
        // Another submission got there first, or the account is already verified. Read the row that
        // won and say which it is, rather than reporting a success that overwrote it.
        const current = await c.query(`SELECT status, submitted_at FROM age_verifications WHERE uid = $1`, [uid]);
        const row = Array.isArray(current.rows) ? current.rows[0] : null;
        if (String(row?.status || '').toUpperCase() === 'APPROVED') {
          throw new CallEngineError('AGE_ALREADY_VERIFIED', 'هذا الحساب موثّق بالفعل.', 409);
        }
        throw new CallEngineError('AGE_VERIFICATION_PENDING', 'يوجد طلب تحقق قيد المراجعة بالفعل.', 409, {
          submittedAtMs: row?.submitted_at ? new Date(row.submitted_at).getTime() : null
        });
      }
      await c.query(
        `UPDATE users
         SET dob = $1,
             age_years = $2,
             accepted_terms_at = $3,
             accepted_privacy_at = $4,
             age_verified = $5,
             age_verification_status = $6,
             updated_at = NOW()
         WHERE uid = $7`,
        [ageCheck.normalizedDob, ageCheck.ageYears, Number(acceptedTermsAt), Number(acceptedPrivacyAt), isApproved, providerOutcome.status, uid]
      );
      return { ...this._mapAgeVerification(written), provider: providerOutcome.provider };
    });
  }

  async listAgeVerifications(status = 'PENDING_REVIEW', { limit = ADMIN_PAGE_DEFAULT, cursor = null } = {}) {
    const target = String(status || '').toUpperCase();
    const params = [];
    const where = [];
    if (target && target !== 'ALL') {
      params.push(target);
      where.push(`status = $${params.length}`);
    }
    if (cursor) {
      params.push(new Date(cursor.ts).toISOString());
      const tsIdx = params.length;
      params.push(String(cursor.id));
      where.push(`(submitted_at, uid) < ($${tsIdx}::timestamptz, $${params.length})`);
    }
    params.push(Math.max(1, Math.min(200, Number(limit) || ADMIN_PAGE_DEFAULT)));
    const sql = `SELECT * FROM age_verifications ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY submitted_at DESC, uid DESC LIMIT $${params.length}`;
    const res = await this.pool.query(sql, params);
    return res.rows.map((r) => this._mapAgeVerification(r));
  }

  async reviewAgeVerification({ reviewerUid, targetUid, decision, reason = null }) {
    return this._withTx(async (c) => {
      const norm = String(decision || '').toUpperCase();
      if (norm !== 'APPROVED' && norm !== 'REJECTED') throw new CallEngineError('INVALID_DECISION', 'قرار غير صالح', 400);
      const rejReason = norm === 'REJECTED' ? (reason || 'يرجى مراجعة البيانات') : null;
      const res = await c.query(
        `UPDATE age_verifications SET status=$1, reviewer_uid=$2, rejection_reason=$3, reviewed_at=NOW() WHERE uid=$4 RETURNING *`,
        [norm, reviewerUid, rejReason, targetUid]
      );
      if (res.rowCount === 0) throw new CallEngineError('SUBMISSION_NOT_FOUND', 'طلب غير موجود', 404);
      const uRes = await c.query(
        `UPDATE users SET age_verified=$1, age_verification_status=$2, updated_at=NOW() WHERE uid=$3 RETURNING *`,
        [norm === 'APPROVED', norm, targetUid]
      );
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'REVIEW_AGE_VERIFICATION',$2,$3)`,
        [reviewerUid, targetUid, JSON.stringify({ decision: norm, reason: rejReason })]
      );
      return { submission: this._mapAgeVerification(res.rows[0]), user: this._mapUser(uRes.rows[0]) };
    });
  }

  async createPayoutRequest({ uid, amountCoins, payoutMethod = 'BANK_TRANSFER', bankAccountHolder, bankName, ibanOrAccount, idempotencyKey = null }) {
    // The second layer, the same one the memory store carries: the route refuses first, and this
    // refuses for every caller that never reaches the route.
    if (await this.isCoinTransferEnabled({ uid })) {
      throw new CallEngineError(
        'PAYOUT_MOVED_TO_COIN_TRANSFER',
        'سحب الأرباح لهذا الحساب صار عبر تحويل العملات داخل التطبيق. استخدم خيار تحويل العملات.',
        409
      );
    }
    const clientKey = idempotencyKey ? String(idempotencyKey) : null;
    const replay = async (q) => {
      const prior = await q(`SELECT *, (SELECT display_name FROM users WHERE users.uid = payout_requests.uid) AS display_name FROM payout_requests WHERE uid = $1 AND client_request_key = $2 LIMIT 1`, [uid, clientKey]);
      if (prior.rowCount === 0) return null;
      const row = prior.rows[0];
      assertSamePayoutAttempt({
        same: Number(amountCoins) === Number(row.amount_coins) &&
          String(payoutMethod) === row.payout_method &&
          String(bankAccountHolder || '').trim() === row.bank_account_holder &&
          String(bankName || '').trim() === row.bank_name &&
          String(ibanOrAccount || '').trim() === decryptSensitiveField(row.iban_or_account, this.bankKey)
      });
      const wRes = await q(`SELECT * FROM wallet_accounts WHERE uid = $1`, [uid]);
      return {
        request: this._mapPayoutRequest(row),
        wallet: wRes.rowCount ? this._mapWallet(wRes.rows[0]) : null,
        duplicate: true
      };
    };
    if (clientKey) {
      const already = await replay((sql, params) => this.pool.query(sql, params));
      if (already) return already;
    }
    try {
      return await this._withTx(async (c) => {
      if (clientKey) {
        // Checked inside the transaction too: two resends racing each other both pass the read
        // above, and the partial unique index decides which one wins.
        const already = await replay((sql, params) => c.query(sql, params));
        if (already) return already;
      }
      const coins = Number(amountCoins);
      const terms = payoutTerms(await this._getEconomyConfigTx(c));
      if (!Number.isInteger(coins) || coins < terms.minPayoutCoins) {
        throw new CallEngineError('MIN_PAYOUT_NOT_MET', `الحد الأدنى لسحب الأرباح هو ${terms.minPayoutCoins} نقطة`, 400);
      }
      if (!bankAccountHolder || !bankName || !ibanOrAccount) {
        throw new CallEngineError('MISSING_BANK_DETAILS', 'بيانات الحساب البنكي/التحويل مطلوبة بالكامل', 400);
      }
      // Same rule as the memory store: a destination belongs to the account once a human confirmed
      // one, and a request naming a different holder, bank or number is a change the request cannot
      // make. With no confirmed destination yet, the first request is allowed and audited as
      // unverified, so a new host is not locked out of their own money.
      const destRes = await c.query(`SELECT * FROM payout_destinations WHERE uid = $1`, [uid]);
      const confirmedDestination = destRes.rowCount ? destRes.rows[0] : null;
      if (confirmedDestination) {
        const sameDestination =
          String(confirmedDestination.bank_account_holder || '').trim() === String(bankAccountHolder || '').trim() &&
          String(confirmedDestination.bank_name || '').trim() === String(bankName || '').trim() &&
          String(decryptSensitiveField(confirmedDestination.iban_encrypted, this.bankKey) || '').trim() === String(ibanOrAccount || '').trim();
        if (!sameDestination) {
          // Outside this transaction on purpose: the refusal rolls the transaction back, and the row
          // recording the attempt has to survive the rollback it describes.
          await this.pool.query(
            `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'PAYOUT_DESTINATION_CHANGE_REFUSED',$2,$3)`,
            [uid, uid, JSON.stringify({
              confirmedMasked: confirmedDestination.iban_masked,
              requestedMasked: maskAccountNumber(String(ibanOrAccount || '').trim())
            })]
          );
          throw new CallEngineError('PAYOUT_DESTINATION_CHANGED',
            'بيانات الحساب البنكي تختلف عن الحساب المؤكد. تغيير وجهة التحويل يحتاج تأكيداً من الإدارة.', 409, {
              confirmedMasked: confirmedDestination.iban_masked
            });
        }
      }
      const { user, wallet } = await this._ensureUserTx(c, { uid });
      assertAdultVerified(user);
      if ((wallet.debtCoins || 0) > 0) {
        throw new CallEngineError('ACCOUNT_HAS_DEBT', 'لا يمكن طلب سحب الأرباح لوجود مديونية مستردات على الحساب.', 403, {
          debtCoins: wallet.debtCoins
        });
      }
      if (!user.isAgent && !user.isHost) throw new CallEngineError('PAYOUT_ROLE_REQUIRED', 'متاح للمضيفين والوكلاء فقط', 403);

      const activeRes = await c.query(
        `SELECT id FROM payout_requests WHERE uid = $1 AND status IN ('PENDING_REVIEW', 'APPROVED') LIMIT 1`,
        [uid]
      );
      if (activeRes.rowCount > 0) {
        // A resend racing the attempt it belongs to: the winner committed between this
        // transaction's replay read and this guard, so what the guard is looking at may be the
        // caller's own request. Ask again by key before calling it a second withdrawal - the
        // guard exists to stop two attempts, not to refuse the same one twice.
        if (clientKey) {
          const already = await replay((sql, params) => c.query(sql, params));
          if (already) return already;
        }
        throw new CallEngineError('ACTIVE_PAYOUT_EXISTS', 'لديك طلب سحب نشط قيد المراجعة بالفعل. انتظر البت فيه أولاً.', 409);
      }

      const total = (wallet.hostEarningsWithdrawableCoins || 0) + (wallet.subAgentsEarningsWithdrawableCoins || 0);
      const availability = await this._earningsAvailabilityTx(c, uid, wallet);
      const unsettled = availability.unsettledCoins;
      const avail = availability.availableEarningsCoins;
      if (avail < coins) {
        const settling = unsettled > 0 && total >= coins;
        throw new CallEngineError(settling ? 'EARNINGS_SETTLING' : 'INSUFFICIENT_EARNINGS',
          settling ? `جزء من أرباحك لا يزال في فترة التسوية (${availability.settlementHoldHours} ساعة). المتاح للسحب الآن أقل من المطلوب.` : 'رصيد الأرباح غير كافٍ', 402,
          { availableEarnings: avail, unsettledCoins: unsettled, settlementHoldHours: availability.settlementHoldHours, requested: coins });
      }

      // Draw only from the withdrawable subsets, taking the same amount out of the bucket so the two
      // stay consistent. A rejection puts it back on the same side.
      let rem = coins;
      const fromSub = Math.min(wallet.subAgentsEarningsWithdrawableCoins || 0, rem);
      rem -= fromSub;
      const upd = await c.query(
        `UPDATE wallet_accounts
         SET sub_agents_earnings_coins = sub_agents_earnings_coins - $1,
             sub_agents_earnings_withdrawable_coins = sub_agents_earnings_withdrawable_coins - $1,
             host_earnings_coins = host_earnings_coins - $2,
             host_earnings_withdrawable_coins = host_earnings_withdrawable_coins - $2,
             reserved_payout_coins = reserved_payout_coins + $3,
             updated_at = NOW()
         WHERE uid = $4 RETURNING *`,
        [fromSub, rem, coins, uid]
      );
      const updatedWallet = this._mapWallet(upd.rows[0]);

      const reqId = `payout_${crypto.randomUUID()}`;
      const usdCents = Math.floor((coins * 100) / terms.coinsPerUsd);
      const rawIban = String(ibanOrAccount).trim();
      const masked = maskAccountNumber(rawIban);
      const encryptedIban = encryptSensitiveField(rawIban, this.bankKey);
      const nowMs = this.now();
      const earliestIso = new Date(nowMs + this.payoutHoldMs).toISOString();

      const ins = await c.query(
        `INSERT INTO payout_requests (id, uid, amount_coins, usd_equivalent_cents, payout_method, bank_account_holder, bank_name, iban_or_account, iban_masked, from_sub_agents_coins, from_host_coins, earliest_review_at, status, client_request_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'PENDING_REVIEW',$13)
         RETURNING *, (SELECT display_name FROM users WHERE users.uid = payout_requests.uid) AS display_name`,
        [reqId, uid, coins, usdCents, payoutMethod, String(bankAccountHolder).trim(), String(bankName).trim(), encryptedIban, masked, fromSub, rem, earliestIso, clientKey]
      );

      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'WITHDRAWAL_RESERVE','RESERVED_PAYOUT',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
        [crypto.randomUUID(), uid, coins, updatedWallet.reservedPayoutCoins, `payout_req_${reqId}`, reqId, `طلب سحب أرباح قيد المراجعة (-${coins} نقطة أرباح)`, JSON.stringify({ fromSubAgentsCoins: fromSub, fromHostCoins: rem, withdrawableCoins: coins }),
          this.now()
        ]
      );

      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'CREATE_PAYOUT_REQUEST',$2,$3)`,
        [uid, reqId, JSON.stringify({ amountCoins: coins, usdEquivalentCents: usdCents, ibanMasked: masked, destinationVerified: Boolean(confirmedDestination) })]
      );

      return { request: this._mapPayoutRequest(ins.rows[0]), wallet: updatedWallet };
      });
    } catch (err) {
      // Two unique indexes live on this insert, and a resend of a live request violates both at
      // once, in which case Postgres names the one-active index, not the client-key one. So the
      // constraint name cannot decide replay vs conflict. Look the key up first:
      //   found    - the same attempt arrived twice. Answer with the row the winner wrote.
      //   not found - a different attempt is already in review: the 409 a caller gets without a race.
      // (_ensureUserTx locks the user and wallet rows first, so this catch is a defensive net.)
      if (err && err.code === '23505') {
        const constraint = String(err.constraint || '');
        if (clientKey) {
          const already = await replay((sql, params) => this.pool.query(sql, params));
          if (already) return already;
        }
        if (constraint === 'uniq_payout_request_client_key' || constraint === 'payout_requests_one_active_per_uid' || constraint === '') {
          throw new CallEngineError('ACTIVE_PAYOUT_EXISTS', 'لديك طلب سحب نشط قيد المراجعة بالفعل. انتظر البت فيه أولاً.', 409);
        }
      }
      throw err;
    }
  }

  async listLedgerEntriesSince({ sinceMs, entryTypes, limit = 20000 } = {}) {
    const res = await this.pool.query(
      `SELECT uid, entry_type, delta, created_at, metadata FROM ledger_entries
       WHERE created_at >= $1 AND entry_type = ANY($2::text[])
       ORDER BY created_at DESC LIMIT $3`,
      [new Date(sinceMs).toISOString(), entryTypes || [], limit]
    );
    return res.rows.map((r) => ({
      uid: r.uid, entryType: r.entry_type, delta: Number(r.delta),
      createdAtMs: new Date(r.created_at).getTime(), metadata: r.metadata || {}
    }));
  }

  async listPayoutRequests({ uid, isAdmin = false, status = null, limit = ADMIN_PAGE_DEFAULT, cursor = null } = {}) {
    const params = [];
    const where = [];
    if (!isAdmin) {
      params.push(uid);
      where.push(`p.uid = $${params.length}`);
    }
    const targetStatus = status ? String(status).toUpperCase() : null;
    if (targetStatus && targetStatus !== 'ALL') {
      // Filter in SQL: filtering after LIMIT silently dropped the older rows.
      params.push(targetStatus);
      where.push(`p.status = $${params.length}`);
    }
    if (cursor) {
      params.push(new Date(cursor.ts).toISOString());
      const tsIdx = params.length;
      params.push(String(cursor.id));
      where.push(`(p.created_at, p.id) < ($${tsIdx}::timestamptz, $${params.length})`);
    }
    params.push(Math.max(1, Math.min(200, Number(limit) || ADMIN_PAGE_DEFAULT)));
    const sql = `SELECT p.*, u.display_name, u.deleted_at, d.bank_account_holder AS destination_holder,
      d.bank_name AS destination_bank, d.iban_encrypted AS destination_iban
      FROM payout_requests p LEFT JOIN users u ON u.uid = p.uid
      LEFT JOIN payout_destinations d ON d.uid = p.uid ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY p.created_at DESC, p.id DESC LIMIT $${params.length}`;
    const res = await this.pool.query(sql, params);
    return res.rows.map((r) => this._mapPayoutRequest(r));
  }

  /**
   * The full account number, for a finance operator who re-authenticated for this one request.
   * Decrypted on the server only, with the key from the secret manager. The audit row records who
   * looked and when, never the value.
   */
  async revealPayoutIban({ reviewerUid, requestId }) {
    return this._withTx(async (c) => {
      const rRes = await c.query(`SELECT * FROM payout_requests WHERE id = $1`, [requestId]);
      if (rRes.rowCount === 0) throw new CallEngineError('PAYOUT_NOT_FOUND', 'طلب السحب غير موجود', 404);
      const row = rRes.rows[0];
      const iban = decryptSensitiveField(row.iban_or_account, this.bankKey);
      const revealedAtMs = this.now();
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'PAYOUT_IBAN_REVEALED',$2,$3)`,
        [reviewerUid, String(requestId), JSON.stringify({ requestId: String(requestId), targetUid: row.uid, last4: String(iban).slice(-4) })]
      );
      return {
        requestId: String(requestId),
        uid: row.uid,
        iban,
        ibanMasked: maskAccountNumber(iban),
        revealedAtMs
      };
    });
  }

  async reviewPayoutRequest({ reviewerUid, requestId, decision, note = null, paymentReference = null }) {
    return this._withTx(async (c) => {
      const norm = String(decision || '').toUpperCase();
      if (!['APPROVED', 'PAID', 'REJECTED'].includes(norm)) throw new CallEngineError('INVALID_DECISION', 'قرار غير صالح', 400);
      // The requester's current name travels with the row, LEFT so a payout whose requester row is
      // gone still comes back, and FOR UPDATE OF p because Postgres refuses FOR UPDATE on the
      // nullable side of an outer join.
      const rRes = await c.query(
        `SELECT p.*, u.display_name FROM payout_requests p LEFT JOIN users u ON u.uid = p.uid WHERE p.id = $1 FOR UPDATE OF p`,
        [requestId]
      );
      if (rRes.rowCount === 0) throw new CallEngineError('PAYOUT_NOT_FOUND', 'طلب السحب غير موجود', 404);
      const reqRow = rRes.rows[0];
      const requesterState = await c.query(`SELECT deleted_at FROM users WHERE uid = $1`, [reqRow.uid]);
      reqRow.deleted_at = requesterState.rows[0]?.deleted_at ?? null;
      if (reviewerUid === reqRow.uid) {
        throw new CallEngineError('SELF_APPROVAL_FORBIDDEN', 'لا يمكن للمستخدم مراجعة أو اعتماد طلب السحب الخاص به', 403);
      }
      if (reqRow.status === 'PAID' || reqRow.status === 'REJECTED') {
        throw new CallEngineError('PAYOUT_ALREADY_FINALIZED', 'تم البت في هذا الطلب مسبقاً', 409);
      }
      // Approving twice used to be accepted: it overwrote the payment reference and wrote another
      // audit row. An approval is a decision, so repeating it returns the same request unchanged.
      if (reqRow.status === 'APPROVED' && norm === 'APPROVED') {
        const wRes = await c.query(`SELECT * FROM wallet_accounts WHERE uid = $1`, [reqRow.uid]);
        return { request: this._mapPayoutRequest(reqRow), wallet: this._mapWallet(wRes.rows[0]), duplicate: true };
      }

      const earliestMs = reqRow.earliest_review_at ? new Date(reqRow.earliest_review_at).getTime() : 0;
      if ((norm === 'APPROVED' || norm === 'PAID') && this.now() < earliestMs) {
        throw new CallEngineError('PAYOUT_HOLD_ACTIVE', 'طلب السحب لا يزال ضمن فترة الحجز الأمني (24 ساعة) قبل الاعتماد أو الصرف.', 409, {
          earliestReviewAtMs: earliestMs
        });
      }
      // PAID needs the bank's own reference. The hold above is checked first so an approval inside
      // the hold is refused for the hold, not for a missing field.
      if (norm === 'PAID' && !String(paymentReference || '').trim()) {
        throw new CallEngineError('PAYMENT_REFERENCE_REQUIRED', 'لا يمكن تسجيل السحب كمدفوع بدون رقم مرجعي للتحويل.', 400);
      }

      // Same rule as the memory store: PAID is only reachable from APPROVED, so the approval
      // decision and its audit row cannot be skipped. After the hold and the reference check, so
      // those keep their precedence; this one holds whatever the clock says.
      if (norm === 'PAID' && reqRow.status !== 'APPROVED') {
        throw new CallEngineError('PAYOUT_NOT_APPROVED', 'لا يمكن تسجيل السحب كمدفوع قبل اعتماده', 409);
      }

      // Same two-person rule as the memory store, read off the row inside this transaction.
      // Same fallback as the memory store: an APPROVED row whose approved_by is null was approved by
      // reviewer_uid, which is the last decision on it. Migration 037 backfills those rows, and this
      // covers any that arrive another way.
      const approverUid = reqRow.approved_by || (reqRow.status === 'APPROVED' ? reqRow.reviewer_uid : null);
      // Same as the memory store: a PAID row with no approver anywhere has broken provenance, and
      // absence is not permission. Refused before the comparison rather than skipped by it.
      if (norm === 'PAID' && !approverUid) {
        throw new CallEngineError(
          'PAYOUT_TWO_PERSON_REQUIRED',
          'طلب السحب لا يحمل اسم من اعتمده، فلا يمكن تأكيد صرفه: يلزم اعتماد مسجل باسم معتمده أولاً.',
          409,
          { approvedByUid: null }
        );
      }
      if (norm === 'PAID' && approverUid === reviewerUid) {
        throw new CallEngineError(
          'PAYOUT_TWO_PERSON_REQUIRED',
          'لا يمكن اعتماد طلب السحب وتأكيد صرفه من نفس المراجع: يلزم مراجع آخر لتأكيد التحويل.',
          409,
          // The row's own value, not the derived one.
          { approvedByUid: reqRow.approved_by || null }
        );
      }

      // Same two rules as the memory store, read inside this transaction: the wallet's debt as it
      // stands now, and a bank reference that no other PAID request already claims.
      const debtRes = await c.query(`SELECT debt_coins FROM wallet_accounts WHERE uid = $1`, [reqRow.uid]);
      const debtCoins = Number(debtRes.rows[0]?.debt_coins || 0);
      if (norm !== 'REJECTED' && debtCoins > 0) {
        throw new CallEngineError('PAYOUT_BLOCKED_BY_DEBT', 'لا يمكن اعتماد أو صرف طلب السحب لوجود مديونية مستردات على الحساب.', 409, {
          debtCoins
        });
      }
      if (norm === 'PAID') {
        const ref = String(paymentReference || '').trim();
        const clash = await c.query(
          `SELECT id FROM payout_requests WHERE status = 'PAID' AND payment_reference = $1 AND id <> $2 LIMIT 1`,
          [ref, requestId]
        );
        if (clash.rowCount > 0) {
          throw new CallEngineError('PAYMENT_REFERENCE_ALREADY_USED', 'رقم المرجع التحويلي مسجل على طلب سحب آخر', 409, {
            requestId: clash.rows[0].id
          });
        }
      }

      // An approval or a payment is a human confirming where this account's money goes, so it
      // becomes the baseline every later request is compared against. The row names who confirmed
      // it, and re-confirming the same destination writes nothing.
      if (norm === 'APPROVED' || norm === 'PAID') {
        const destPrev = await c.query(`SELECT * FROM payout_destinations WHERE uid = $1 FOR UPDATE`, [reqRow.uid]);
        const previous = destPrev.rowCount ? destPrev.rows[0] : null;
        const rawIban = decryptSensitiveField(reqRow.iban_or_account, this.bankKey);
        const sameDestination = previous &&
          String(previous.bank_account_holder || '').trim() === String(reqRow.bank_account_holder || '').trim() &&
          String(previous.bank_name || '').trim() === String(reqRow.bank_name || '').trim() &&
          String(decryptSensitiveField(previous.iban_encrypted, this.bankKey) || '').trim() === String(rawIban || '').trim();
        // Same rule as the memory store: an account destination that moved after the request was
        // filed refuses the approval instead of being overwritten by it. The request keeps its
        // status and the baseline keeps the admin who set it.
        if (previous && !sameDestination) {
          const requestMasked = reqRow.iban_masked || maskAccountNumber(rawIban);
          // Outside this transaction on purpose: the refusal rolls the transaction back, and the row
          // recording the attempt has to survive the rollback it describes.
          await this.pool.query(
            `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'PAYOUT_APPROVAL_DESTINATION_MOVED',$2,$3)`,
            [reviewerUid, requestId, JSON.stringify({
              uid: reqRow.uid,
              amountCoins: Number(reqRow.amount_coins),
              requestMasked,
              accountMasked: previous.iban_masked,
              accountDestinationSetBy: previous.confirmed_by,
              accountDestinationSetAtMs: previous.confirmed_at ? new Date(previous.confirmed_at).getTime() : null
            })]
          );
          throw new CallEngineError('PAYOUT_DESTINATION_MOVED',
            'وجهة التحويل في الطلب لم تعد وجهة الحساب المؤكدة: تغيّرت بعد تقديم الطلب، فلم يُعتمد. الطلب ما زال قيد المراجعة ويمكن لصاحبه سحبه وتقديمه من جديد على الوجهة المؤكدة.',
            409, {
              requestMasked,
              accountMasked: previous.iban_masked
            });
        }
        // Two people, on the change itself: the admin who moved this account's destination must not
        // be the admin who approves the payout that confirms it. Reads the recorded changer off the
        // destination row, inside this transaction's lock on it.
        if (previous && previous.changed_by && resolvePayoutDestinationTwoPersonEnabled(this.env) &&
          previous.changed_by === String(reviewerUid || '')) {
          // Outside the transaction, like the refusal above: the row has to survive the rollback.
          await this.pool.query(
            `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'PAYOUT_DESTINATION_SELF_APPROVAL_REFUSED',$2,$3)`,
            [reviewerUid, requestId, JSON.stringify({
              uid: reqRow.uid,
              amountCoins: Number(reqRow.amount_coins),
              changedByUid: previous.changed_by,
              changedAtMs: previous.changed_at ? new Date(previous.changed_at).getTime() : null,
              accountMasked: previous.iban_masked
            })]
          );
          throw new CallEngineError('PAYOUT_DESTINATION_TWO_PERSON_REQUIRED',
            'تغيير وجهة التحويل واعتماد السحب بعده يحتاجان مسؤولين مختلفين: من غيّر الوجهة لا يعتمد الطلب. الطلب ما زال قيد المراجعة ويعتمده مسؤول آخر.',
            409, {
              changedByUid: previous.changed_by,
              accountMasked: previous.iban_masked
            });
        }
        // Only the first-request case is left: with no baseline there is nothing to move, so the
        // decision establishes one. A mismatch never reaches here, so this row is always CONFIRMED.
        if (!previous) {
          const masked = reqRow.iban_masked || maskAccountNumber(rawIban);
          await c.query(
            `INSERT INTO payout_destinations (uid, bank_account_holder, bank_name, iban_encrypted, iban_masked, confirmed_at, confirmed_by)
             VALUES ($1,$2,$3,$4,$5,NOW(),$6)
             ON CONFLICT (uid) DO UPDATE SET bank_account_holder = EXCLUDED.bank_account_holder,
               bank_name = EXCLUDED.bank_name, iban_encrypted = EXCLUDED.iban_encrypted,
               iban_masked = EXCLUDED.iban_masked, confirmed_at = NOW(), confirmed_by = EXCLUDED.confirmed_by`,
            [reqRow.uid, String(reqRow.bank_account_holder || '').trim(), String(reqRow.bank_name || '').trim(),
              encryptSensitiveField(rawIban, this.bankKey), masked, reviewerUid]
          );
          await c.query(
            `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,$2,$3,$4)`,
            [reviewerUid, 'PAYOUT_DESTINATION_CONFIRMED', reqRow.uid,
              // The same object the memory store writes, field for field: a rule enforced against
              // these rows has to see the same row in both stores.
              JSON.stringify({
                previousHolder: null,
                previousBank: null,
                previousMasked: null,
                newHolder: String(reqRow.bank_account_holder || '').trim(),
                newBank: String(reqRow.bank_name || '').trim(),
                newMasked: masked,
                reason: null
              })]
          );
        }
        // An approval confirmed the destination, so a change is no longer waiting for one. Runs even
        // when nothing was written above: an approval of an unchanged destination is a re-confirm
        // that writes no row, and that is exactly the case this has to clear.
        await c.query(
          `UPDATE payout_destinations SET changed_by = NULL, changed_at = NULL
            WHERE uid = $1 AND (changed_by IS NOT NULL OR changed_at IS NOT NULL)`,
          [reqRow.uid]
        );
      }

      const amountCoins = Number(reqRow.amount_coins);
      // Capped at what the request still holds, sub-agents first: a refund clawback shrinks
      // amount_coins and leaves the original split on the row, so the original split would hand the
      // host back coins the platform already paid a buyer.
      const fromSub = Math.min(Number(reqRow.from_sub_agents_coins || 0), amountCoins);
      const fromHost = amountCoins - fromSub;

      if (norm === 'REJECTED') {
        const wUpd = await c.query(
          `UPDATE wallet_accounts
           SET reserved_payout_coins = GREATEST(0, reserved_payout_coins - $1),
               sub_agents_earnings_coins = sub_agents_earnings_coins + $2,
               sub_agents_earnings_withdrawable_coins = sub_agents_earnings_withdrawable_coins + $2,
               host_earnings_coins = host_earnings_coins + $3,
               host_earnings_withdrawable_coins = host_earnings_withdrawable_coins + $3,
               updated_at = NOW()
           WHERE uid = $4 RETURNING *`,
          [amountCoins, fromSub, fromHost, reqRow.uid]
        );
        const wAfter = this._mapWallet(wUpd.rows[0]);
        if (fromSub > 0) {
          await c.query(
            `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
             VALUES ($1,$2,'WITHDRAWAL_REFUND','AGENCY_EARNINGS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
            [crypto.randomUUID(), reqRow.uid, fromSub, wAfter.subAgentsEarningsCoins, `payout_refund_ag_${requestId}`, requestId, `استرداد طلب سحب مرفوض إلى أرباح الوكالة (+${fromSub} نقطة)`, JSON.stringify({ withdrawableCoins: fromSub }),
              this.now()
            ]
          );
        }
        if (fromHost > 0) {
          await c.query(
            `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
             VALUES ($1,$2,'WITHDRAWAL_REFUND','HOST_EARNINGS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
            [crypto.randomUUID(), reqRow.uid, fromHost, wAfter.hostEarningsCoins, `payout_refund_host_${requestId}`, requestId, `استرداد طلب سحب مرفوض إلى أرباح المضيف (+${fromHost} نقطة)`, JSON.stringify({ withdrawableCoins: fromHost }),
              this.now()
            ]
          );
        }
      } else if (norm === 'PAID') {
        const wUpd = await c.query(
          `UPDATE wallet_accounts
           SET reserved_payout_coins = GREATEST(0, reserved_payout_coins - $1),
               updated_at = NOW()
           WHERE uid = $2 RETURNING *`,
          [amountCoins, reqRow.uid]
        );
        const wAfter = this._mapWallet(wUpd.rows[0]);
        await c.query(
          `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, created_at)
           VALUES ($1,$2,'WITHDRAWAL','RESERVED_PAYOUT',$3,$4,$5,$6,$7, to_timestamp($8::double precision/1000))`,
          [crypto.randomUUID(), reqRow.uid, -amountCoins, wAfter.reservedPayoutCoins, `payout_paid_${requestId}`, paymentReference || requestId, `صرف أرباح معتمد (${amountCoins} نقطة)`,
            this.now()
          ]
        );
      }

      let upd;
      try {
        upd = await c.query(
          `UPDATE payout_requests SET status=$1, reviewer_uid=$2, reviewer_note=$3, payment_reference=COALESCE($4, payment_reference), reviewed_at=NOW(), approved_by = CASE WHEN $1 = 'APPROVED' THEN $2 ELSE approved_by END WHERE id=$5 RETURNING *`,
          [norm, reviewerUid, note, paymentReference, requestId]
        );
      } catch (err) {
        // The partial unique index is the race-proof backstop for the check above: two reviewers
        // paying different requests with the same reference at the same moment both pass the
        // SELECT, and only the index stops the second.
        if (err?.code === '23505' && String(err?.constraint || '').includes('payment_reference')) {
          throw new CallEngineError('PAYMENT_REFERENCE_ALREADY_USED', 'رقم المرجع التحويلي مسجل على طلب سحب آخر', 409);
        }
        throw err;
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,$2,$3,$4)`,
        [reviewerUid, `PAYOUT_${norm}`, requestId, JSON.stringify({ uid: reqRow.uid, amountCoins, note, paymentReference })]
      );
      const wRes = await c.query(`SELECT * FROM wallet_accounts WHERE uid = $1`, [reqRow.uid]);
      upd.rows[0].deleted_at = reqRow.deleted_at;
      upd.rows[0].display_name = reqRow.display_name ?? '';
      return { request: this._mapPayoutRequest(upd.rows[0]), wallet: this._mapWallet(wRes.rows[0]) };
    });
  }

  /**
   * Postgres twin of the host's own cancel. The request row is locked and matched on uid in one
   * statement, so a cancelled request cannot be paid from a decision that was already in flight.
   */
  async cancelPayoutRequest({ uid, requestId }) {
    return this._withTx(async (c) => {
      const rRes = await c.query(
        `SELECT p.*, u.display_name FROM payout_requests p LEFT JOIN users u ON u.uid = p.uid WHERE p.id = $1 AND p.uid = $2 FOR UPDATE OF p`,
        [requestId, uid]
      );
      if (rRes.rowCount === 0) throw new CallEngineError('PAYOUT_NOT_FOUND', 'طلب السحب غير موجود', 404);
      const reqRow = rRes.rows[0];
      if (reqRow.status !== 'PENDING_REVIEW' && reqRow.status !== 'APPROVED') {
        throw new CallEngineError('PAYOUT_ALREADY_FINALIZED', 'تم البت في طلب السحب هذا مسبقاً', 409);
      }
      const held = Number(reqRow.amount_coins) || 0;
      // The wallet is read for update before the restore, for the same reason the memory store caps
      // it: the credit is what the reservation can pay, never more than the request's own figure.
      const wRes = await c.query(`SELECT reserved_payout_coins FROM wallet_accounts WHERE uid = $1 FOR UPDATE`, [uid]);
      const reserved = Math.max(0, Number(wRes.rows[0]?.reserved_payout_coins || 0));
      const restore = Math.min(held, reserved);
      const backToSubAgents = Math.min(Number(reqRow.from_sub_agents_coins) || 0, restore);
      const backToHost = restore - backToSubAgents;

      const wUpd = await c.query(
        `UPDATE wallet_accounts
         SET reserved_payout_coins = GREATEST(0, reserved_payout_coins - $1),
             sub_agents_earnings_coins = sub_agents_earnings_coins + $2,
             sub_agents_earnings_withdrawable_coins = sub_agents_earnings_withdrawable_coins + $2,
             host_earnings_coins = host_earnings_coins + $3,
             host_earnings_withdrawable_coins = host_earnings_withdrawable_coins + $3,
             updated_at = NOW()
         WHERE uid = $4 RETURNING *`,
        [restore, backToSubAgents, backToHost, uid]
      );
      // The request row carries the uid, so the wallet exists; a missing one is a broken account, not
      // a crash inside the mapper. Refuse it plainly instead.
      if (wUpd.rowCount === 0) {
        throw new CallEngineError('WALLET_NOT_FOUND', 'محفظة الحساب غير موجودة', 404);
      }
      const wAfter = this._mapWallet(wUpd.rows[0]);

      if (backToSubAgents > 0) {
        await c.query(
          `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
           VALUES ($1,$2,'WITHDRAWAL_REFUND','AGENCY_EARNINGS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
          [crypto.randomUUID(), uid, backToSubAgents, wAfter.subAgentsEarningsCoins, `payout_cancel_ag_${requestId}`, requestId, `إلغاء طلب سحب من صاحبه: عودة أرباح الوكالة (+${backToSubAgents} نقطة)`, JSON.stringify({ withdrawableCoins: backToSubAgents }),
            this.now()
          ]
        );
      }
      if (backToHost > 0) {
        await c.query(
          `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
           VALUES ($1,$2,'WITHDRAWAL_REFUND','HOST_EARNINGS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
          [crypto.randomUUID(), uid, backToHost, wAfter.hostEarningsCoins, `payout_cancel_host_${requestId}`, requestId, `إلغاء طلب سحب من صاحبه: عودة أرباح المضيف (+${backToHost} نقطة)`, JSON.stringify({ withdrawableCoins: backToHost }),
            this.now()
          ]
        );
      }

      const upd = await c.query(
        `UPDATE payout_requests SET status = 'CANCELLED', cancelled_at = NOW() WHERE id = $1 RETURNING *`,
        [requestId]
      );
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'PAYOUT_CANCELLED',$2,$3)`,
        [uid, String(requestId), JSON.stringify({ uid, amountCoins: restore })]
      );

      upd.rows[0].display_name = reqRow.display_name ?? '';
      return { request: this._mapPayoutRequest(upd.rows[0]), wallet: wAfter };
    });
  }

  async setUserStatus({ reviewerUid, targetUid, status, reason = '' }) {
    return this._withTx(async (c) => {
      const normalized = String(status || '').trim().toUpperCase();
      if (!VALID_USER_STATUSES.has(normalized)) {
        throw new CallEngineError('INVALID_STATUS', 'الحالة يجب أن تكون ACTIVE أو SUSPENDED أو BANNED', 400);
      }
      return this._applyUserStatusTx(c, { reviewerUid, targetUid, status: normalized, reason });
    });
  }

  /**
   * Postgres twin of `_applyUserStatusSync`: the one place a status changes, the moderation report
   * path included, with the same guard from adminAuthority.js.
   */
  async _applyUserStatusTx(c, { reviewerUid, targetUid, status, reason = '' }) {
    {
      const { user } = await this._ensureUserTx(c, { uid: targetUid });
      // Same rule as the memory store: the reviewer is read, and only a named system actor - which
      // has no account by design - is answered without a row.
      const reviewer = isSystemReviewer(reviewerUid)
        ? { uid: String(reviewerUid).trim(), adminRole: 'NONE' }
        : this._mapUser(await requireUserRowTx(c, reviewerUid));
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
      const nextReason = normalized === 'ACTIVE' ? null : (String(reason || '').trim() || 'إجراء إداري');

      const res = await c.query(
        `UPDATE users
         SET status = $1,
             status_reason = $2,
             status_updated_at = $3,
             status_updated_by = $4,
             updated_at = NOW()
         WHERE uid = $5
         RETURNING *`,
        [normalized, nextReason, nowMs, reviewerUid, targetUid]
      );
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'USER_STATUS_UPDATED',$2,$3)`,
        [reviewerUid, targetUid, JSON.stringify({
          previousStatus: prevStatus,
          status: normalized,
          reason: nextReason,
          // Same mark as the memory store: an automatic ban says so in the row itself.
          ...(isSystemReviewer(reviewerUid) ? { actorKind: 'SYSTEM' } : {})
        })]
      );
      return { user: this._mapUser(res.rows[0]) };
    }
  }

  async listHostApplications(status = 'PENDING', { limit = ADMIN_PAGE_DEFAULT, cursor = null } = {}) {
    const target = String(status || 'PENDING').toUpperCase();
    const params = [];
    const where = ['deleted_at IS NULL'];
    if (target === 'ALL') {
      where.push("host_status <> 'NONE'");
    } else {
      params.push(target);
      where.push(`host_status = $${params.length}`);
    }
    if (cursor) {
      params.push(new Date(cursor.ts).toISOString());
      const tsIdx = params.length;
      params.push(String(cursor.id));
      where.push(`(updated_at, uid) < ($${tsIdx}::timestamptz, $${params.length})`);
    }
    params.push(Math.max(1, Math.min(200, Number(limit) || ADMIN_PAGE_DEFAULT)));
    const res = await this.pool.query(
      `SELECT * FROM users WHERE ${where.join(' AND ')} ORDER BY updated_at DESC, uid DESC LIMIT $${params.length}`,
      params
    );
    return res.rows.map((r) => this._mapUser(r));
  }

  async reviewHostApplication({ reviewerUid, targetUid, decision, hostCommissionPercent = null, reason = null }) {
    return this._withTx(async (c) => {
      const normalized = String(decision || '').trim().toUpperCase();
      if (normalized !== 'APPROVED' && normalized !== 'REJECTED') {
        throw new CallEngineError('INVALID_DECISION', 'القرار يجب أن يكون APPROVED أو REJECTED', 400);
      }
      const { user } = await this._ensureUserTx(c, { uid: targetUid });
      if (hostCommissionPercent !== null && hostCommissionPercent !== undefined) {
        const hostCommissionConfig = await this._getEconomyConfigTx(c);
        validateCommissionPair(hostCommissionPercent, user.agentCommissionPercent, hostCommissionConfig.minPlatformPercent);
      }
      const nextIsHost = normalized === 'APPROVED';
      const res = await c.query(
        `UPDATE users
         SET is_host = $1,
             host_status = $2,
             host_commission_percent = COALESCE($3, host_commission_percent),
             updated_at = NOW()
         WHERE uid = $4
         RETURNING *`,
        [nextIsHost, normalized, hostCommissionPercent ?? null, targetUid]
      );
      const updatedUser = this._mapUser(res.rows[0]);
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'REVIEW_HOST_APPLICATION',$2,$3)`,
        [
          reviewerUid,
          targetUid,
          JSON.stringify({
            decision: normalized,
            hostCommissionPercent: updatedUser.hostCommissionPercent,
            agencyName: updatedUser.agencyName,
            reason: reason || null
          })
        ]
      );
      return { user: updatedUser };
    });
  }

  /**
   * Postgres twin of `adoptConfiguredAdminRole`: one conditional UPDATE, so a role that already
   * exists is never replaced by configuration, and the audit row names the source.
   */
  async adoptConfiguredAdminRole({ uid, adminRole, source = 'ADMIN_ROLE_MAP' }) {
    const normalized = resolveAdminRoleSync(adminRole);
    if (normalized === 'NONE') return { adopted: false, user: null };
    return this._withTx(async (c) => {
      const { user: ensured } = await this._ensureUserTx(c, { uid });
      // Same once-only rule as the memory twin, read from the audit trail inside the same tx.
      const prior = await c.query(
        `SELECT 1 FROM audit_logs WHERE action = 'ADMIN_ROLE_ADOPTED_FROM_CONFIGURATION' AND target_id = $1 LIMIT 1`,
        [uid]
      );
      if (Array.isArray(prior.rows) && prior.rows.length > 0) return { adopted: false, user: ensured };
      const res = await c.query(
        `UPDATE users SET admin_role = $2, is_admin = TRUE, updated_at = NOW()
         WHERE uid = $1 AND COALESCE(admin_role, 'NONE') = 'NONE' RETURNING *`,
        [uid, normalized]
      );
      const row = Array.isArray(res.rows) ? res.rows[0] : null;
      if (!row) {
        const current = await c.query(`SELECT * FROM users WHERE uid = $1`, [uid]);
        const existing = Array.isArray(current.rows) ? current.rows[0] : null;
        return { adopted: false, user: existing ? this._mapUser(existing) : null };
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details)
         VALUES ('system_role_bootstrap','ADMIN_ROLE_ADOPTED_FROM_CONFIGURATION',$1,$2)`,
        [uid, JSON.stringify({ role: normalized, source, note: 'configuration bootstrap, not a reviewer action' })]
      );
      return { adopted: true, user: this._mapUser(row) };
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
    return this._withTx(async (c) => {
      const isModifyingAdminPrivileges = typeof isAdmin === 'boolean' || adminRole !== undefined; if (isModifyingAdminPrivileges && String(targetUid).trim() !== PLATFORM_TREASURY_UID) await requireUserRowTx(c, targetUid); // unknown uid is a 404 here, never an account minted by the write below. Same single treasury exception as the memory store
      if (isModifyingAdminPrivileges && reviewerAdminRole !== 'SUPER_ADMIN') {
        throw new CallEngineError(
          'FORBIDDEN_SUPER_ADMIN_REQUIRED',
          'تعيين أو تعديل الأدوار الإدارية محصور بالمشرف الأعلى (SUPER_ADMIN) فقط.',
          403
        );
      }

      const { user } = await this._ensureUserTx(c, { uid: targetUid }); await c.query('SELECT pg_advisory_xact_lock(9102441)'); // admin last-holder guard; one key shared by both calls, and see the PR for why not FOR UPDATE
      // Same two refusals as the memory store, counted inside the transaction so two demotions
      // running at once cannot both see a second admin. The platform treasury is excluded: it is a
      // system row with no sign-in, so it can never be the admin that is left.
      const losesSuperAdmin = user.adminRole === 'SUPER_ADMIN'
        && ((adminRole !== undefined && String(adminRole).toUpperCase() !== 'SUPER_ADMIN') || isAdmin === false);
      if (losesSuperAdmin) {
        if (String(targetUid).trim() === String(reviewerUid).trim()) {
          throw new CallEngineError(
            'ADMIN_SELF_DEMOTION_REFUSED',
            'لا يمكنك إزالة صلاحية المشرف الأعلى عن حسابك: اطلب من مشرف أعلى آخر أن يغيّرها.',
            409
          );
        }
        const others = await c.query(
          `SELECT count(*)::int AS n FROM users WHERE admin_role = 'SUPER_ADMIN' AND uid <> $1 AND uid <> $2`,
          [String(targetUid).trim(), PLATFORM_TREASURY_UID]
        );
        if (Number(others.rows[0].n) === 0) {
          throw new CallEngineError(
            'LAST_ADMIN_REFUSED',
            'لا يمكن إزالة صلاحية المشرف الأعلى عن آخر حساب يحملها: عيّن مشرفًا أعلى آخر أولًا.',
            409
          );
        }
      }
      // Same rule as the memory store: the target has to be inside the reviewer's own agency before
      // its contract terms - a commission, a host approval, an agency name - can be written.
      const isOwnershipSensitive = agentCommissionPercent !== undefined || hostCommissionPercent !== undefined
        || primaryCutPercent !== undefined || typeof isHost === 'boolean' || agencyName !== undefined;
      if (isOwnershipSensitive && reviewerAdminRole !== 'SUPER_ADMIN') {
        // Read, never create: an unknown reviewer is not a scope problem, and the ensure here
        // answered FORBIDDEN_AGENCY_SCOPE for a uid that has no row at all. Same lookup and same
        // code as the memory store.
        const reviewer = this._mapUser(await requireUserRowTx(c, reviewerUid));
        if (!reviewer.agencyId || !user.agencyId || reviewer.agencyId !== user.agencyId) {
          throw new CallEngineError(
            'FORBIDDEN_AGENCY_SCOPE',
            'لا يمكن تعديل شروط وكالة أخرى: الحساب المستهدف ليس داخل وكالتك.',
            403,
            { reviewerAgencyId: reviewer.agencyId || null, targetAgencyId: user.agencyId || null }
          );
        }
      }
      if (agentCommissionPercent !== undefined || hostCommissionPercent !== undefined) {
        const nextHost = hostCommissionPercent !== undefined ? hostCommissionPercent : user.hostCommissionPercent;
        const nextAgent = agentCommissionPercent !== undefined ? agentCommissionPercent : user.agentCommissionPercent;
        const commissionConfig = await this._getEconomyConfigTx(c);
        validateCommissionPair(nextHost, nextAgent, commissionConfig.minPlatformPercent);
      }
      // Moments one and two of the ceiling, same rule and same codes as the memory store: the pair
      // check compares two rates on one account, while the split compares this account's rate with a
      // different account's, so a rate that passes there can still be clipped when a gift is paid.
      if (resolveAgenciesEnabled(this.env)) {
        const ceilingConfig = await this._getEconomyConfigTx(c);
        if (agentCommissionPercent !== undefined) {
          // The whole subtree, not the direct children: a primary works through secondaries, and a
          // direct-children scan would read no hosts and then let it set any rate it liked. One
          // function answers it, shared with the invite paths.
          const { maxHostRate, ceiling } = await this._agentRateCeilingForPrimaryTx(c, targetUid, ceilingConfig);
          if (Number(agentCommissionPercent) > ceiling) {
            throw new CallEngineError('AGENT_RATE_EXCEEDS_HOST_CEILING',
              `نسبة الوكيل ${agentCommissionPercent}% تتجاوز الحد ${ceiling}% لمضيف بنسبة ${maxHostRate}%، فتُقتطع بلا إشعار.`,
              409, { agentCommissionPercent: Number(agentCommissionPercent), maxHostRate, ceiling });
          }
        }
        if (hostCommissionPercent !== undefined) {
          const hm = await c.query(`SELECT parent_agent_uid FROM agency_memberships WHERE uid = $1`, [targetUid]);
          const agentUid = hm.rows[0]?.parent_agent_uid || null;
          if (agentUid) {
            const agentRate = await this._liveAgentRateTx(c, agentUid);
            const ceiling = 100 - normalizeMinPlatformPercent(ceilingConfig.minPlatformPercent) - agentRate;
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

      let nextIsAdmin = null;
      let nextAdminRole = null;
      if (adminRole !== undefined) {
        const upperRole = String(adminRole || 'NONE').trim().toUpperCase();
        if (!VALID_ADMIN_ROLES.has(upperRole)) {
          throw new CallEngineError('INVALID_ADMIN_ROLE', 'الدور الإداري غير معروف', 400);
        }
        nextAdminRole = upperRole;
        nextIsAdmin = upperRole !== 'NONE';
      } else if (typeof isAdmin === 'boolean') {
        // Same rule as the memory store: the boolean can take a role away, it cannot grant one.
        if (isAdmin && (!user.adminRole || user.adminRole === 'NONE')) {
          throw new CallEngineError('INVALID_ADMIN_ROLE', 'منح صلاحية إدارية يتطلب دوراً محدداً', 400);
        }
        nextIsAdmin = isAdmin;
        nextAdminRole = isAdmin ? user.adminRole : 'NONE';
      }

      const nextIsAgent = typeof isAgent === 'boolean' ? isAgent : user.isAgent;
      const resolvedAgencyId = nextIsAgent && !user.agencyId
        ? `ag_${targetUid.slice(0, 8)}`
        : user.agencyId;
      let resolvedAgencyName = agencyName !== undefined ? String(agencyName).trim() : null;
      if (nextIsAgent && !user.agencyId && !resolvedAgencyName) {
        resolvedAgencyName = user.agencyName || `وكالة ${user.displayName}`;
      }

      const res = await c.query(
        `UPDATE users SET
           is_agent = COALESCE($1, is_agent),
           is_host = COALESCE($2, is_host),
           host_status = CASE WHEN $2 = TRUE THEN 'APPROVED' WHEN $2 = FALSE THEN 'NONE' ELSE host_status END,
           is_admin = COALESCE($3, is_admin),
           admin_role = COALESCE($9, admin_role), admin_permissions = CASE WHEN COALESCE($9, admin_role) IS DISTINCT FROM admin_role THEN NULL ELSE admin_permissions END, -- $9 is the NEW role and NULL means "leave the role alone", so a null $9 must not clear the list
           agent_commission_percent = COALESCE($4, agent_commission_percent),
           primary_cut_percent = COALESCE($10, primary_cut_percent),
           host_commission_percent = COALESCE($5, host_commission_percent),
           agency_id = CASE WHEN $6 <> '' THEN $6 ELSE agency_id END,
           agency_name = COALESCE($8, agency_name),
           updated_at = NOW()
         WHERE uid = $7 RETURNING *`,
        [
          typeof isAgent === 'boolean' ? isAgent : null,
          typeof isHost === 'boolean' ? isHost : null,
          nextIsAdmin,
          agentCommissionPercent ?? null,
          hostCommissionPercent ?? null,
          resolvedAgencyId,
          targetUid,
          resolvedAgencyName,
          nextAdminRole,
          nextPrimaryCut
        ]
      );
      const updatedUser = this._mapUser(res.rows[0]);
      if (updatedUser.isAgent && resolvedAgencyId) {
        await c.query(
          `INSERT INTO agencies (id, owner_uid, name, country, commission_percent)
           VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (id) DO UPDATE SET commission_percent=EXCLUDED.commission_percent, name=CASE WHEN $3 <> '' THEN $3 ELSE agencies.name END`,
          [resolvedAgencyId, targetUid, updatedUser.agencyName || `وكالة ${updatedUser.displayName}`, updatedUser.country || '', updatedUser.agentCommissionPercent]
        );
      }
      // The agent's own row, so their referral code resolves the way a sub-agent's does. No parent:
      // the row is theirs. An existing row is left alone (a sub-agent promoted to agent keeps the
      // row they were recruited on and its parent).
      if (updatedUser.isAgent) {
        await c.query(
          `INSERT INTO agency_memberships (uid, agency_id, role, parent_agent_uid, commission_percent)
           VALUES ($1, $2, 'AGENT', NULL, $3)
           ON CONFLICT (uid) DO NOTHING`,
          [targetUid, resolvedAgencyId || `ag_${targetUid}`, updatedUser.agentCommissionPercent ?? null]
        );
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'ADMIN_UPDATE_USER_ROLES',$2,$3)`,
        [
          reviewerUid,
          targetUid,
          JSON.stringify({
            previous: roleAuditSnapshot(user), isAgent: updatedUser.isAgent,
            isHost: updatedUser.isHost,
            isAdmin: updatedUser.isAdmin,
            adminRole: updatedUser.adminRole,
            agentCommissionPercent: updatedUser.agentCommissionPercent,
            hostCommissionPercent: updatedUser.hostCommissionPercent,
            agencyName: updatedUser.agencyName
          })
        ]
      );
      return updatedUser;
    });
  }

  async getAgencyDashboard(uid) {
    return this._withTx(async (c) => {
      const { user, wallet } = await this._ensureUserTx(c, { uid });
      const subs = await c.query(
        `SELECT m.*, u.display_name, u.country FROM agency_memberships m LEFT JOIN users u ON u.uid = m.uid WHERE m.parent_agent_uid = $1 AND (m.role IS NULL OR m.role NOT IN ('HOST','AGENT'))`,
        [uid]
      );
      const payouts = await c.query(
        `SELECT p.*, u.deleted_at FROM payout_requests p LEFT JOIN users u ON u.uid = p.uid
          WHERE p.uid = $1 ORDER BY p.created_at DESC LIMIT 50`,
        [uid]
      );
      const figures = await c.query(
        `WITH attributed AS (
           SELECT m.parent_agent_uid AS sub_agent_uid, m.uid
             FROM agency_memberships m WHERE m.parent_agent_uid = ANY($1::text[])
         ),
         month_revenue AS (
           SELECT a.sub_agent_uid, COALESCE(SUM(l.delta), 0)::bigint AS revenue
           FROM attributed a
           JOIN ledger_entries l ON l.uid = a.uid
           WHERE l.delta > 0 AND l.bucket IN ('HOST_EARNINGS','AGENCY_EARNINGS')
             AND l.entry_type <> 'WITHDRAWAL_REFUND'
             AND l.created_at >= (date_trunc('month', to_timestamp($2::double precision/1000) AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
           GROUP BY a.sub_agent_uid
         ),
         month_commission AS (
           SELECT l.uid AS sub_agent_uid, COALESCE(SUM(l.delta), 0)::bigint AS credited,
                  COUNT(*)::int AS entries
           FROM ledger_entries l
           WHERE l.entry_type = 'AGENT_COMMISSION' AND l.uid = ANY($1::text[])
             AND l.created_at >= (date_trunc('month', to_timestamp($2::double precision/1000) AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
           GROUP BY l.uid
         )
         SELECT s.uid AS sub_agent_uid, h.hosts_count,
                COALESCE(m.revenue, 0)::bigint AS revenue,
                COALESCE(k.credited, 0)::bigint AS credited,
                COALESCE(k.entries, 0)::int AS commission_entries
         FROM unnest($1::text[]) AS s(uid)
         LEFT JOIN (
           SELECT a.sub_agent_uid, COUNT(DISTINCT a.uid)::int AS hosts_count
             FROM attributed a GROUP BY a.sub_agent_uid
         ) h ON h.sub_agent_uid = s.uid
         LEFT JOIN month_revenue m ON m.sub_agent_uid = s.uid
         LEFT JOIN month_commission k ON k.sub_agent_uid = s.uid`,
        // The caller is in the list on purpose: its own attributed hosts are the figures the card
        // list cannot show, and one query answers both.
        [[...subs.rows.map((r) => r.uid), uid], this.now()]
      );
      const bySubAgent = new Map(figures.rows.map((r) => [r.sub_agent_uid, r]));
      // A membership row with no rate has no commission figure: 0 would be a number somebody could
      // act on, and this one was never computed.
      const rateOf = (row) => {
        const raw = row.commission_percent;
        if (raw === null || raw === undefined || raw === '') return null;
        const n = Number(raw);
        return Number.isFinite(n) ? n : null;
      };
      // Same rule as the memory twin: with the flag on and a primary above this agent, the split
      // pays the primary's live rate, so the card reports that number and not the frozen row.
      const liveRates = new Map();
      if (resolveAgenciesEnabled(this.env)) {
        for (const r of subs.rows) {
          if (r.parent_agent_uid) liveRates.set(r.uid, await this._liveAgentRateTx(c, r.uid));
        }
      }
      return {
        user,
        wallet,
        subAgents: subs.rows.map((r) => {
          const f = bySubAgent.get(r.uid);
          // A sub-agent with no attributed host has no revenue base: 0 would read as "computed, and
          // it is zero". The commission is a different question and is answered from the ledger
          // whatever the roster says - see the memory twin for why.
          const hasHosts = Boolean(f) && f.hosts_count !== null && f.hosts_count !== undefined;
          return {
            id: r.uid,
            uid: r.uid,
            name: r.display_name || r.uid,
            country: r.country || '',
            agencyId: r.agency_id,
            parentAgentUid: r.parent_agent_uid,
            commissionPercent: liveRates.has(r.uid) ? liveRates.get(r.uid) : rateOf(r),
            hostsCount: hasHosts ? Number(f.hosts_count) : null,
            monthlyRevenueCoins: hasHosts ? Number(f.revenue || 0) : null,
            agentCommissionEarned: Number(f?.commission_entries || 0) > 0 ? Number(f.credited || 0) : null,
            // A row this server minted is an attribution record with no account behind it, and the
            // card says so: nothing on the screen may offer to sign in, notify or pay it.
            legacyMinted: isLegacyMintedUid(r.uid),
            status: 'نشط'
          };
        }),
        // The hosts this account recruited itself: the same figures, for the same reason as the
        // memory twin.
        ownHosts: (() => {
          const f = bySubAgent.get(uid);
          const hasHosts = Boolean(f) && f.hosts_count !== null && f.hosts_count !== undefined;
          return {
            hostsCount: hasHosts ? Number(f.hosts_count) : null,
            monthlyRevenueCoins: hasHosts ? Number(f.revenue || 0) : null,
            agentCommissionEarned: Number(f?.commission_entries || 0) > 0 ? Number(f.credited || 0) : null
          };
        })(),
        // The offers still standing, so the primary's screen shows what it is waiting on without a
        // second request. Expiry is applied on this read too, on the rows it notices are past it.
        invites: await (async () => {
          const rows = await c.query(
            `SELECT * FROM agency_invites WHERE inviter_uid = $1 ORDER BY created_at DESC`,
            [uid]
          );
          const invites = [];
          for (const row of rows.rows) {
            invites.push(publicAgencyInvite(await this._expireInviteIfStaleTx(c, this._mapAgencyInviteRow(row))));
          }
          return invites;
        })(),
        payouts: payouts.rows.map((r) => this._mapPayoutRequest(r))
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
   * rows it writes carry the legacy marker, so nothing downstream treats one as an account.
   *
   * Every new sub-agent comes from `createSubAgentInvite` + `acceptSubAgentInvite`.
   */
  async recruitSubAgent({ agentUid, subAgentName, country = '', subAgentUid = null }) {
    return this._withTx(async (c) => {
      const { user } = await this._ensureUserTx(c, { uid: agentUid });
      if (!user.isAgent && resolveAdminRoleSync(user.adminRole) === 'NONE') {
        throw new CallEngineError('AGENT_REQUIRED', 'هذه الميزة مخصصة للوكلاء المعتمدين فقط', 403);
      }
      if (!subAgentName || !String(subAgentName).trim()) {
        throw new CallEngineError('INVALID_NAME', 'اسم الوكيل الفرعي مطلوب', 400);
      }
      const agencyId = user.agencyId || `ag_${agentUid.slice(0, 8)}`;
      await c.query(
        `INSERT INTO agencies (id, owner_uid, name, country, commission_percent)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING`,
        [agencyId, agentUid, `وكالة ${user.displayName}`, user.country || '', user.agentCommissionPercent || 20]
      );
      const targetUid = subAgentUid || `sub_${crypto.randomUUID().slice(0, 10)}`;
      // A sub-agent is an identity this agency creates. Naming an existing account would adopt that
      // person: the old INSERT ... ON CONFLICT DO UPDATE renamed their profile, and the membership
      // upsert moved them under this agency. Both are refused now, and the INSERTs below cannot
      // update an existing row even if two requests race past this check.
      if (subAgentUid) {
        const existingUser = await c.query(`SELECT 1 FROM users WHERE uid = $1`, [targetUid]);
        const existingMembership = await c.query(`SELECT 1 FROM agency_memberships WHERE uid = $1`, [targetUid]);
        if (existingUser.rowCount > 0 || existingMembership.rowCount > 0) {
          throw new CallEngineError('SUB_AGENT_UID_TAKEN', 'هذا المعرف يخص حساباً قائماً ولا يمكن توظيفه كوكيل فرعي', 409);
        }
      }
      const insertedUser = await c.query(
        `INSERT INTO users (uid, display_name, country, referral_code)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (uid) DO NOTHING`,
        [targetUid, String(subAgentName).trim(), String(country || '').trim(), generateReferralCode(targetUid)]
      );
      if (!insertedUser.rowCount) {
        throw new CallEngineError('SUB_AGENT_UID_TAKEN', 'هذا المعرف يخص حساباً قائماً ولا يمكن توظيفه كوكيل فرعي', 409);
      }
      const insertedMembership = await c.query(
        `INSERT INTO agency_memberships (uid, agency_id, role, parent_agent_uid, commission_percent)
         VALUES ($1,$2,'SUB_AGENT',$3,$4)
         ON CONFLICT (uid) DO NOTHING`,
        [targetUid, agencyId, agentUid, user.agentCommissionPercent || 20]
      );
      if (!insertedMembership.rowCount) {
        throw new CallEngineError('SUB_AGENT_UID_TAKEN', 'هذا المعرف يخص حساباً قائماً ولا يمكن توظيفه كوكيل فرعي', 409);
      }
      const countRes = await c.query(`SELECT COUNT(*)::int AS cnt FROM agency_memberships WHERE parent_agent_uid=$1 AND (role IS NULL OR role NOT IN ('HOST','AGENT'))`, [agentUid]);
      return {
        membership: {
          id: targetUid,
          uid: targetUid,
          name: String(subAgentName).trim(),
          country: String(country || '').trim(),
          agencyId,
          parentAgentUid: agentUid,
          commissionPercent: user.agentCommissionPercent || 20,
          hostsCount: null,
          monthlyRevenueCoins: null,
          agentCommissionEarned: null,
          status: 'قيد التفعيل'
        },
        subAgentsCount: countRes.rows[0].cnt
      };
    });
  }


  /** The Postgres twin of the memory store's `setSubAgentCommission`. */
  async setSubAgentCommission({ actorUid, subAgentUid, commissionPercent, isAdmin = false }) {
    return this._withTx(async (c) => {
      // FOR UPDATE: two rate changes landing together must not both read the same previous value,
      // which would record a `from` that was never true and lose one of the changes.
      const m = await c.query(`SELECT uid, agency_id, parent_agent_uid, commission_percent, role FROM agency_memberships WHERE uid = $1 FOR UPDATE`, [subAgentUid]);
      if (m.rowCount === 0) {
        throw new CallEngineError('SUB_AGENT_NOT_FOUND', 'الوكيل الفرعي غير موجود', 404);
      }
      if (!isAdmin && m.rows[0].parent_agent_uid !== actorUid) {
        throw new CallEngineError('NOT_AGENCY_OWNER', 'تعديل نسبة الوكيل متاح لمالك الوكالة أو الإدارة فقط', 403);
      }
      const rate = Number(commissionPercent);
      // Whole percentages: the admin control is a slider in whole points, and a fractional rate
      // would not survive the client's integer field on the way back.
      if (!Number.isFinite(rate) || !Number.isInteger(rate) || rate < 0 || rate > 100) {
        throw new CallEngineError('INVALID_COMMISSION_RATE', 'نسبة العمولة يجب أن تكون رقماً بين 0 و100', 400);
      }
      const raw = m.rows[0].commission_percent;
      const previous = raw === null || raw === undefined ? null : Number(raw);
      await c.query(`UPDATE agency_memberships SET commission_percent = $1 WHERE uid = $2`, [rate, subAgentUid]);
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'SUB_AGENT_COMMISSION_CHANGED',$2,$3)`,
        [actorUid, subAgentUid, JSON.stringify({ from: previous, to: rate, agencyId: m.rows[0].agency_id || null, ownerUid: m.rows[0].parent_agent_uid || null })]
      );
      return { membership: { id: subAgentUid, uid: subAgentUid, commissionPercent: rate }, previousCommissionPercent: previous };
    });
  }

  // -------------------------------------------------------------------------------------------
  // Agency invites (migration 051)
  //
  // The shape is the same in both stores: an offer row with a state, decided by the invitee in an
  // account they can sign in to, and a membership written at accept time. Nothing here mints a uid.
  // -------------------------------------------------------------------------------------------

  /** Every open invite this account holds that is past its expiry becomes EXPIRED, in one statement. */
  async _expireStaleInvitesTx(c, inviterUid) {
    await c.query(
      `UPDATE agency_invites SET state = 'EXPIRED', decided_at = NOW()
        WHERE inviter_uid = $1 AND state = 'PENDING' AND expires_at <= to_timestamp($2::double precision/1000)`,
      [inviterUid, this.now()]
    );
  }

  /**
   * Offer a real account a place under this agency. No uid is created, and no user row: the person is
   * not a user yet, and the only thing stored about them is the contact the offer has to reach.
   */
  async createSubAgentInvite({ agentUid, inviteePhone = '', inviteeEmail = '', commissionPercent = null }) {
    return this._withTx(async (c) => {
      const { user } = await this._ensureUserTx(c, { uid: agentUid });
      if (!user.isAgent && resolveAdminRoleSync(user.adminRole) === 'NONE') {
        throw new CallEngineError('AGENT_REQUIRED', 'هذه الميزة مخصصة للوكلاء المعتمدين فقط', 403);
      }
      const contact = normalizeInviteContact({ inviteePhone, inviteeEmail });
      const rate = normalizeInviteRate(
        commissionPercent === null || commissionPercent === undefined ? user.agentCommissionPercent : commissionPercent
      );
      // The rate is a money term of this agency's book, so the ceiling is this agency's, checked where
      // the offer is made rather than discovered at accept time.
      const { maxHostRate, ceiling } = await this._agentRateCeilingForPrimaryTx(c, agentUid);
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
      // The stale ones are closed first, so the duplicate check below reads the state the inviter's
      // screen will show rather than a PENDING row that is already past its date.
      await this._expireStaleInvitesTx(c, agentUid);
      const open = await c.query(
        `SELECT invitee_phone, invitee_email FROM agency_invites WHERE inviter_uid = $1 AND state = 'PENDING'`,
        [agentUid]
      );
      const duplicate = open.rows.some((r) =>
        (contact.phone && r.invitee_phone === contact.phone)
        || (contact.email && String(r.invitee_email || '').toLowerCase() === contact.email));
      if (duplicate) {
        throw new CallEngineError('SUB_AGENT_INVITE_DUPLICATE', 'هناك دعوة معلّقة لهذا الشخص بالفعل', 409);
      }
      if (open.rowCount >= MAX_OPEN_AGENCY_INVITES) {
        throw new CallEngineError('SUB_AGENT_INVITE_LIMIT',
          `لا يمكن أن يكون لديك أكثر من ${MAX_OPEN_AGENCY_INVITES} دعوة معلّقة في وقت واحد`, 429,
          { limit: MAX_OPEN_AGENCY_INVITES });
      }
      const agencyId = user.agencyId || `ag_${agentUid.slice(0, 8)}`;
      // The agency row the membership will point at exists before the offer does, so accepting it
      // cannot fail on a missing agency.
      await c.query(
        `INSERT INTO agencies (id, owner_uid, name, country, commission_percent)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING`,
        [agencyId, agentUid, user.agencyName || `وكالة ${user.displayName}`, user.country || '', user.agentCommissionPercent || 20]
      );
      const id = `agin_${crypto.randomUUID()}`;
      const expiresAtMs = this.now() + resolveAgencyInviteTtlMs(this.env);
      let inserted;
      try {
        inserted = await c.query(
          `INSERT INTO agency_invites
             (id, agency_id, inviter_uid, invitee_phone, invitee_email, commission_percent, state, created_at, expires_at)
           VALUES ($1,$2,$3,$4,$5,$6,'PENDING', NOW(), to_timestamp($7::double precision/1000))
           RETURNING *`,
          [id, agencyId, agentUid, contact.phone, contact.email, rate, expiresAtMs]
        );
      } catch (err) {
        // The partial unique index is what holds when two creates race past the duplicate read above.
        if (err && err.code === '23505') {
          throw new CallEngineError('SUB_AGENT_INVITE_DUPLICATE', 'هناك دعوة معلّقة لهذا الشخص بالفعل', 409);
        }
        throw err;
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'SUB_AGENT_INVITED',$2,$3)`,
        // The contact is not copied into the audit row: it is the one piece of somebody else's
        // personal data this flow holds, and a second copy in a log is a second place to delete it.
        [agentUid, id, JSON.stringify({ agencyId, commissionPercent: rate, expiresAtMs })]
      );
      return {
        invite: publicAgencyInvite(this._mapAgencyInviteRow(inserted.rows[0])),
        openInvitesCount: open.rowCount + 1
      };
    });
  }

  /** The invites this account has sent, newest first. The primary's view of their pending offers. */
  async listSubAgentInvites({ agentUid }) {
    return this._withTx(async (c) => {
      await this._expireStaleInvitesTx(c, agentUid);
      const rows = await c.query(
        `SELECT * FROM agency_invites WHERE inviter_uid = $1 ORDER BY created_at DESC`,
        [agentUid]
      );
      const invites = rows.rows.map((r) => publicAgencyInvite(this._mapAgencyInviteRow(r)));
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
    return this._withTx(async (c) => {
      const row = await c.query(
        `SELECT phone_number, phone_verified, email, email_verified, deleted_at FROM users WHERE uid = $1`,
        [uid]
      );
      if (row.rowCount === 0 || row.rows[0].deleted_at) return { invites: [] };
      const ownPhone = row.rows[0].phone_verified ? normalizeInvitePhone(row.rows[0].phone_number) : '';
      const ownEmail = row.rows[0].email_verified ? normalizeInviteEmail(row.rows[0].email) : '';
      if (!ownPhone && !ownEmail) return { invites: [] };
      await c.query(
        `UPDATE agency_invites SET state = 'EXPIRED', decided_at = NOW()
          WHERE state = 'PENDING' AND expires_at <= to_timestamp($1::double precision/1000)
            AND (($2 <> '' AND invitee_phone = $2) OR ($3 <> '' AND invitee_email = $3))`,
        [this.now(), ownPhone, ownEmail]
      );
      const rows = await c.query(
        `SELECT i.*, a.name AS agency_name, u.display_name AS inviter_name
           FROM agency_invites i
           LEFT JOIN agencies a ON a.id = i.agency_id
           LEFT JOIN users u ON u.uid = i.inviter_uid
          WHERE i.state = 'PENDING'
            AND ((i.invitee_phone <> '' AND i.invitee_phone = $1) OR (i.invitee_email <> '' AND i.invitee_email = $2))
          ORDER BY i.created_at DESC`,
        [ownPhone, ownEmail]
      );
      return {
        invites: rows.rows.map((r) => ({
          ...publicAgencyInvite(this._mapAgencyInviteRow(r)),
          // Who is asking. The invitee has to be able to tell an agency they know from one they do
          // not before they bind their earnings to it.
          invitingAgencyName: r.agency_name || '',
          inviterName: r.inviter_name || ''
        }))
      };
    });
  }

  /**
   * The account that has proved it holds this contact, or null.
   *
   * The same answer the memory store gives, from one query: a uid, never a name. `regexp_replace`
   * mirrors `normalizeInvitePhone`, so a number stored as `0020...` and the same number stored as
   * `+20...` are the one number they are; only a verified contact matches, which is the rule the
   * accept route and the invitee's own list apply.
   */
  async findVerifiedAccountByContact({ phone = '', email = '' } = {}) {
    const targetPhone = normalizeInvitePhone(phone);
    const targetEmail = normalizeInviteEmail(email);
    if (!targetPhone && !targetEmail) return null;
    const digits = targetPhone.replace(/^\+/, '');
    return this._withTx(async (c) => {
      const rows = await c.query(
        `SELECT uid FROM users
          WHERE deleted_at IS NULL
            AND (
              ($1 <> '' AND phone_verified = true
                AND regexp_replace(regexp_replace(phone_number, '[^0-9]', '', 'g'), '^00', '') = $1)
              OR ($2 <> '' AND email_verified = true AND lower(email) = $2)
            )
          ORDER BY created_at ASC
          LIMIT 1`,
        [digits, targetEmail]
      );
      if (rows.rowCount === 0) return null;
      return { uid: rows.rows[0].uid };
    });
  }

  /**
   * Erase the contact on every invite that has stopped needing one.
   *
   * Expire first, then clear: an offer nobody answered past its expiry is a decided row, and the
   * window runs from the decision. `sha256` of the contact itself, so two offers to one person carry
   * the same digest - which is what makes it usable in a dispute and useless as a contact list.
   */
  async clearDecidedInviteContacts({ olderThanMs = 0 } = {}) {
    return this._withTx(async (c) => {
      await c.query(
        `UPDATE agency_invites SET state = 'EXPIRED', decided_at = NOW()
          WHERE state = 'PENDING' AND expires_at <= NOW()`
      );
      const res = await c.query(
        `UPDATE agency_invites
            SET invitee_contact_hash = encode(sha256(convert_to(
                  CASE WHEN invitee_phone <> '' THEN 'phone:' || invitee_phone
                       ELSE 'email:' || lower(invitee_email) END, 'UTF8')), 'hex'),
                invitee_phone = '',
                invitee_email = '',
                contact_cleared_at = NOW()
          WHERE state <> 'PENDING'
            AND contact_cleared_at IS NULL
            AND decided_at <= to_timestamp($1::double precision/1000)`,
        [Number(olderThanMs) || 0]
      );
      return { cleared: Number(res?.rowCount || 0) };
    });
  }

  /**
   * Accept an offer: this is the only place a sub-agent membership is written for a real account.
   *
   * The checks are the ones the offer cannot make for itself: that the account is the one the offer
   * was addressed to, that it is not already somebody's, that it is an adult (the same gate every
   * earning account passes), and that the rate offered is still inside this agency's ceiling.
   */
  async acceptSubAgentInvite({ inviteId, uid }) {
    await this._expireStaleInviteBeforeTx(inviteId);
    return this._withTx(async (c) => {
      // FOR UPDATE: two accepts of the same invite must not both read PENDING and both write a row.
      const found = await c.query(`SELECT * FROM agency_invites WHERE id = $1 FOR UPDATE`, [String(inviteId || '')]);
      if (found.rowCount === 0) {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_FOUND', 'الدعوة غير موجودة', 404);
      }
      const invite = this._mapAgencyInviteRow(found.rows[0]);
      await this._expireInviteIfStaleTx(c, invite);
      if (invite.state === 'EXPIRED') {
        throw new CallEngineError('SUB_AGENT_INVITE_EXPIRED', 'انتهت صلاحية هذه الدعوة، اطلب دعوة جديدة', 410,
          { expiresAtMs: invite.expiresAtMs });
      }
      if (invite.state !== 'PENDING') {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_PENDING', 'لم تعد هذه الدعوة قابلة للقبول', 409,
          { state: invite.state });
      }
      const user = this._mapUser(await requireUserRowTx(c, uid));
      // A minted uid is an attribution record, not an account: it cannot be the thing that accepts.
      // Checked before the age gate, because "this is not an account" is the true reason and an age
      // refusal would send the reader looking at the wrong thing.
      if (isLegacyMintedUid(uid)) {
        throw new CallEngineError('SUB_AGENT_LEGACY_NOT_AN_ACCOUNT',
          'هذا المعرّف سجل إسناد قديم ولا يمثل حساباً', 409);
      }
      // Anyone who earns passes this gate, and it is the predicate assertUserCanOperate applies - not a
      // second standard written for sub-agents.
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
      const existing = await c.query(
        `SELECT uid, parent_agent_uid, role FROM agency_memberships WHERE uid = $1`,
        [uid]
      );
      if (existing.rowCount > 0) {
        const row = existing.rows[0];
        if (row.parent_agent_uid) {
          throw new CallEngineError('SUB_AGENT_ALREADY_PARENTED',
            'هذا الحساب تابع لوكيل بالفعل، ولا يمكن نقله بدعوة', 409,
            { parentAgentUid: row.parent_agent_uid });
        }
        throw new CallEngineError('SUB_AGENT_ALREADY_AN_AGENT',
          'هذا الحساب وكيل بنفسه، ولا يمكن أن يصبح وكيلاً فرعياً', 409, { role: row.role || null });
      }
      // The ceiling can move between the offer and the acceptance (a host rate changes, the platform
      // floor changes). Paying the offered rate would clip it silently, so the accept is refused
      // instead and the primary re-offers at a rate the split will actually pay.
      const { maxHostRate, ceiling } = await this._agentRateCeilingForPrimaryTx(c, invite.inviterUid);
      if (invite.commissionPercent > ceiling) {
        throw new CallEngineError('SUB_AGENT_INVITE_RATE_TOO_HIGH',
          `النسبة المعروضة ${invite.commissionPercent}% تجاوزت الحد ${ceiling}% لمضيف بنسبة ${maxHostRate}%`, 409,
          { commissionPercent: invite.commissionPercent, maxHostRate, ceiling });
      }
      const inviter = await c.query(
        `SELECT display_name, country, agency_name, agent_commission_percent FROM users WHERE uid = $1`,
        [invite.inviterUid]
      );
      const inviterRow = inviter.rows[0] || {};
      await c.query(
        `INSERT INTO agencies (id, owner_uid, name, country, commission_percent)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING`,
        [invite.agencyId, invite.inviterUid, inviterRow.agency_name || `وكالة ${inviterRow.display_name || ''}`,
          inviterRow.country || '', inviterRow.agent_commission_percent || 20]
      );
      const inserted = await c.query(
        `INSERT INTO agency_memberships (uid, agency_id, role, parent_agent_uid, commission_percent)
         VALUES ($1,$2,'SUB_AGENT',$3,$4)
         ON CONFLICT (uid) DO NOTHING`,
        [uid, invite.agencyId, invite.inviterUid, invite.commissionPercent]
      );
      if (!inserted.rowCount) {
        throw new CallEngineError('SUB_AGENT_ALREADY_PARENTED',
          'هذا الحساب تابع لوكيل بالفعل، ولا يمكن نقله بدعوة', 409);
      }
      const decided = await c.query(
        `UPDATE agency_invites SET state = 'ACCEPTED', decided_at = NOW(), accepted_uid = $2
          WHERE id = $1 AND state = 'PENDING' RETURNING *`,
        [invite.id, uid]
      );
      if (!decided.rowCount) {
        // Lost the race to another accept of the same invite; the membership above rolls back with it.
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_PENDING', 'لم تعد هذه الدعوة قابلة للقبول', 409,
          { state: 'DECIDED' });
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'SUB_AGENT_INVITE_ACCEPTED',$2,$3)`,
        [uid, invite.id, JSON.stringify({ inviterUid: invite.inviterUid, agencyId: invite.agencyId, commissionPercent: invite.commissionPercent })]
      );
      return {
        invite: publicAgencyInvite(this._mapAgencyInviteRow(decided.rows[0])),
        membership: {
          id: uid,
          uid,
          name: user.displayName || '',
          country: user.country || '',
          agencyId: invite.agencyId,
          parentAgentUid: invite.inviterUid,
          commissionPercent: invite.commissionPercent,
          hostsCount: null,
          monthlyRevenueCoins: null,
          agentCommissionEarned: null,
          legacyMinted: false,
          status: 'نشط'
        }
      };
    });
  }

  /** Refuse an offer. Only the account it was addressed to may, and only while it stands. */
  async declineSubAgentInvite({ inviteId, uid }) {
    await this._expireStaleInviteBeforeTx(inviteId);
    return this._withTx(async (c) => {
      const found = await c.query(`SELECT * FROM agency_invites WHERE id = $1 FOR UPDATE`, [String(inviteId || '')]);
      if (found.rowCount === 0) {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_FOUND', 'الدعوة غير موجودة', 404);
      }
      const invite = this._mapAgencyInviteRow(found.rows[0]);
      await this._expireInviteIfStaleTx(c, invite);
      if (invite.state === 'EXPIRED') {
        throw new CallEngineError('SUB_AGENT_INVITE_EXPIRED', 'انتهت صلاحية هذه الدعوة', 410);
      }
      if (invite.state !== 'PENDING') {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_PENDING', 'لم تعد هذه الدعوة قابلة للرفض', 409,
          { state: invite.state });
      }
      const user = this._mapUser(await requireUserRowTx(c, uid));
      const ownPhone = user.phoneVerified ? normalizeInvitePhone(user.phoneNumber) : '';
      const ownEmail = user.emailVerified ? normalizeInviteEmail(user.email) : '';
      const addressed = (invite.inviteePhone && invite.inviteePhone === ownPhone)
        || (invite.inviteeEmail && invite.inviteeEmail === ownEmail);
      if (!addressed) {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_ADDRESSED', 'هذه الدعوة ليست لحسابك', 403);
      }
      const decided = await c.query(
        `UPDATE agency_invites SET state = 'DECLINED', decided_at = NOW()
          WHERE id = $1 AND state = 'PENDING' RETURNING *`,
        [invite.id]
      );
      if (!decided.rowCount) {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_PENDING', 'لم تعد هذه الدعوة قابلة للرفض', 409,
          { state: 'DECIDED' });
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'SUB_AGENT_INVITE_DECLINED',$2,$3)`,
        [uid, invite.id, JSON.stringify({ inviterUid: invite.inviterUid })]
      );
      return { invite: publicAgencyInvite(this._mapAgencyInviteRow(decided.rows[0])) };
    });
  }

  /** Withdraw an offer. The agency that made it, or a platform admin. */
  async cancelSubAgentInvite({ inviteId, actorUid, isAdmin = false }) {
    await this._expireStaleInviteBeforeTx(inviteId);
    return this._withTx(async (c) => {
      const found = await c.query(`SELECT * FROM agency_invites WHERE id = $1 FOR UPDATE`, [String(inviteId || '')]);
      if (found.rowCount === 0) {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_FOUND', 'الدعوة غير موجودة', 404);
      }
      const invite = this._mapAgencyInviteRow(found.rows[0]);
      if (!isAdmin && invite.inviterUid !== actorUid) {
        throw new CallEngineError('NOT_AGENCY_OWNER', 'سحب الدعوة متاح للوكيل الذي أرسلها أو الإدارة فقط', 403);
      }
      await this._expireInviteIfStaleTx(c, invite);
      if (invite.state !== 'PENDING') {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_PENDING', 'لم تعد هذه الدعوة قابلة للسحب', 409,
          { state: invite.state });
      }
      const decided = await c.query(
        `UPDATE agency_invites SET state = 'CANCELLED', decided_at = NOW()
          WHERE id = $1 AND state = 'PENDING' RETURNING *`,
        [invite.id]
      );
      if (!decided.rowCount) {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_PENDING', 'لم تعد هذه الدعوة قابلة للسحب', 409,
          { state: 'DECIDED' });
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'SUB_AGENT_INVITE_CANCELLED',$2,$3)`,
        [actorUid, invite.id, JSON.stringify({ inviterUid: invite.inviterUid })]
      );
      return { invite: publicAgencyInvite(this._mapAgencyInviteRow(decided.rows[0])) };
    });
  }

  async createModerationReport({ reportType, targetUserId = null, streamId = null, reporterUid, reason, details = '', chatId = null, messageId = null, lowTrust = false }) {
    const id = `rep_${crypto.randomUUID()}`;
    const priority = isChildSafetyReport({ reportType, reason }) ? 'URGENT' : 'NORMAL';
    // Dedupe and insert in one statement, and no cap: the spam cap lives in the report route, so the
    // emergency stream stop and the automated moderation block are never refused. The NOT EXISTS is
    // evaluated by the database in the same statement as the insert, so two filings of the same thing
    // cannot both pass the way a read-then-write can.
    const res = await this.pool.query(
      `INSERT INTO moderation_reports (id, report_type, target_user_id, stream_id, chat_id, message_id, reporter_uid, reason, details, priority, low_trust)
       SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11
       WHERE NOT EXISTS (
         SELECT 1 FROM moderation_reports
         WHERE status = 'PENDING_REVIEW'
           AND reporter_uid = $7
           AND COALESCE(target_user_id,'') = COALESCE($3,'')
           AND COALESCE(chat_id,'') = COALESCE($5,'')
           AND COALESCE(message_id,'') = COALESCE($6,'')
           AND COALESCE(stream_id,'') = COALESCE($4,'')
       )
       RETURNING *`,
      [id, reportType || 'USER_PROFILE', targetUserId, streamId, chatId, messageId, reporterUid, reason, details, priority, Boolean(lowTrust)]
    );
    const inserted = Array.isArray(res.rows) ? res.rows[0] : null;
    if (inserted) {
      const report = this._mapModerationReport(inserted);
      // Same rule as the memory store: the filing that reaches the threshold bans the account and
      // marks the devices it has been seen on, and the audit row says which and why.
      if (report.targetUserId) {
        const thresholdBan = await this.applyReportThresholdBan({ targetUid: report.targetUserId, reportId: report.id });
        if (thresholdBan.applied || thresholdBan.refused || thresholdBan.alreadyBanned) report.thresholdBan = thresholdBan;
      }
      return report;
    }
    // The open report won the race: hand it back so a double tap is still one queue entry.
    const existing = await this.pool.query(
      `SELECT * FROM moderation_reports
       WHERE status = 'PENDING_REVIEW' AND reporter_uid = $1
         AND COALESCE(target_user_id,'') = COALESCE($2,'')
         AND COALESCE(chat_id,'') = COALESCE($3,'')
         AND COALESCE(message_id,'') = COALESCE($4,'')
         AND COALESCE(stream_id,'') = COALESCE($5,'')
       ORDER BY created_at DESC LIMIT 1`,
      [reporterUid, targetUserId, chatId, messageId, streamId]
    );
    const open = Array.isArray(existing.rows) ? existing.rows[0] : null;
    if (open) return { ...this._mapModerationReport(open), duplicate: true };
    throw new CallEngineError('REPORT_WRITE_FAILED', 'تعذر حفظ البلاغ', 500);
  }

  /**
   * Distinct people who reported this account inside the window, not counting dismissed reports. The
   * Postgres twin of the memory count; the threshold that acts on it is `applyReportThresholdBan`.
   */
  async countDistinctReportersAgainst({ targetUid, sinceMs = 0 } = {}) {
    const res = await this.pool.query(
      `SELECT count(DISTINCT reporter_uid)::int AS n FROM moderation_reports
        WHERE target_user_id = $1 AND status <> 'DISMISSED' AND created_at >= to_timestamp($2::double precision / 1000)`,
      [String(targetUid || ''), Number(sinceMs) || 0]
    );
    return Number((res.rows || [])[0]?.n) || 0;
  }

  /** One row per device, upserted on last_seen_ms, hash only - the same hashing the age path uses. */
  async recordDeviceForUser({ uid, deviceId = null, atMs = null } = {}) {
    const deviceHash = hashDeviceId(deviceId);
    if (!deviceHash || !uid) return { recorded: false };
    const nowMs = atMs === null ? this.now() : Number(atMs);
    await this.pool.query(
      `INSERT INTO user_devices (device_hash, uid, last_seen_ms) VALUES ($1,$2,$3)
       ON CONFLICT (device_hash, uid) DO UPDATE SET last_seen_ms = EXCLUDED.last_seen_ms`,
      [deviceHash, String(uid), nowMs]
    );
    return { recorded: true, deviceHash };
  }

  /** The ban is a mark on one account's use of one device, so it asks about the pair. */
  async isDeviceBanned({ uid, deviceId = null } = {}) {
    const deviceHash = hashDeviceId(deviceId);
    if (!deviceHash || !uid) return false;
    const res = await this.pool.query(
      `SELECT 1 FROM moderation_device_bans WHERE device_hash = $1 AND uid = $2 AND lifted_at IS NULL LIMIT 1`,
      [deviceHash, String(uid)]
    );
    return Boolean((res.rows || []).length);
  }

  /**
   * The threshold, applied: the account is banned and every device it has been seen on is marked for
   * that account. Nothing expires; only a granted appeal lifts it.
   */
  async applyReportThresholdBan({ targetUid, reportId = null, atMs = null } = {}) {
    const nowMs = atMs === null ? this.now() : Number(atMs);
    const distinctReporters = await this.countDistinctReportersAgainst({ targetUid, sinceMs: nowMs - REPORT_THRESHOLD_BAN.windowMs });
    if (distinctReporters < REPORT_THRESHOLD_BAN.distinctReporters) return { applied: false, distinctReporters };
    const target = String(targetUid || '');
    const before = await this.pool.query(`SELECT status FROM users WHERE uid = $1`, [target]);
    const currentStatus = String((before.rows || [])[0]?.status || '').toUpperCase();
    if (currentStatus === 'BANNED') return { applied: false, distinctReporters, alreadyBanned: true };
    try {
      await this.setUserStatus({ reviewerUid: 'system_report_threshold', targetUid: target, status: 'BANNED', reason: 'AUTO_REPORT_THRESHOLD' });
    } catch (err) {
      await this.pool.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'REPORT_THRESHOLD_BAN_REFUSED',$2,$3)`,
        ['system_report_threshold', target, JSON.stringify({ distinctReporters, windowMs: REPORT_THRESHOLD_BAN.windowMs, reportId, error: err?.code || String(err?.message || err) })]
      );
      return { applied: false, distinctReporters, refused: err?.code || 'REFUSED' };
    }
    const marked = await this.pool.query(
      `INSERT INTO moderation_device_bans (device_hash, uid, reason, report_id, banned_at)
       SELECT device_hash, uid, 'AUTO_REPORT_THRESHOLD', $2, NOW() FROM user_devices WHERE uid = $1
       ON CONFLICT (device_hash, uid) DO UPDATE
         SET reason = EXCLUDED.reason, report_id = EXCLUDED.report_id, banned_at = NOW(), lifted_at = NULL, lifted_by = NULL
       RETURNING device_hash`,
      [target, reportId]
    );
    const devicesBanned = (marked.rows || []).length;
    await this.pool.query(
      `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'REPORT_THRESHOLD_BAN',$2,$3)`,
      ['system_report_threshold', target, JSON.stringify({ distinctReporters, windowMs: REPORT_THRESHOLD_BAN.windowMs, reportId, devicesBanned })]
    );
    return { applied: true, distinctReporters, devicesBanned };
  }

  /** An appeal is the only way back: nothing lifts the ban on its own. */
  async fileBanAppeal({ uid, statement = '' } = {}) {
    const nowMs = this.now();
    const target = String(uid || '');
    const open = await this.pool.query(`SELECT * FROM moderation_appeals WHERE uid = $1 AND status = 'PENDING' LIMIT 1`, [target]);
    const existing = (open.rows || [])[0];
    if (existing) return { ...this._mapBanAppeal(existing), duplicate: true };
    const id = `apl_${crypto.randomUUID()}`;
    const res = await this.pool.query(
      `INSERT INTO moderation_appeals (id, uid, kind, statement, status, created_at) VALUES ($1,$2,'REPORT_THRESHOLD_BAN',$3,'PENDING',NOW()) RETURNING *`,
      [id, target, String(statement || '').slice(0, 4000)]
    );
    await this.pool.query(
      `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'MODERATION_APPEAL_FILED',$2,$3)`,
      [target, target, JSON.stringify({ appealId: id, kind: 'REPORT_THRESHOLD_BAN' })]
    );
    return this._mapBanAppeal((res.rows || [])[0]);
  }

  async listBanAppeals({ status = 'PENDING' } = {}) {
    const res = status === 'ALL'
      ? await this.pool.query(`SELECT * FROM moderation_appeals ORDER BY created_at ASC LIMIT 200`)
      : await this.pool.query(`SELECT * FROM moderation_appeals WHERE status = $1 ORDER BY created_at ASC LIMIT 200`, [status]);
    return (res.rows || []).map((r) => this._mapBanAppeal(r));
  }

  async decideBanAppeal({ appealId, reviewerUid, grant, note = '' } = {}) {
    const current = await this.pool.query(`SELECT * FROM moderation_appeals WHERE id = $1`, [appealId]);
    const appeal = (current.rows || [])[0];
    if (!appeal) throw new CallEngineError('APPEAL_NOT_FOUND', 'الطلب غير موجود', 404);
    if (String(appeal.status) !== 'PENDING') throw new CallEngineError('APPEAL_ALREADY_DECIDED', 'تم البت في الطلب', 409);
    const decided = await this.pool.query(
      `UPDATE moderation_appeals SET status = $1, decided_at = NOW(), decided_by = $2, decision_note = $3
        WHERE id = $4 AND status = 'PENDING' RETURNING *`,
      [grant ? 'GRANTED' : 'REFUSED', String(reviewerUid || ''), String(note || ''), appealId]
    );
    let devicesLifted = 0;
    if (grant) {
      await this.pool.query(
        `UPDATE users SET status = 'ACTIVE', status_reason = NULL, status_updated_at = $2, status_updated_by = $3, updated_at = NOW()
          WHERE uid = $1 AND status = 'BANNED'`,
        [appeal.uid, this.now(), String(reviewerUid || '')]
      );
      // Exactly what the threshold ban set: the marks it created for this account. An underage lock,
      // a suspension for another reason, or another account's mark on the same phone stay as they are.
      const lifted = await this.pool.query(
        `UPDATE moderation_device_bans SET lifted_at = NOW(), lifted_by = $2
          WHERE uid = $1 AND lifted_at IS NULL AND reason = 'AUTO_REPORT_THRESHOLD' RETURNING device_hash`,
        [appeal.uid, String(reviewerUid || '')]
      );
      devicesLifted = (lifted.rows || []).length;
    }
    await this.pool.query(
      `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,$2,$3,$4)`,
      [String(reviewerUid || ''), grant ? 'MODERATION_APPEAL_GRANTED' : 'MODERATION_APPEAL_REFUSED', appeal.uid,
        JSON.stringify({ appealId, devicesLifted, note: String(note || '') })]
    );
    return { ...this._mapBanAppeal((decided.rows || [])[0] || appeal), devicesLifted };
  }

  _mapBanAppeal(row) {
    if (!row) return null;
    return {
      id: row.id,
      uid: row.uid,
      kind: row.kind,
      statement: row.statement,
      status: row.status,
      createdAtMs: row.created_at ? new Date(row.created_at).getTime() : null,
      decidedAtMs: row.decided_at ? new Date(row.decided_at).getTime() : null,
      decidedBy: row.decided_by || null,
      decisionNote: row.decision_note || null
    };
  }

  async countReporterReportsToday({ reporterUid, nowMs = null } = {}) {
    const dayStartMs = startOfUtcDay(nowMs === null ? this.now() : nowMs);
    const res = await this.pool.query(
      `SELECT priority, count(*)::int AS n FROM moderation_reports WHERE reporter_uid = $1 AND created_at >= $2 GROUP BY priority`,
      [reporterUid, new Date(dayStartMs)]
    );
    let normal = 0;
    let urgent = 0;
    for (const row of res.rows || []) {
      const n = Number(row.n) || 0;
      if (String(row.priority || 'NORMAL') === 'URGENT') urgent += n;
      else normal += n;
    }
    return { normal, urgent, dayStartMs };
  }

  async countUrgentTargetsSince({ reporterUid, sinceMs } = {}) {
    const res = await this.pool.query(
      `SELECT count(DISTINCT target_user_id)::int AS n FROM moderation_reports WHERE reporter_uid = $1 AND priority = 'URGENT' AND created_at >= $2`,
      [reporterUid, new Date(Number(sinceMs) || 0)]
    );
    const row = Array.isArray(res.rows) ? res.rows[0] : null;
    return Number(row?.n) || 0;
  }

  /**
   * Postgres twin of `flagMediaQuota`: one open MEDIA_QUOTA report per account, filed by the
   * sweep, so a reviewer sees the account in the queue they already read.
   */
  async flagMediaQuota({ uid, objects = 0, bytes = 0, limitObjects = null, limitBytes = null, deletedObjects = 0, deletedBytes = 0, atMs = null }) {
    const targetUid = String(uid || '').trim();
    if (!targetUid) throw new CallEngineError('MISSING_UID', 'معرف الحساب مطلوب', 400);
    const openReportSql = `SELECT * FROM moderation_reports WHERE report_type = 'MEDIA_QUOTA' AND target_user_id = $1 AND status = 'PENDING_REVIEW' LIMIT 1`;
    const existing = await this.pool.query(openReportSql, [targetUid]);
    const open = Array.isArray(existing.rows) ? existing.rows[0] : null;
    if (open) return { flagged: false, report: open };
    const id = `rep_${crypto.randomUUID()}`;
    const details = JSON.stringify({ objects, bytes, limitObjects, limitBytes, deletedObjects, deletedBytes });
    // The read above is a fast path, not the guard: two sweeps that read at the same instant both see
    // nothing. `moderation_reports_open_media_quota_idx` is what decides, so the second insert writes
    // no row and its caller is handed the report the first one filed instead of filing a duplicate a
    // reviewer has to dismiss.
    const res = await this.pool.query(
      `INSERT INTO moderation_reports (id, report_type, target_user_id, reporter_uid, reason, details, priority)
       VALUES ($1,'MEDIA_QUOTA',$2,'system','MEDIA_QUOTA',$3,'NORMAL')
       ON CONFLICT (target_user_id) WHERE report_type = 'MEDIA_QUOTA' AND status = 'PENDING_REVIEW' DO NOTHING
       RETURNING *`,
      [id, targetUid, details]
    );
    const row = Array.isArray(res.rows) ? res.rows[0] : null;
    if (row) return { flagged: true, report: row };
    const after = await this.pool.query(openReportSql, [targetUid]);
    const raced = Array.isArray(after.rows) ? after.rows[0] : null;
    if (raced) return { flagged: false, report: raced };
    // A conflict with no visible open row means the other writer resolved it between these two
    // statements. Nothing was filed by this call, and the caller is told so.
    return { flagged: false, report: { id, reportType: 'MEDIA_QUOTA', targetUserId: targetUid, details } };
  }

  async listModerationReports(status = 'PENDING_REVIEW', { limit = ADMIN_PAGE_DEFAULT, cursor = null } = {}) {
    const target = String(status || '').toUpperCase();
    const params = [];
    const where = [];
    if (target && target !== 'ALL') {
      params.push(target || 'PENDING_REVIEW');
      where.push(`status = $${params.length}`);
    }
    if (cursor) {
      // The cursor carries the band as well as the timestamp, because the order is low-trust first
      // and then newest: a keyset on (created_at, id) alone would skip or repeat rows at the band
      // boundary.
      // A cursor minted before this change carries no band; it keeps the plain timestamp keyset
      // instead of being read as band 0, which would match every row on every page.
      const cursorTier = cursor.tier === null || cursor.tier === undefined ? null : Number(cursor.tier);
      if (cursorTier !== null) {
        params.push(cursorTier);
      }
      const tierIdx = params.length;
      params.push(new Date(cursor.ts).toISOString());
      const tsIdx = params.length;
      params.push(String(cursor.id));
      const idIdx = params.length;
      where.push(
        cursorTier === null
          ? `(created_at, id) < ($${tsIdx}::timestamptz, $${idIdx})`
          : `((CASE WHEN low_trust THEN 0 ELSE 1 END) > $${tierIdx} OR ((CASE WHEN low_trust THEN 0 ELSE 1 END) = $${tierIdx} AND (created_at, id) < ($${tsIdx}::timestamptz, $${idIdx})))`
      );
    }
    params.push(Math.max(1, Math.min(200, Number(limit) || ADMIN_PAGE_DEFAULT)));
    const res = await this.pool.query(
      `SELECT * FROM moderation_reports ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY low_trust DESC, created_at DESC, id DESC LIMIT $${params.length}`,
      params
    );
    return res.rows.map((r) => this._mapModerationReport(r));
  }

  async resolveModerationReport({ reviewerUid, reportId, status, actionTaken }) {
    return this._withTx(async (c) => {
      const existing = await c.query(`SELECT * FROM moderation_reports WHERE id = $1 FOR UPDATE`, [reportId]);
      if (existing.rowCount === 0) throw new CallEngineError('REPORT_NOT_FOUND', 'البلاغ غير موجود', 404);
      const before = this._mapModerationReport(existing.rows[0]);
      const resolution = normalizeModerationResolution({ status, actionTaken });
      assertCanResolveReport({ reviewerUid, targetUid: before.targetUserId, reporterUid: before.reporterUid });
      // Same guard as the memory store: a storage scope is not an account to suspend or ban.
      assertActionAppliesToReport(before, resolution.actionTaken);
      // The status change runs first: a refusal rolls the whole transaction back, so a decision that
      // could not be carried out is never recorded as one.
      if (before.targetUserId && BAN_OR_SUSPEND_ACTIONS.has(resolution.actionTaken)) {
        await this._applyUserStatusTx(c, {
          reviewerUid,
          targetUid: before.targetUserId,
          status: statusForModerationAction(resolution.actionTaken),
          reason: `بلاغ رقابي: ${before.reason}`
        });
      }
      const res = await c.query(
        `UPDATE moderation_reports SET status=$1, action_taken=$2, reviewer_uid=$3, reviewed_at=NOW() WHERE id=$4 RETURNING *`,
        [resolution.status, resolution.actionTaken, reviewerUid, reportId]
      );
      const mapped = this._mapModerationReport(res.rows[0]);
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'RESOLVE_MODERATION_REPORT',$2,$3)`,
        [reviewerUid, reportId, JSON.stringify({ status: resolution.status, actionTaken: resolution.actionTaken, targetUserId: mapped.targetUserId })]
      );
      return mapped;
    });
  }

  async listSafetyCases({ limit = ADMIN_PAGE_DEFAULT, cursor = null } = {}) {
    const params = ['URGENT'];
    const where = ['priority = $1'];
    if (cursor) {
      params.push(new Date(cursor.ts).toISOString());
      const tsIdx = params.length;
      params.push(String(cursor.id));
      where.push(`(created_at, id) < ($${tsIdx}::timestamptz, $${params.length})`);
    }
    params.push(Math.max(1, Math.min(200, Number(limit) || ADMIN_PAGE_DEFAULT)));
    const res = await this.pool.query(
      `SELECT * FROM moderation_reports WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT $${params.length}`,
      params
    );
    return res.rows.map((r) => this._mapModerationReport(r));
  }

  async recordSafetyCaseStep({ reviewerUid, reportId, step, reference = null }) {
    if (!SAFETY_CASE_STEPS.includes(step)) throw new CallEngineError('INVALID_STEP', 'Unknown safety case step', 400);
    const ref = cleanSafetyReference(reference);
    if (step === 'EXTERNAL_REPORT_FILED' && !ref) throw new CallEngineError('REFERENCE_REQUIRED', 'The report reference is required', 400);
    return this._withTx(async (c) => {
      const sets = {
        CONTENT_HIDDEN: 'content_hidden_at = NOW()',
        EVIDENCE_NOTED: 'evidence_noted_at = NOW()',
        EXTERNAL_REPORT_FILED: 'external_report_ref = $3, external_reported_at = NOW()'
      };
      const params = [reportId, 'URGENT'];
      if (step === 'EXTERNAL_REPORT_FILED') params.push(ref);
      const res = await c.query(`UPDATE moderation_reports SET ${sets[step]} WHERE id = $1 AND priority = $2 RETURNING *`, params);
      if (res.rowCount === 0) throw new CallEngineError('SAFETY_CASE_NOT_FOUND', 'Safety case not found', 404);
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'SAFETY_CASE_STEP',$2,$3)`,
        [reviewerUid, reportId, JSON.stringify({ step })]
      );
      return this._mapModerationReport(res.rows[0]);
    });
  }

  _mapModerationSample(r) {
    return {
      id: r.id,
      streamId: r.stream_id || null,
      userUid: r.user_uid,
      sampleType: r.sample_type,
      provider: r.provider,
      status: r.status,
      riskScore: Number(r.risk_score || 0),
      labels: typeof r.labels_json === 'string' ? JSON.parse(r.labels_json) : (r.labels_json || []),
      estimatedCostUsd: Number(r.estimated_cost_usd || 0),
      actionTaken: r.action_taken || 'NONE',
      reviewerUid: r.reviewer_uid || null,
      details: r.details || '',
      createdAtMs: r.created_at ? new Date(r.created_at).getTime() : this.now(),
      reviewedAtMs: r.reviewed_at ? new Date(r.reviewed_at).getTime() : null,
      refundAdjustments: Array.isArray(r.refund_adjustments) ? r.refund_adjustments : []
    };
  }

  async getModerationDailyUsage(dayKey) {
    const res = await this.pool.query(
      `SELECT * FROM moderation_daily_usage WHERE day_key = $1`,
      [dayKey]
    );
    if (res.rowCount === 0) {
      return { dayKey, sampleCount: 0, estimatedCostUsd: 0 };
    }
    const r = res.rows[0];
    return {
      dayKey: r.day_key,
      sampleCount: Number(r.sample_count || 0),
      estimatedCostUsd: Number(r.estimated_cost_usd || 0)
    };
  }

  async getModerationDailyUsageForUser(dayKey, userUid) {
    const res = await this.pool.query(
      `SELECT * FROM moderation_daily_usage_by_user WHERE day_key = $1 AND user_uid = $2`,
      [dayKey, userUid]
    );
    if (res.rowCount === 0) {
      return { dayKey, userUid, sampleCount: 0, estimatedCostUsd: 0 };
    }
    const r = res.rows[0];
    return {
      dayKey: r.day_key,
      userUid: r.user_uid,
      sampleCount: Number(r.sample_count || 0),
      estimatedCostUsd: Number(r.estimated_cost_usd || 0)
    };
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
    return this._withTx(async (c) => {
      const sampleId = id || `mod_${crypto.randomUUID()}`;
      const res = await c.query(
        `INSERT INTO moderation_samples
          (id, stream_id, user_uid, sample_type, provider, status, risk_score, labels_json, estimated_cost_usd, action_taken, details)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         RETURNING *`,
        [
          sampleId,
          streamId,
          userUid,
          sampleType,
          provider,
          status,
          Number(riskScore || 0),
          JSON.stringify(Array.isArray(labels) ? labels : []),
          Number(estimatedCostUsd || 0),
          actionTaken,
          String(details || '')
        ]
      );
      if (incrementUsage && dayKey) {
        await c.query(
          `INSERT INTO moderation_daily_usage (day_key, sample_count, estimated_cost_usd)
           VALUES ($1, 1, $2)
           ON CONFLICT (day_key) DO UPDATE SET
             sample_count = moderation_daily_usage.sample_count + 1,
             estimated_cost_usd = moderation_daily_usage.estimated_cost_usd + EXCLUDED.estimated_cost_usd,
             updated_at = NOW()`,
          [dayKey, Number(estimatedCostUsd || 0)]
        );
        await c.query(
          `INSERT INTO moderation_daily_usage_by_user (day_key, user_uid, sample_count, estimated_cost_usd)
           VALUES ($1, $2, 1, $3)
           ON CONFLICT (day_key, user_uid) DO UPDATE SET
             sample_count = moderation_daily_usage_by_user.sample_count + 1,
             estimated_cost_usd = moderation_daily_usage_by_user.estimated_cost_usd + EXCLUDED.estimated_cost_usd,
             updated_at = NOW()`,
          [dayKey, userUid, Number(estimatedCostUsd || 0)]
        );
      }
      return this._mapModerationSample(res.rows[0]);
    });
  }

  async listModerationSamples(status = 'QUEUE', { limit = ADMIN_PAGE_DEFAULT, cursor = null } = {}) {
    const target = String(status || 'QUEUE').toUpperCase();
    const params = [];
    const where = [];
    if (target === 'QUEUE') {
      where.push("status IN ('PENDING_MANUAL_REVIEW', 'FLAGGED', 'BLOCKED')");
    } else if (target !== 'ALL') {
      params.push(target);
      where.push(`status = $${params.length}`);
    }
    if (cursor) {
      params.push(new Date(cursor.ts).toISOString());
      const tsIdx = params.length;
      params.push(String(cursor.id));
      where.push(`(created_at, id) < ($${tsIdx}::timestamptz, $${params.length})`);
    }
    params.push(Math.max(1, Math.min(200, Number(limit) || ADMIN_PAGE_DEFAULT)));
    const res = await this.pool.query(
      `SELECT * FROM moderation_samples ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, id DESC LIMIT $${params.length}`,
      params
    );
    return res.rows.map((r) => this._mapModerationSample(r));
  }

  async reviewModerationSample({ reviewerUid, sampleId, decision, note = null }) {
    return this._withTx(async (c) => {
      const norm = String(decision || '').trim().toUpperCase();
      if (norm !== 'APPROVED' && norm !== 'CONFIRMED') {
        throw new CallEngineError('INVALID_DECISION', 'القرار يجب أن يكون APPROVED أو CONFIRMED', 400);
      }
      const nextStatus = norm === 'APPROVED' ? 'REVIEWED_APPROVED' : 'REVIEWED_CONFIRMED';
      const noteSuffix = note ? ` | ${note}` : '';
      const res = await c.query(
        `UPDATE moderation_samples
         SET status = $1,
             reviewer_uid = $2,
             details = TRIM(BOTH FROM (details || $3)),
             reviewed_at = NOW()
         WHERE id = $4
         RETURNING *`,
        [nextStatus, reviewerUid, noteSuffix, sampleId]
      );
      if (res.rowCount === 0) {
        throw new CallEngineError('MODERATION_SAMPLE_NOT_FOUND', 'عينة الفحص غير موجودة', 404);
      }
      const mapped = this._mapModerationSample(res.rows[0]);
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'REVIEW_MODERATION_SAMPLE',$2,$3)`,
        [reviewerUid, sampleId, JSON.stringify({ decision: norm, streamId: mapped.streamId, userUid: mapped.userUid, note })]
      );
      return mapped;
    });
  }

  async blockUser({ blockerUid, blockedUid }) {
    await this.pool.query(`INSERT INTO user_blocks (blocker_uid, blocked_uid) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [blockerUid, blockedUid]);
    return { blockedUsers: await this.getBlockedUsers(blockerUid) };
  }

  /** The same read on the Postgres side: one row in user_blocks, either direction. */
  async hasBlockBetween({ a, b }) {
    const first = String(a || '');
    const second = String(b || '');
    if (!first || !second || first === second) return false;
    const res = await this.pool.query(
      `SELECT 1 FROM user_blocks WHERE (blocker_uid = $1 AND blocked_uid = $2) OR (blocker_uid = $2 AND blocked_uid = $1) LIMIT 1`,
      [first, second]
    );
    return res.rowCount > 0;
  }

  async unblockUser({ blockerUid, blockedUid }) {
    await this.pool.query(`DELETE FROM user_blocks WHERE blocker_uid=$1 AND blocked_uid=$2`, [blockerUid, blockedUid]);
    return { blockedUsers: await this.getBlockedUsers(blockerUid) };
  }

  async getBlockedUsers(uid) {
    const res = await this.pool.query(`SELECT blocked_uid FROM user_blocks WHERE blocker_uid=$1`, [uid]);
    return res.rows.map((r) => r.blocked_uid);
  }

  /** The same summary on the Postgres side: wallet, open payouts and pending media refunds. */
  async getAccountDeletionMoneySummary({ uid }) {
    return this._withTx(async (c) => {
      const wRes = await c.query(`SELECT * FROM wallet_accounts WHERE uid = $1`, [uid]);
      const pRes = await c.query(
        `SELECT count(*)::int AS n, COALESCE(SUM(amount_coins), 0)::bigint AS coins
           FROM payout_requests WHERE uid = $1 AND status IN ('PENDING_REVIEW','APPROVED')`,
        [uid]
      );
      const rRes = await c.query(
        `SELECT count(*)::int AS n FROM media_refund_requests WHERE buyer_uid = $1 AND status = 'PENDING'`,
        [uid]
      );
      const wallet = wRes.rowCount ? this._mapWallet(wRes.rows[0]) : {};
      const payout = pRes.rows[0] || {};
      const refunds = rRes.rows[0] || {};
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
        openPayoutRequests: Number(payout.n || 0),
        pendingRefundRequests: Number(refunds.n || 0)
      };
    });
  }

  async deleteUserAccount({ uid }) {
    return this._withTx(async (c) => {
      // Read before the row is anonymised: after this the account no longer knows which contact it
      // held, and the invites addressed to it are the ones that have to be erased.
      const contactRes = await c.query(
        `SELECT phone_number, phone_verified, email, email_verified FROM users WHERE uid = $1`,
        [uid]
      );
      const contact = contactRes.rowCount ? contactRes.rows[0] : null;
      const ownPhone = contact?.phone_verified ? normalizeInvitePhone(contact.phone_number) : '';
      const ownEmail = contact?.email_verified ? normalizeInviteEmail(contact.email) : '';
      // A standing offer cannot outlive its sender or its addressee, so the deletion withdraws it and
      // then erases its contact - the row's own rule allows a contact to be absent only once decided.
      await c.query(
        `UPDATE agency_invites SET state = 'CANCELLED', decided_at = NOW()
          WHERE state = 'PENDING'
            AND (inviter_uid = $1 OR ($2 <> '' AND lower(invitee_phone) = $2)
                 OR ($3 <> '' AND lower(invitee_email) = $3))`,
        [uid, ownPhone, ownEmail]
      );
      await c.query(
        `UPDATE agency_invites
            SET invitee_contact_hash = encode(sha256(convert_to(
                  CASE WHEN invitee_phone <> '' THEN 'phone:' || invitee_phone
                       ELSE 'email:' || lower(invitee_email) END, 'UTF8')), 'hex'),
                invitee_phone = '',
                invitee_email = '',
                contact_cleared_at = NOW()
          WHERE contact_cleared_at IS NULL
            AND (inviter_uid = $1 OR ($2 <> '' AND lower(invitee_phone) = $2)
                 OR ($3 <> '' AND lower(invitee_email) = $3))`,
        [uid, ownPhone, ownEmail]
      );
      await c.query(
        // phone_number is the identifier a person is known by: a deleted account keeps none of it,
        // along with the rest of the profile text. Money rows (wallet, ledger, payouts) stay for the
        // financial record, and they are keyed by uid, not by anything that identifies the person.
        `UPDATE users SET deleted_at=$1, display_name='حساب محذوف', email='', phone_number='', dob=NULL,
                bio='', photo_url=NULL, gender='', country='', country_code='', updated_at=NOW() WHERE uid=$2`,
        [this.now(), uid]
      );
      await c.query(`DELETE FROM age_verifications WHERE uid=$1`, [uid]);
      await c.query(`DELETE FROM user_blocks WHERE blocker_uid=$1 OR blocked_uid=$1`, [uid]);
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'ACCOUNT_DELETED',$1,'{}')`,
        [uid]
      );
      return { deleted: true, uid };
    });
  }

  /** Records what the account-deletion content cleanup did, after the account row is gone. */
  async recordAccountDeletionCleanup({ uid, details = {} }) {
    await this.pool.query(
      `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ('system','ACCOUNT_CONTENT_CLEANUP',$1,$2)`,
      [uid, JSON.stringify(details)]
    );
    return { ok: true };
  }

  async setConfirmedPayoutDestination({ actorUid, uid, bankAccountHolder, bankName, ibanOrAccount, reason }) {
    return this._withTx(async (c) => {
      const uRes = await c.query(`SELECT uid FROM users WHERE uid = $1`, [uid]);
      if (uRes.rowCount === 0) throw new CallEngineError('USER_NOT_FOUND', 'لا يوجد حساب بهذا المعرّف.', 404);
      if (!bankAccountHolder || !bankName || !ibanOrAccount) {
        throw new CallEngineError('MISSING_BANK_DETAILS', 'بيانات الحساب البنكي/التحويل مطلوبة بالكامل', 400);
      }
      // Required, not optional: a destination change is the one payout action whose reason nobody
      // can reconstruct afterwards.
      const why = String(reason || '').trim();
      if (!why) {
        throw new CallEngineError('PAYOUT_DESTINATION_REASON_REQUIRED', 'سبب تغيير وجهة التحويل مطلوب', 400);
      }
      const prevRes = await c.query(`SELECT * FROM payout_destinations WHERE uid = $1 FOR UPDATE`, [uid]);
      const previous = prevRes.rowCount ? prevRes.rows[0] : null;
      const rawIban = String(ibanOrAccount).trim();
      const view = (row) => ({
        bankAccountHolder: row.bank_account_holder,
        bankName: row.bank_name,
        ibanMasked: row.iban_masked,
        confirmedAt: row.confirmed_at,
        confirmedBy: row.confirmed_by,
        changedByUid: row.changed_by || null,
        changedAtMs: row.changed_at ? new Date(row.changed_at).getTime() : null
      });
      const sameDestination = previous &&
        String(previous.bank_account_holder || '').trim() === String(bankAccountHolder || '').trim() &&
        String(previous.bank_name || '').trim() === String(bankName || '').trim() &&
        String(decryptSensitiveField(previous.iban_encrypted, this.bankKey) || '').trim() === rawIban;
      if (sameDestination) return { uid, destination: view(previous) };

      const masked = maskAccountNumber(rawIban);
      // Who moved it: only an admin change of an existing destination is a change. A first
      // confirmation changes nothing, so there is nobody to keep apart from a later approver.
      const changedBy = previous ? String(actorUid || '') : null;
      const after = await c.query(
        `INSERT INTO payout_destinations (uid, bank_account_holder, bank_name, iban_encrypted, iban_masked, confirmed_at, confirmed_by, changed_by, changed_at)
         VALUES ($1,$2,$3,$4,$5,NOW(),$6,$7::text,CASE WHEN $7::text IS NULL THEN NULL ELSE NOW() END)
         ON CONFLICT (uid) DO UPDATE SET bank_account_holder = EXCLUDED.bank_account_holder,
           bank_name = EXCLUDED.bank_name, iban_encrypted = EXCLUDED.iban_encrypted,
           iban_masked = EXCLUDED.iban_masked, confirmed_at = NOW(), confirmed_by = EXCLUDED.confirmed_by,
           changed_by = EXCLUDED.changed_by, changed_at = EXCLUDED.changed_at
         RETURNING *`,
        [uid, String(bankAccountHolder).trim(), String(bankName).trim(), encryptSensitiveField(rawIban, this.bankKey), masked, actorUid, changedBy]
      );
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,$2,$3,$4)`,
        [actorUid, previous ? 'PAYOUT_DESTINATION_CHANGED' : 'PAYOUT_DESTINATION_CONFIRMED', uid,
          JSON.stringify({
            previousHolder: previous ? previous.bank_account_holder : null,
            previousBank: previous ? previous.bank_name : null,
            previousMasked: previous ? previous.iban_masked : null,
            newHolder: String(bankAccountHolder).trim(),
            newBank: String(bankName).trim(),
            newMasked: masked,
            reason: why
          })]
      );
      return { uid, destination: view(after.rows[0]) };
    });
  }

  async recordModerationTakedownAudit({ actorUid = '', targetId = '', details = {}, dedupeKey = null } = {}) {
    const actor = String(actorUid || '').trim();
    if (!actor) {
      throw new CallEngineError('AUDIT_ACTOR_REQUIRED', 'سجل إزالة المحتوى يحتاج فاعلاً', 500);
    }
    const key = dedupeKey ? String(dedupeKey) : null;
    // Read-then-insert rather than a unique index: two simultaneous takedowns of the same message
    // could still write two rows, and that is a duplicate line in an audit trail, not a second
    // removal. The index would need a migration of its own for a case this narrow.
    if (key) {
      const seen = await this.pool.query(
        `SELECT 1 FROM audit_logs WHERE action = 'MODERATION_CONTENT_TAKEN_DOWN' AND details->>'dedupeKey' = $1 LIMIT 1`,
        [key]
      );
      if (seen.rowCount > 0) return { ok: true, duplicate: true };
    }
    await this.pool.query(
      `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'MODERATION_CONTENT_TAKEN_DOWN',$2,$3)`,
      [actor, String(targetId || ''), JSON.stringify({ ...(details || {}), dedupeKey: key })]
    );
    return { ok: true, duplicate: false };
  }

  async getAuditLogs({ actorUid = null, action = null, targetId = null, limit = 100 } = {}) {
    const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
    const clauses = [];
    const params = [];
    if (actorUid) {
      params.push(actorUid);
      clauses.push(`actor_uid = $${params.length}`);
    }
    if (action) {
      params.push(action);
      clauses.push(`action = $${params.length}`);
    }
    if (targetId) {
      params.push(targetId);
      clauses.push(`target_id = $${params.length}`);
    }
    params.push(safeLimit);
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const res = await this.pool.query(
      `SELECT * FROM audit_logs ${whereSql} ORDER BY id DESC LIMIT $${params.length}`,
      params
    );
    return res.rows.map((r) => ({
      id: Number(r.id),
      actorUid: r.actor_uid,
      action: r.action,
      targetId: r.target_id || null,
      details: typeof r.details === 'string' ? JSON.parse(r.details) : (r.details || {}),
      createdAtMs: r.created_at ? new Date(r.created_at).getTime() : this.now()
    }));
  }

  async refundTakenDownPaidMedia({ messageId, sellerUid = null, actorUid = 'system' }) {
    return this._withTx(async (c) => {
      const buyers = await this._takedownRefundBuyersTx(c, { messageId, sellerUid });
      const refunds = [];
      const skipped = [];
      for (const [buyerUid, { paid, sellerUid: seller }] of buyers) {
        const out = await this._refundOneBuyerTx(c, { buyerUid, paid, seller, messageId, actorUid, cause: 'TAKEDOWN' });
        if (out.ok) refunds.push(out.refund);
        else skipped.push({ buyerUid, coins: paid, reason: out.reason });
      }
      // What the sweep could not pay is money the platform still owes a buyer, so it is named as
      // owed rather than left as a skipped row somebody has to notice. Same rule as the memory half:
      // a buyer already paid back is not owed anything, so the figure cannot overstate.
      const owed = skipped.filter((row) => row.reason !== 'ALREADY_REFUNDED');
      const owedCoins = owed.reduce((total, row) => total + (Number(row.coins) || 0), 0);
      // Same rule as the memory half: a buyer who deleted their account is not owed anything, and
      // what the seller paid back is reported as recovered rather than as a refund paid out.
      const recovered = refunds.filter((r) => r.buyerDeleted === true);
      const recoveredCoins = recovered.reduce((total, row) => total + (Number(row.recoveredCoins) || 0), 0);
      return { messageId, refunds, recovered, recoveredCoins, skipped, owed, owedCoins };
    });
  }

  /** Postgres half of `queueTakedownRefundRequests`: one PENDING row per buyer, never two. */
  async queueTakedownRefundRequests({ messageId, sellerUid = null, note = 'TAKEDOWN_REFUND_SKIPPED' } = {}) {
    return this._withTx(async (c) => {
      const buyers = await this._takedownRefundBuyersTx(c, { messageId, sellerUid });
      const created = [];
      const existing = [];
      for (const [buyerUid, { paid, sellerUid: seller }] of buyers) {
        if (!(paid > 0) || !seller) continue;
        // Same rule as the memory half: only a buyer with the whole purchase back, or a purchase
        // with nothing payable left on it, is skipped.
        const state = await this._mediaRefundStateTx(c, { buyerUid, messageId });
        if (state.closed || state.refunded >= paid) continue;
        // A pending request for this buyer is found and named, not silently skipped: the caller
        // reports the queue state, and the memory half answers the same way.
        const pending = await c.query(
          `SELECT id FROM media_refund_requests WHERE message_id = $1 AND buyer_uid = $2 AND status = 'PENDING' LIMIT 1`,
          [messageId, buyerUid]
        );
        if (pending.rowCount > 0) {
          existing.push(pending.rows[0].id);
          continue;
        }
        const purchase = await this._paidMediaPurchaseTx(c, { buyerUid, messageId, sellerUid: seller });
        const id = `refund_${crypto.randomUUID()}`;
        // The partial unique index on (message_id, buyer_uid) WHERE status = 'PENDING' is the
        // decision, not a read-then-write: two confirmations landing together cannot both queue.
        const res = await c.query(
          `INSERT INTO media_refund_requests (id, message_id, buyer_uid, seller_uid, coins, paid_at, status, note)
           VALUES ($1,$2,$3,$4,$5,$6,'PENDING',$7)
           ON CONFLICT (message_id, buyer_uid) WHERE status = 'PENDING' DO NOTHING
           RETURNING id`,
          [id, messageId, buyerUid, seller, paid, new Date(purchase.paidAtMs).toISOString(), String(note || '')]
        );
        // The same shape the memory half returns (a request with an id), because the caller maps .id
        // over these and a bare string here would put null in the response.
        if (res.rowCount > 0) created.push({ id: res.rows[0].id });
      }
      return { messageId, created, existingRequestIds: existing, createdCount: created.length };
    });
  }

  /** Postgres twin of `_takedownRefundBuyersSync`: every buyer of one paid image and what each paid. */  /** Postgres twin of `_takedownRefundBuyersSync`: every buyer of one paid image and what each paid. */
  async _takedownRefundBuyersTx(c, { messageId, sellerUid = null }) {
    const rows = await c.query(
      `SELECT uid, delta, metadata FROM ledger_entries
       WHERE entry_type = 'GIFT_SENT' AND starts_with(COALESCE(metadata->>'giftId', ''), $1)`,
      [`media_${messageId}`]
    );
    const buyers = new Map();
    for (const r of rows.rows) {
      const meta = typeof r.metadata === 'string' ? JSON.parse(r.metadata) : (r.metadata || {});
      if (!giftIdBelongsToMedia(meta.giftId, messageId)) continue;
      if (sellerUid && meta.recipientUid !== sellerUid) continue;
      const rec = buyers.get(r.uid) || { paid: 0, sellerUid: meta.recipientUid || sellerUid };
      rec.paid += Math.abs(Number(r.delta) || 0);
      buyers.set(r.uid, rec);
    }
    return buyers;
  }

  /**
   * Postgres half of `previewTakenDownPaidMedia`: the same read-only answer, so the two stores
   * cannot disagree about what a confirmation would pay. No INSERT, no UPDATE, no idempotency key.
   */
  async previewTakenDownPaidMedia({ messageId, sellerUid = null } = {}) {
    return this._withTx(async (c) => {
      const buyers = await this._takedownRefundBuyersTx(c, { messageId, sellerUid });
      const rows = [];
      for (const [buyerUid, { paid, sellerUid: seller }] of buyers) {
        const existing = await this._existingMediaRefundTx(c, { buyerUid, messageId });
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
   * Postgres twin of `_mediaPurchaseProvenanceSync`: the free/paid split of one buyer's purchase of
   * one message, read back from the GIFT_SENT rows. A row written before provenance existed carries
   * neither field; there are none in practice because there are no users yet, and the default counts
   * them as paid on purpose, to protect the buyer on a refund rather than guess at history.
   */
  async _mediaPurchaseProvenanceTx(c, { buyerUid, seller, messageId, paid }) {
    const rows = await c.query(
      `SELECT delta, metadata FROM ledger_entries
       WHERE uid = $1 AND entry_type = 'GIFT_SENT' AND starts_with(COALESCE(metadata->>'giftId', ''), $2)`,
      [buyerUid, `media_${messageId}`]
    );
    let freePart = 0;
    let paidPart = 0;
    for (const r of rows.rows) {
      const meta = typeof r.metadata === 'string' ? JSON.parse(r.metadata) : (r.metadata || {});
      if (!giftIdBelongsToMedia(meta.giftId, messageId)) continue;
      if (seller && meta.recipientUid && meta.recipientUid !== seller) continue;
      const free = Number(meta.fundedFreeCoins);
      const paidCoins = Number(meta.fundedPaidCoins);
      if (Number.isFinite(free) || Number.isFinite(paidCoins)) {
        freePart += Number.isFinite(free) ? free : 0;
        paidPart += Number.isFinite(paidCoins) ? paidCoins : 0;
      } else {
        paidPart += Math.abs(Number(r.delta) || 0);
      }
    }
    if (freePart + paidPart <= 0) return { freePart: 0, paidPart: paid };
    freePart = Math.min(freePart, paid);
    paidPart = Math.min(paidPart, paid - freePart);
    return { freePart, paidPart };
  }

  /** Postgres twin of `_refundOneBuyerSync`: one purchase, one buyer, paid once, whoever asks. */
  /** The refund the ledger already holds for this buyer and this message, or null. */
  /** The Postgres half of `mediaRefundFor`. */
  async paidMediaRecoveryCharges({ buyerUid, chatId, messageId }) {
    const rows = await this.pool.query(
      `SELECT uid, delta, metadata, entry_type AS "entryType" FROM ledger_entries
       WHERE uid = $1 AND entry_type = 'GIFT_SENT'
         AND metadata->'mediaRecovery'->>'messageId' = $2 AND metadata->'mediaRecovery'->>'chatId' = $3`,
      [buyerUid, messageId, chatId]
    );
    return mediaRecoveryCharges(rows.rows, { buyerUid, chatId, messageId });
  }

  /**
   * The Postgres half of `paidMediaChargedPurchases`.
   *
   * The purchase list is chosen first and its rows read after, so a purchase whose stages sit on
   * both sides of a row limit is never half-answered: half its stages is half the money a refund
   * would pay. Both halves read `uid = $1`, which is the whole of the buyer scoping.
   */
  async paidMediaChargedPurchases({ buyerUid, limit = PAID_MEDIA_RECOVERY_LIST_LIMIT } = {}) {
    const bounded = Math.max(1, Math.min(PAID_MEDIA_RECOVERY_LIST_LIMIT, Number(limit) || PAID_MEDIA_RECOVERY_LIST_LIMIT));
    const rows = await this.pool.query(
      `WITH mine AS (
         SELECT metadata->'mediaRecovery'->>'chatId' AS chat_id,
                metadata->'mediaRecovery'->>'messageId' AS message_id,
                metadata->'mediaRecovery'->>'stage' AS stage,
                delta,
                created_at
           FROM ledger_entries
          WHERE uid = $1 AND entry_type = 'GIFT_SENT' AND metadata->'mediaRecovery' IS NOT NULL
       ), recent AS (
         SELECT chat_id, message_id, MAX(created_at) AS last_at FROM mine GROUP BY 1, 2
          ORDER BY last_at DESC LIMIT $2
       )
       SELECT m.chat_id AS "chatId", m.message_id AS "messageId", m.stage, m.delta,
              EXISTS (
                SELECT 1 FROM ledger_entries r
                 WHERE r.uid = $1 AND r.reference_id = m.message_id
                   AND r.entry_type IN ('MEDIA_REFUND','MEDIA_TAKEDOWN_REFUND')
              ) AS refunded
         FROM mine m JOIN recent USING (chat_id, message_id)
        ORDER BY m.created_at DESC`,
      [buyerUid, bounded]
    );
    return groupPaidMediaCharges(rows.rows.map((row) => ({
      chatId: row.chatId,
      messageId: row.messageId,
      stage: Number(row.stage) || 0,
      coins: -Number(row.delta),
      refunded: row.refunded === true
    })), { limit: bounded });
  }

  async mediaRefundFor({ buyerUid, messageId } = {}) {
    return this._withTx((c) => this._existingMediaRefundTx(c, { buyerUid, messageId }));
  }

  /** Postgres half of `_mediaRefundStateSync`: the sum, and whether anything is still payable. */
  async _mediaRefundStateTx(c, { buyerUid, messageId }) {
    const res = await c.query(
      `SELECT COUNT(*)::int AS entries, COALESCE(SUM(ABS(delta)), 0)::int AS refunded FROM ledger_entries
       WHERE uid = $1 AND reference_id = $2 AND entry_type IN ('MEDIA_REFUND','MEDIA_TAKEDOWN_REFUND')`,
      [buyerUid, messageId]
    );
    const entries = Number(res.rows[0]?.entries || 0);
    const refunded = Number(res.rows[0]?.refunded || 0);
    return { entries, refunded, closed: entries > 0 && refunded === 0 };
  }

  /** Postgres half of `_refundedSoFarSync`: every coin this buyer has had back for this message. */
  async _refundedSoFarTx(c, { buyerUid, messageId }) {
    return (await this._mediaRefundStateTx(c, { buyerUid, messageId })).refunded;
  }

  /** Postgres half of `_refundedPurchasesInWindowSync`: distinct purchases, same cap rule. */
  async _refundedPurchasesInWindowTx(c, { buyerUid, nowMs = this.now() }) {
    const res = await c.query(
      `SELECT COUNT(DISTINCT (reference_id, uid))::int AS n FROM ledger_entries
       WHERE uid = $1 AND entry_type IN ('MEDIA_TAKEDOWN_REFUND','MEDIA_REFUND') AND created_at > $2`,
      [buyerUid, new Date(nowMs - this.refundPolicy.monthDays * 86_400_000).toISOString()]
    );
    return Number(res.rows[0]?.n || 0);
  }

  async _existingMediaRefundTx(c, { buyerUid, messageId }) {
    const res = await c.query(
      `SELECT entry_type, delta, reference_id, metadata FROM ledger_entries
       WHERE uid = $1 AND reference_id = $2 AND entry_type IN ('MEDIA_REFUND','MEDIA_TAKEDOWN_REFUND')
       ORDER BY created_at ASC`,
      [buyerUid, messageId]
    );
    if (res.rowCount === 0) return null;
    const row = res.rows[res.rowCount - 1];
    const metadata = typeof row.metadata === 'string' ? JSON.parse(row.metadata) : (row.metadata || {});
    return {
      buyerUid,
      sellerUid: metadata.sellerUid || null,
      // Every refund this purchase has had, not only the last row, same as the memory half.
      refundedCoins: res.rows.reduce((total, r) => total + Math.abs(Number(r.delta) || 0), 0),
      recoveredFromSeller: Number(metadata.recoveredFromSeller) || 0,
      absorbedByPlatform: Number(metadata.absorbedByPlatform) || 0,
      referenceId: row.reference_id,
      alreadyRefunded: true
    };
  }

  /**
   * Postgres twin of `_takeFromReservedPayoutSync`: a refund that lands after the earnings were
   * reserved reaches the reserved payout instead of being absorbed by the platform. The request row is
   * locked first, so two refunds landing together cannot both spend the same reserved coins.
   */
  async _takeFromReservedPayoutTx(c, { uid, shortfall, messageId, buyerUid, cause, actorUid = 'system' }) {
    const empty = { taken: 0, request: null, rejected: false, returned: 0, previousAmount: 0 };
    if (!(shortfall > 0)) return empty;
    const res = await c.query(
      `SELECT * FROM payout_requests WHERE uid = $1 AND status IN ('PENDING_REVIEW','APPROVED')
       ORDER BY created_at ASC LIMIT 1 FOR UPDATE`,
      [uid]
    );
    if (res.rowCount === 0) return empty;
    const request = res.rows[0];
    const previousAmount = Number(request.amount_coins) || 0;
    const wRes = await c.query(`SELECT reserved_payout_coins FROM wallet_accounts WHERE uid = $1 FOR UPDATE`, [uid]);
    const reserved = Math.max(0, Number(wRes.rows[0]?.reserved_payout_coins || 0));
    const taken = Math.min(shortfall, previousAmount, reserved);
    if (taken <= 0) return empty;
    const previousStatus = request.status;
    const approvedByUid = previousStatus === 'APPROVED' ? (request.reviewer_uid || null) : null;
    const reduced = previousAmount - taken;
    const terms = payoutTerms(this.economyConfig);
    const minCoins = terms.minPayoutCoins;
    const rejected = reduced < minCoins;
    const returned = rejected ? reduced : 0;
    const newAmount = rejected ? 0 : reduced;
    // The bank transfer is computed from usd_equivalent_cents, so it shrinks with the amount.
    const newUsdCents = Math.floor((newAmount * 100) / terms.coinsPerUsd);
    let newStatus = previousStatus;
    if (rejected) {
      newStatus = 'REJECTED';
      const backToSubAgents = Math.min(Number(request.from_sub_agents_coins) || 0, returned);
      const backToHost = returned - backToSubAgents;
      const wUpd = await c.query(
        `UPDATE wallet_accounts
         SET sub_agents_earnings_coins = sub_agents_earnings_coins + $1,
             sub_agents_earnings_withdrawable_coins = sub_agents_earnings_withdrawable_coins + $1,
             host_earnings_coins = host_earnings_coins + $2,
             host_earnings_withdrawable_coins = host_earnings_withdrawable_coins + $2,
             reserved_payout_coins = GREATEST(0, reserved_payout_coins - $3),
             updated_at = NOW()
         WHERE uid = $4 RETURNING *`,
        [backToSubAgents, backToHost, taken + returned, uid]
      );
      // Same reason as the memory store: the wallet moved, so the ledger has to carry an entry, with
      // its own keys so a minimum rejection is distinguishable from a reviewer's rejection. The
      // request row carries the uid, so a missing wallet here is a broken account, not a crash in
      // the mapper: refuse it plainly, before anything is written.
      if (wUpd.rowCount === 0) {
        throw new CallEngineError('WALLET_NOT_FOUND', 'محفظة الحساب غير موجودة', 404);
      }
      const wAfterMin = this._mapWallet(wUpd.rows[0]);
      if (backToSubAgents > 0) {
        await c.query(
          `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
           VALUES ($1,$2,'WITHDRAWAL_REFUND','AGENCY_EARNINGS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
          [crypto.randomUUID(), uid, backToSubAgents, wAfterMin.subAgentsEarningsCoins, `payout_minreject_ag_${request.id}`, request.id, `رفض تلقائي: المبلغ أقل من الحد الأدنى بعد استرداد، عودة أرباح الوكالة (+${backToSubAgents} نقطة)`, JSON.stringify({ withdrawableCoins: backToSubAgents }),
            this.now()
          ]
        );
      }
      if (backToHost > 0) {
        await c.query(
          `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
           VALUES ($1,$2,'WITHDRAWAL_REFUND','HOST_EARNINGS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
          [crypto.randomUUID(), uid, backToHost, wAfterMin.hostEarningsCoins, `payout_minreject_host_${request.id}`, request.id, `رفض تلقائي: المبلغ أقل من الحد الأدنى بعد استرداد، عودة أرباح المضيف (+${backToHost} نقطة)`, JSON.stringify({ withdrawableCoins: backToHost }),
            this.now()
          ]
        );
      }
    } else {
      await c.query(
        `UPDATE wallet_accounts SET reserved_payout_coins = GREATEST(0, reserved_payout_coins - $1), updated_at = NOW() WHERE uid = $2`,
        [taken, uid]
      );
      if (previousStatus === 'APPROVED') newStatus = 'PENDING_REVIEW';
    }
    const backToReview = previousStatus === 'APPROVED' && newStatus === 'PENDING_REVIEW';
    const adjustment = {
      messageId, buyerUid, cause, amountRemoved: taken, previousAmount, newAmount,
      rejected, returnedToEarnings: returned, previousStatus, approvedByUid, atMs: this.now()
    };
    await c.query(
      `UPDATE payout_requests
       SET amount_coins = $1,
           usd_equivalent_cents = $9,
           status = $2,
           reviewer_uid = $3,
           reviewer_note = $4,
           reviewed_at = $5,
           earliest_review_at = $6,
           refund_adjustments = refund_adjustments || $7::jsonb
       WHERE id = $8`,
      [newAmount, newStatus,
        rejected ? actorUid : null,
        rejected ? 'REFUND_CLAWBACK_BELOW_MINIMUM' : null,
        rejected ? new Date(this.now()).toISOString() : (backToReview ? null : request.reviewed_at),
        backToReview ? new Date(this.now()).toISOString() : request.earliest_review_at,
        JSON.stringify([adjustment]), request.id, newUsdCents]
    );
    await c.query(
      `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'PAYOUT_REQUEST_REFUND_CLAWBACK',$2,$3)`,
      [actorUid, request.id, JSON.stringify({ uid, ...adjustment })]
    );
    return { taken, request: { ...request, amount_coins: newAmount, status: newStatus }, rejected, returned, previousAmount };
  }

  async _refundOneBuyerTx(c, { buyerUid, paid, seller, messageId, actorUid = 'system', cause = 'BUYER_APPROVED' }) {
    // Same target arithmetic as the memory half: `paid` is the cumulative total this purchase should
    // have refunded once this call is done, and only the difference moves. The key carries the
    // target, so a retried sweep computes the same key and pays nothing twice.
    const target = Number(paid) || 0;
    const key = `media_refund_${messageId}_${buyerUid}_${target}`;
    const dup = await c.query(`SELECT 1 FROM ledger_entries WHERE idempotency_key = $1`, [key]);
    if (dup.rowCount > 0) return { ok: false, reason: 'ALREADY_REFUNDED' };
    if (target <= 0 || !seller) return { ok: false, reason: 'NOTHING_TO_REFUND' };
    const payable = target - await this._refundedSoFarTx(c, { buyerUid, messageId });
    if (payable <= 0) return { ok: false, reason: 'ALREADY_REFUNDED' };
    return this._payOneBuyerRefundTx(c, { buyerUid, amount: payable, seller, messageId, actorUid, cause, key, target });
  }

  /** Postgres half of `_payOneBuyerRefundSync`: the money side, once the caller knows what is owed. */
  async _payOneBuyerRefundTx(c, { buyerUid, amount, seller, messageId, actorUid = 'system', cause = 'BUYER_APPROVED', key, target }) {
    const paid = amount;
    // Coins paid back to a deleted account are coins nobody can spend, so the refund is refused
    // rather than credited into a wallet whose owner is gone.
    const buyerRow = await c.query(`SELECT deleted_at FROM users WHERE uid = $1`, [buyerUid]);
    // Same rule as the memory half: a buyer-initiated refund has nowhere to land once the buyer is
    // gone and stays refused, while a takedown still claws the seller back and books what it
    // recovers to platform revenue instead of leaving the purchase reported as owed.
    const buyerDeleted = buyerRow.rowCount > 0 && Boolean(buyerRow.rows[0].deleted_at);
    if (buyerDeleted && cause !== 'TAKEDOWN') return { ok: false, reason: 'BUYER_DELETED' };
    if (buyerDeleted) {
      // Same reason as the memory half, and it has to be a ledger row here because the dedupe check
      // above is a SELECT on idempotency_key. Zero delta: this row records the decision, it does not
      // move a coin.
      const markerWallet = await c.query(`SELECT points_balance FROM wallet_accounts WHERE uid = $1`, [buyerUid]);
      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'MEDIA_TAKEDOWN_REFUND','POINTS',0,$3,$4,$5,$6,$7, to_timestamp($8::double precision/1000))
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [
          crypto.randomUUID(),
          buyerUid,
          Number(markerWallet.rows[0]?.points_balance || 0),
          key,
          messageId,
          'استرداد محتوى مدفوع أُزيل الإشراف (صاحب الحساب محذوف، لم يُضف رصيد)',
          JSON.stringify({ messageId, sellerUid: seller, cause, buyerDeleted: true, marker: true }),
          this.now()
        ]
      );
    }
    // Same rule as the memory half: the cap is about buyer-initiated refunds, not about content the
    // platform removed, and it counts purchases rather than instalments of one.
    // Same backstop as the memory half, counting the same way the verdict does.
    const topUp = await this._refundedSoFarTx(c, { buyerUid, messageId }) > 0;
    if (!topUp && cause !== 'TAKEDOWN'
      && await this._refundedPurchasesInWindowTx(c, { buyerUid }) >= this.refundPolicy.perBuyerPerMonth) {
      return { ok: false, reason: 'MONTHLY_LIMIT' };
    }

    await this._ensureUserTx(c, { uid: seller });
    await this._ensureUserTx(c, { uid: buyerUid });
    const sellerRow = await c.query(
      `SELECT host_earnings_coins, host_earnings_withdrawable_coins FROM wallet_accounts WHERE uid = $1 FOR UPDATE`,
      [seller]
    );
    // What the buyer paid with decides which side of the seller's earnings pays it back: free-funded
    // coins became non-withdrawable earnings, paid coins became withdrawable ones.
    const provenance = await this._mediaPurchaseProvenanceTx(c, { buyerUid, seller, messageId, paid });
    const sellerEarnings = Math.max(0, Number(sellerRow.rows[0]?.host_earnings_coins || 0));
    const sellerWithdrawable = Math.max(0, Number(sellerRow.rows[0]?.host_earnings_withdrawable_coins || 0));
    const fromNonWithdrawable = Math.min(provenance.freePart, Math.max(0, sellerEarnings - sellerWithdrawable));
    // Never convert: a free-funded refund does not reach into earnings that are cash.
    const fromWithdrawableEarnings = Math.min(provenance.paidPart, sellerWithdrawable);
    const reservation = provenance.paidPart > fromWithdrawableEarnings
      ? await this._takeFromReservedPayoutTx(c, {
        uid: seller,
        shortfall: provenance.paidPart - fromWithdrawableEarnings,
        messageId,
        buyerUid,
        cause,
        actorUid
      })
      : { taken: 0, request: null, rejected: false, returned: 0, previousAmount: 0 };
    const fromWithdrawable = fromWithdrawableEarnings + reservation.taken;
    const fromEarningsBuckets = fromNonWithdrawable + fromWithdrawableEarnings;
    const recovered = fromNonWithdrawable + fromWithdrawable;
    const absorbed = paid - recovered;
    const entryType = cause === 'TAKEDOWN' ? 'MEDIA_TAKEDOWN_REFUND' : 'MEDIA_REFUND';
    const label = cause === 'TAKEDOWN'
      ? 'استرداد ثمن محتوى مدفوع أُزيل بالإشراف'
      : cause === 'BUYER_AUTO'
        ? 'استرداد ثمن محتوى مدفوع لم يصل'
        : 'استرداد ثمن محتوى مدفوع بموافقة الإدارة';

    if (!buyerDeleted) {
      const bUpd = await c.query(
        // Same rule as the memory half: the free part of the refund goes back to the free pool, so a
        // refunded free coin cannot be gifted on and withdrawn as cash.
        `UPDATE wallet_accounts
           SET points_balance = points_balance + $1,
               free_coins_remaining = free_coins_remaining + $2,
               updated_at = NOW()
         WHERE uid = $3 RETURNING points_balance`,
        [paid, provenance.freePart, buyerUid]
      );
      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,$3,'POINTS',$4,$5,$6,$7,$8,$9, to_timestamp($10::double precision/1000))`,
        [crypto.randomUUID(), buyerUid, entryType, paid, Number(bUpd.rows[0].points_balance), key, messageId,
          `${label} (+${paid} نقطة)`,
          JSON.stringify({
            messageId, sellerUid: seller, recoveredFromSeller: recovered, absorbedByPlatform: absorbed, cause,
            freePart: provenance.freePart, paidPart: provenance.paidPart,
            recoveredFromNonWithdrawable: fromNonWithdrawable, recoveredFromWithdrawable: fromWithdrawableEarnings,
            recoveredFromReservation: reservation.taken,
            payoutRequestId: reservation.request?.id || null
          }),
          this.now()
          ]
      );
    }
    if (recovered > 0) {
      const sUpd = await c.query(
        `UPDATE wallet_accounts
         SET host_earnings_coins = host_earnings_coins - $1,
             host_earnings_withdrawable_coins = GREATEST(0, host_earnings_withdrawable_coins - $2),
             updated_at = NOW()
         WHERE uid = $3 RETURNING host_earnings_coins`,
        [fromEarningsBuckets, fromWithdrawableEarnings, seller]
      );
      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'MEDIA_TAKEDOWN_CLAWBACK','HOST_EARNINGS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
        [crypto.randomUUID(), seller, -recovered, Number(sUpd.rows[0].host_earnings_coins), `${key}_seller`, messageId,
          `استرداد أرباح محتوى مدفوع (-${recovered} نقطة)`,
          JSON.stringify({
            messageId, buyerUid, cause, freePart: provenance.freePart, paidPart: provenance.paidPart,
            recoveredFromNonWithdrawable: fromNonWithdrawable, recoveredFromWithdrawable: fromWithdrawableEarnings,
            recoveredFromReservation: reservation.taken,
            payoutRequestId: reservation.request?.id || null,
            payoutRequestStatusAfter: reservation.request?.status || null
          }),
          this.now()
          ]
      );
    }
    if (absorbed > 0) {
      await this._ensureUserTx(c, { uid: PLATFORM_TREASURY_UID });
      const tot = await c.query(
        `SELECT COALESCE(SUM(delta), 0) AS total FROM ledger_entries WHERE uid = $1 AND bucket = 'PLATFORM_ABSORBED_REFUNDS'`,
        [PLATFORM_TREASURY_UID]
      );
      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'PLATFORM_ABSORBED_REFUND','PLATFORM_ABSORBED_REFUNDS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
        [crypto.randomUUID(), PLATFORM_TREASURY_UID, absorbed, Number(tot.rows[0].total) + absorbed, `${key}_platform`, messageId,
          `المنصة تحملت فرق استرداد محتوى مدفوع (${absorbed} نقطة)`, JSON.stringify({ messageId, buyerUid, sellerUid: seller, cause }),
          this.now()
          ]
      );
    }
    if (buyerDeleted && recovered > 0) {
      // The coins came out of the seller's earnings for content the platform removed and there is no
      // buyer wallet to pay them into, so they land in platform revenue instead of vanishing.
      await this._creditPlatformRevenueTx(c, {
        amount: recovered,
        idempotencyKey: `${key}_recovered`,
        referenceId: messageId,
        description: `محتوى مدفوع أُزيل الإشراف واستُرد من البائع (${recovered} نقطة)`,
        metadata: { messageId, buyerUid, sellerUid: seller, cause, buyerDeleted: true }
      });
    }
    await c.query(
      `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,$2,$3,$4)`,
      [actorUid, cause === 'TAKEDOWN' ? 'PAID_MEDIA_TAKEDOWN_REFUND' : 'PAID_MEDIA_BUYER_REFUND', buyerUid,
        JSON.stringify({ messageId, sellerUid: seller, refunded: buyerDeleted ? 0 : paid, recoveredFromSeller: recovered, absorbedByPlatform: absorbed, cause, buyerDeleted })]
    );
    return {
      ok: true,
      refund: {
        buyerUid, sellerUid: seller,
        refundedCoins: buyerDeleted ? 0 : paid,
        ...(buyerDeleted ? { buyerDeleted: true, recoveredCoins: recovered } : {}),
        recoveredFromSeller: recovered, absorbedByPlatform: absorbed,
        ...(reservation.request
          ? { recoveredFromReservation: reservation.taken, payoutRequestId: reservation.request.id }
          : {})
      }
    };
  }

  async _paidMediaPurchaseTx(c, { buyerUid, messageId, sellerUid = null }) {
    const rows = await c.query(
      `SELECT delta, metadata, created_at FROM ledger_entries
       WHERE uid = $1 AND entry_type = 'GIFT_SENT' AND starts_with(COALESCE(metadata->>'giftId', ''), $2)`,
      [buyerUid, `media_${messageId}`]
    );
    let paid = 0;
    let paidAtMs = null;
    let seller = sellerUid;
    for (const r of rows.rows) {
      const meta = typeof r.metadata === 'string' ? JSON.parse(r.metadata) : (r.metadata || {});
      if (!giftIdBelongsToMedia(meta.giftId, messageId)) continue;
      paid += Math.abs(Number(r.delta) || 0);
      const at = new Date(r.created_at).getTime();
      if (paidAtMs === null || at < paidAtMs) paidAtMs = at;
      seller = seller || meta.recipientUid || null;
    }
    return {
      paid,
      paidAtMs: paidAtMs ?? this.now(),
      seller,
      // Same rule as the memory half: anything back is not everything back, and a purchase closed
      // by an entry with no credit has nothing payable left on it.
      alreadyRefunded: paid > 0 && (await this._refundedSoFarTx(c, { buyerUid, messageId }) >= paid
        || (await this._mediaRefundStateTx(c, { buyerUid, messageId })).closed)
    };
  }

  async requestPaidMediaRefund({ buyerUid, messageId, sellerUid = null, deliveryFailed = false, undeliveredCoins = null, recoveryTargetCoins = null }) {
    return this._withTx(async (c) => {
      const purchase = await this._paidMediaPurchaseTx(c, { buyerUid, messageId, sellerUid });
      // Same arithmetic as the memory store: refund what was not delivered, capped at what is still
      // unrefunded, and hand the cumulative target to the refund path.
      const refundedSoFar = await this._refundedSoFarTx(c, { buyerUid, messageId });
      const owedCoins = Number(undeliveredCoins);
      const owed = deliveryFailed && Number.isFinite(owedCoins) && owedCoins > 0
        ? Math.min(owedCoins, Math.max(0, purchase.paid - refundedSoFar))
        : null;
      const refundTarget = recoveryTargetCoins === null
        ? (owed === null ? purchase.paid : refundedSoFar + owed)
        : Math.min(purchase.paid, Math.max(0, Number(recoveryTargetCoins) || 0));
      const refundState = await this._mediaRefundStateTx(c, { buyerUid, messageId });
      // A purchase nobody paid for is not "already refunded": it is refused as nothing to refund.
      const fullyRefunded = purchase.paid > 0 && (refundState.closed || refundedSoFar >= (recoveryTargetCoins ?? purchase.paid));
      const nowMs = this.now();
      // Distinct purchases, not refund entries, same as the memory half.
      const refundsInWindow = await this._refundedPurchasesInWindowTx(c, { buyerUid, nowMs });
      const verdict = refundEligibility({
        paidCoins: purchase.paid,
        paidAtMs: purchase.paidAtMs,
        nowMs,
        refundsInWindow,
        alreadyRefunded: fullyRefunded,
        purchaseAlreadyRefunded: refundedSoFar > 0 || refundState.closed,
        windowHours: this.refundPolicy.windowHours,
        perBuyerPerMonth: this.refundPolicy.perBuyerPerMonth,
        deliveryFailed
      });
      if (!verdict.eligible) {
        // Same answer as the memory store: a refund that already happened is reported, not refused.
        if (verdict.reason === 'ALREADY_REFUNDED') {
          const credited = await this._existingMediaRefundTx(c, { buyerUid, messageId });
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
        const out = await this._refundOneBuyerTx(c, {
          buyerUid, paid: refundTarget, seller: purchase.seller, messageId, actorUid: buyerUid, cause: 'BUYER_AUTO'
        });
        if (!out.ok) {
          return { messageId, status: 'REFUSED', reason: out.reason, message: PAID_MEDIA_REFUND_MESSAGES[out.reason] };
        }
        return { messageId, status: 'REFUNDED', reason: verdict.reason, refund: out.refund, message: PAID_MEDIA_REFUND_MESSAGES.DELIVERY_FAILED };
      }
      const pending = await c.query(
        `SELECT id FROM media_refund_requests WHERE message_id = $1 AND buyer_uid = $2 AND status = 'PENDING' LIMIT 1`,
        [messageId, buyerUid]
      );
      if (pending.rowCount > 0) {
        return { messageId, status: 'PENDING', requestId: pending.rows[0].id, message: PAID_MEDIA_REFUND_MESSAGES.NEEDS_REVIEW };
      }
      const id = `refund_${crypto.randomUUID()}`;
      await c.query(
        `INSERT INTO media_refund_requests (id, message_id, buyer_uid, seller_uid, coins, paid_at, status)
         VALUES ($1,$2,$3,$4,$5,$6,'PENDING')`,
        // The cumulative target, not a delta: the decision pays what is still owed when it runs.
        [id, messageId, buyerUid, purchase.seller, refundTarget, new Date(purchase.paidAtMs).toISOString()]
      );
      return { messageId, status: 'PENDING', requestId: id, message: PAID_MEDIA_REFUND_MESSAGES.NEEDS_REVIEW };
    });
  }

  _mapMediaRefundRequest(r) {
    return {
      id: r.id,
      messageId: r.message_id,
      buyerUid: r.buyer_uid,
      sellerUid: r.seller_uid,
      coins: Number(r.coins),
      paidAtMs: r.paid_at ? new Date(r.paid_at).getTime() : null,
      status: r.status,
      createdAtMs: new Date(r.created_at).getTime(),
      decidedAtMs: r.decided_at ? new Date(r.decided_at).getTime() : null,
      reviewerUid: r.reviewer_uid,
      note: r.note || ''
    };
  }

  async getPaidMediaRefundRequest({ requestId } = {}) {
    const id = String(requestId || '').trim();
    if (!id) return null;
    return this._withTx(async (c) => {
      const res = await c.query(`SELECT * FROM media_refund_requests WHERE id = $1`, [id]);
      return res.rowCount === 0 ? null : this._mapMediaRefundRequest(res.rows[0]);
    });
  }

  async listPaidMediaRefundRequests(status = 'PENDING', { limit = ADMIN_PAGE_DEFAULT } = {}) {
    // The limit has to be a bound parameter, not a number pasted into the text: sending it as a
    // second parameter to a statement with one placeholder makes Postgres refuse the whole query
    // ("bind message supplies 2 parameters, but prepared statement requires 1"), so the admin
    // refund queue answered 500 every time it was asked for a status.
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || ADMIN_PAGE_DEFAULT));
    const params = status ? [status, safeLimit] : [safeLimit];
    const res = await this._withTx(async (c) => c.query(
      `SELECT * FROM media_refund_requests ${status ? 'WHERE status = $1' : ''} ORDER BY created_at DESC LIMIT $${status ? 2 : 1}`,
      params
    ));
    return { rows: res.rows.map((r) => this._mapMediaRefundRequest(r)), status };
  }

  async decidePaidMediaRefund({ requestId, reviewerUid, approve = false, note = '', auditDetails = null }) {
    return this._withTx(async (c) => {
      const res = await c.query(`SELECT * FROM media_refund_requests WHERE id = $1 FOR UPDATE`, [requestId]);
      if (res.rowCount === 0) throw new CallEngineError('REFUND_REQUEST_NOT_FOUND', 'طلب الاسترداد غير موجود', 404);
      const request = res.rows[0];
      if (request.status !== 'PENDING') return { duplicate: true, request: this._mapMediaRefundRequest(request) };
      let refund = null;
      let status = approve ? 'APPROVED' : 'REJECTED';
      let storedNote = String(note || '');
      if (approve) {
        const out = await this._refundOneBuyerTx(c, {
          buyerUid: request.buyer_uid,
          paid: Number(request.coins),
          seller: request.seller_uid,
          messageId: request.message_id,
          actorUid: reviewerUid,
          cause: 'BUYER_APPROVED'
        });
        if (!out.ok) {
          // Already refunded is not a failure when the ledger holds that refund: a policy removal
          // sweeps every buyer first, so the buyer whose request this is was paid by the sweep.
          const existing = out.reason === 'ALREADY_REFUNDED'
            ? await this._existingMediaRefundTx(c, { buyerUid: request.buyer_uid, messageId: request.message_id })
            : null;
          if (existing) {
            refund = existing;
          } else {
            // A buyer who deleted their account cannot be paid back into it, and the request must
            // not sit in the queue: it closes as cancelled with the reason on it.
            status = out.reason === 'BUYER_DELETED' ? 'CANCELLED' : 'FAILED';
            storedNote = String(note || out.reason);
          }
        } else {
          refund = out.refund;
        }
      }
      const upd = await c.query(
        `UPDATE media_refund_requests SET status = $1, note = $2, reviewer_uid = $3, decided_at = NOW() WHERE id = $4 RETURNING *`,
        [status, storedNote, reviewerUid, requestId]
      );
      if (auditDetails) {
        await c.query(
          `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,$2,$3,$4)`,
          [reviewerUid, 'PAID_MEDIA_REFUND_DECISION', request.buyer_uid,
            JSON.stringify({ requestId, messageId: request.message_id, approve: Boolean(approve), ...auditDetails })]
        );
      }
      // Same shape the queue returns, so the caller reads one contract whichever store answered.
      return { request: this._mapMediaRefundRequest(upd.rows[0]), refund };
    });
  }

  async processVoidedPurchase({ purchaseToken, reason = 'PLAY_STORE_REFUND', actorUid = 'system' }) {
    return this._withTx(async (c) => {
      const res = await c.query(`SELECT * FROM iap_transactions WHERE purchase_token = $1 FOR UPDATE`, [purchaseToken]);
      if (res.rowCount === 0) {
        throw new CallEngineError('IAP_NOT_FOUND', 'عملية الشراء غير موجودة', 404);
      }
      const tx = res.rows[0];
      if (tx.is_voided) {
        return { duplicate: true, alreadyVoided: true, purchaseToken, uid: tx.uid };
      }

      await c.query(
        `UPDATE iap_transactions SET is_voided = TRUE, voided_at = NOW(), voided_reason = $1 WHERE purchase_token = $2`,
        [reason, purchaseToken]
      );

      const { wallet } = await this._ensureUserTx(c, { uid: tx.uid });
      const bonusRes = await c.query(`SELECT delta FROM ledger_entries WHERE idempotency_key = $1`, [`iap_bonus_${purchaseToken}`]);
      const coinsToClawback = Number(tx.coins_credited) + Number(bonusRes.rows[0]?.delta || 0);
      // Paid coins come out first, then free ones, and only what neither pool can cover becomes debt.
      const paidAvailable = Math.max(0, wallet.pointsBalance - (wallet.freeCoinsRemaining || 0));
      const clawedPaid = Math.min(paidAvailable, coinsToClawback);
      const clawedFree = Math.min(wallet.freeCoinsRemaining || 0, coinsToClawback - clawedPaid);
      const deductedFromBalance = clawedPaid + clawedFree;
      const addedDebt = coinsToClawback - deductedFromBalance;

      const upd = await c.query(
        `UPDATE wallet_accounts
         SET points_balance = points_balance - $1,
             free_coins_remaining = GREATEST(0, free_coins_remaining - $2),
             debt_coins = debt_coins + $3,
             updated_at = NOW()
         WHERE uid = $4
         RETURNING *`,
        [deductedFromBalance, clawedFree, addedDebt, tx.uid]
      );
      const updatedWallet = this._mapWallet(upd.rows[0]);

      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'REFUND_CLAWBACK','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
        [
          crypto.randomUUID(),
          tx.uid,
          -deductedFromBalance,
          updatedWallet.pointsBalance,
          `clawback_${purchaseToken}`,
          purchaseToken,
          `استرداد مشتريات Google Play (-${coinsToClawback} نقطة)`,
          JSON.stringify({ purchaseToken, reason, coinsToClawback, deductedFromBalance, clawedPaid, clawedFree, addedDebt, totalDebtCoins: updatedWallet.debtCoins }),
          this.now()
        ]
      );

      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details)
         VALUES ($1, 'IAP_PURCHASE_VOIDED', $2, $3)`,
        [actorUid, purchaseToken, JSON.stringify({ subjectUid: tx.uid, coinsClawedBack: coinsToClawback, deductedFromBalance, addedDebt, reason })]
      );

      if (addedDebt > 0) {
        await c.query(
          `INSERT INTO audit_logs (actor_uid, action, target_id, details)
           VALUES ('system', 'REFUND_CLAWBACK_DEBT', $1, $2)`,
          [tx.uid, JSON.stringify({ debtCoins: updatedWallet.debtCoins, addedDebt, purchaseToken })]
        );
      }

      const gifts = await c.query(
        `SELECT DISTINCT COALESCE(metadata->>'recipientUid', reference_id) AS recipient_uid FROM ledger_entries WHERE uid = $1 AND entry_type = 'GIFT_SENT'`,
        [tx.uid]
      );
      for (const row of gifts.rows) {
        if (row.recipient_uid) {
          await c.query(
            `INSERT INTO audit_logs (actor_uid, action, target_id, details)
             VALUES ('system', 'HOST_EARNINGS_REVIEW_FLAGGED', $1, $2)`,
            [row.recipient_uid, JSON.stringify({ buyerUid: tx.uid, reason: 'PURCHASE_REFUNDED_BY_BUYER', purchaseToken })]
          );
        }
      }

      return {
        ok: true,
        uid: tx.uid,
        purchaseToken,
        coinsClawedBack: coinsToClawback,
        deductedFromBalance,
        addedDebt,
        debtCoins: updatedWallet.debtCoins
      };
    });
  }

  /**
   * The same snapshot, read in pages instead of all at once.
   *
   * exportReconciliationSnapshot reads every wallet, every ledger row, every hold and every payout
   * into one array in one statement, under PG_STATEMENT_TIMEOUT_MS (5 s by default). That is the only
   * path that detects ledger drift, and at the size this platform is aimed at it is an out-of-memory
   * risk - the one control that proves the books balance is the one that stops working first.
   *
   * This reads the same four tables through server-side cursors, one batch at a time, inside a
   * READ ONLY REPEATABLE READ transaction: every page is the same instant, so a gift that lands
   * mid-pass cannot be read as drift, and memory is one batch instead of the whole ledger. Each FETCH
   * is its own statement, so the 5 s statement timeout still applies per batch rather than being
   * lifted for the whole pass.
   *
   * It holds one connection for the duration of the pass. That is the deliberate trade: the daily
   * reconcile is one long-lived reader against many small writers, which is cheaper for the pool than
   * the same work in a single query that cannot be paged.
   */
  async streamReconciliationSnapshot({ batchSize = 500, onBatch } = {}) {
    if (typeof onBatch !== 'function') {
      throw new Error('streamReconciliationSnapshot needs onBatch(kind, rows)');
    }
    const size = Math.min(5000, Math.max(1, Math.floor(Number(batchSize) || 500)));
    const client = await this.pool.connect();
    const declared = [];
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      // Order matters to the verifier: the wallet check replays the ledger, so the ledger tables are
      // streamed first and wallets last. Each table is still one pass with one cursor.
      const sources = [
        {
          kind: 'ledgerEntries',
          // Ordered by the serial key the table already has: the cursor needs a stable order, and
          // entry_uuid's unique index would mean a second index scan for no benefit.
          sql: 'SELECT * FROM ledger_entries ORDER BY id',
          map: (e) => ({
            entryUuid: e.entry_uuid,
            uid: e.uid,
            entryType: e.entry_type,
            bucket: e.bucket,
            delta: Number(e.delta),
            balanceAfter: Number(e.balance_after),
            metadata: e.metadata ?? null
          })
        },
        { kind: 'holds', sql: 'SELECT * FROM ledger_holds ORDER BY hold_id', map: (r) => this._mapHold(r) },
        // Wallets last: see the note above the sources.
        {
          kind: 'payoutRequests',
          sql: `SELECT p.*, u.deleted_at FROM payout_requests p LEFT JOIN users u ON u.uid = p.uid ORDER BY p.id`,
          map: (r) => this._mapPayoutRequest(r)
        },
        { kind: 'wallets', sql: 'SELECT * FROM wallet_accounts ORDER BY uid', map: (r) => this._mapWallet(r) }
      ];
      let rows = 0;
      for (const source of sources) {
        const cursor = `recon_${source.kind}`;
        await client.query(`DECLARE ${cursor} NO SCROLL CURSOR FOR ${source.sql}`);
        declared.push(cursor);
        for (;;) {
          const page = await client.query(`FETCH FORWARD ${size} FROM ${cursor}`);
          const pageRows = page.rows || [];
          if (pageRows.length === 0) break;
          await onBatch(source.kind, pageRows.map(source.map));
          rows += pageRows.length;
          if (pageRows.length < size) break;
        }
        await client.query(`CLOSE ${cursor}`);
      }
      await client.query('COMMIT');
      return { ok: true, rows, batchSize: size, tables: sources.map((s) => s.kind) };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      // The caller must see this as "the pass did not finish", never as "nothing to report": a
      // reconcile that silently reads as a pass is worse than one that fails loudly.
      throw err;
    } finally {
      client.release();
    }
  }

  async exportReconciliationSnapshot() {
    return this._withTx(async (c) => {
      const wRes = await c.query(`SELECT * FROM wallet_accounts`);
      const lRes = await c.query(`SELECT * FROM ledger_entries`);
      const hRes = await c.query(`SELECT * FROM ledger_holds`);
      const pRes = await c.query(
        `SELECT p.*, u.deleted_at FROM payout_requests p LEFT JOIN users u ON u.uid = p.uid`
      );
      return {
        wallets: wRes.rows.map((w) => this._mapWallet(w)),
        ledgerEntries: lRes.rows.map((e) => ({
          entryUuid: e.entry_uuid,
          uid: e.uid,
          entryType: e.entry_type,
          bucket: e.bucket,
          delta: Number(e.delta),
          balanceAfter: Number(e.balance_after),
          // The provenance replays read the metadata of each row; without it a Postgres snapshot
          // could never agree with its own wallets.
          metadata: e.metadata ?? null
        })),
        holds: hRes.rows.map((h) => this._mapHold(h)),
        payoutRequests: pRes.rows.map((p) => this._mapPayoutRequest(p))
      };
    });
  }
}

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
 * The role and contract fields an admin edit can change, as they stood before the write.
 *
 * The audit row for ADMIN_UPDATE_USER_ROLES recorded only the state after the change, so a promotion
 * and a demotion produced the same shape of row and the previous role could not be recovered from the
 * trail at all. A snapshot is returned rather than the account itself, so a later write cannot rewrite
 * the history of an earlier one, and the field list lives in one place so both stores record the same
 * facts. It sits at the end of the module because both stores above use it and nothing else does.
 */
function roleAuditSnapshot(user) {
  return {
    isAgent: Boolean(user.isAgent),
    isHost: Boolean(user.isHost),
    isAdmin: Boolean(user.isAdmin),
    adminRole: user.adminRole || 'NONE',
    agentCommissionPercent: user.agentCommissionPercent ?? null,
    primaryCutPercent: user.primaryCutPercent ?? null,
    hostCommissionPercent: user.hostCommissionPercent ?? null,
    agencyName: user.agencyName || null
  };
}

/**
 * Whether two call-config values are the same, by content rather than by identity.
 *
 * `AuthoritativeCallEngine.getConfig()` copies `exemptUserIds` and `blockedUserIds` into new arrays
 * on every call, and `updateConfig()` returns another `getConfig()`, so the snapshot before a save
 * and the snapshot after it never share array identity. Comparing with `!==` therefore marked both
 * lists as changed on every save - including a save that changed nothing - and the trail filled
 * with rows saying `[]` moved to `[]`, which is worse than no row: it reads like an edit that never
 * happened. Arrays compare by content, in either order, because a reordered list is not an edit
 * an operator made. It sits at the end of the module because both stores above use it and nothing
 * else does.
 */
function sameConfigValue(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    const normalize = (list) => list.map((item) => JSON.stringify(item)).sort();
    const left = normalize(a);
    const right = normalize(b);
    return left.every((item, index) => item === right[index]);
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return a === b;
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

/**
 * A user row that must already exist, read without creating one.
 *
 * The admin call's reviewer is the authenticated caller, so the row should be there; the ensure
 * that used to read it created one for a uid that was never seen, before a refusal that then threw
 * FORBIDDEN_AGENCY_SCOPE. The target cannot use this - an admin call still creates its target on
 * first touch, which is why that one is resolved by `adminTargetRow` and created in the write
 * phase - but a reviewer is never something this call brings into existence.
 */
// The one actor a status change may name without an account: the automatic report threshold bans a
// target from a report count, not from a session. It is a closed set of one, so a caller cannot
// invent a second name and skip the reviewer lookup with it.
const SYSTEM_REVIEWERS = new Set(['system_report_threshold']);

function isSystemReviewer(uid) {
  return SYSTEM_REVIEWERS.has(String(uid || '').trim());
}

// The Postgres half of requireUserRow: the reviewer is the authenticated caller, and a call that
// reads it must not bring it into existence. The twin used _ensureUserTx here, so the same refused
// call answered FORBIDDEN_AGENCY_SCOPE on this store and wrote a users row that only the rollback
// took back - a refusal that depends on a rollback is not the same thing as a refusal.
async function requireUserRowTx(client, uid) {
  const safeUid = String(uid || '').trim();
  if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
  const res = await client.query(`SELECT * FROM users WHERE uid = $1`, [safeUid]);
  if (res.rowCount === 0) throw new CallEngineError('USER_NOT_FOUND', 'لا يوجد حساب بهذا المعرّف.', 404);
  return res.rows[0];
}

function requireUserRow(users, uid) {
  const safeUid = String(uid || '').trim();
  if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
  const user = users.get(safeUid);
  if (!user) throw new CallEngineError('USER_NOT_FOUND', 'لا يوجد حساب بهذا المعرّف.', 404);
  return user;
}

/**
 * How long a refusal has left to wait, as the person reads it.
 *
 * Built from the number rather than from a set of sentences that happen to cover the cases someone
 * tried: one minute, two, or a count, and the same three forms for hours and again for days. A day is
 * the ceiling these windows can produce, so "يوم واحد" is the longest phrase that can come out of it
 * today; the plural day forms are here so that a window which grows cannot put "48 ساعة" in front of
 * a person, and a 25th hour would mean the number going in was wrong, not that the copy was.
 *
 * The copy is Egyptian colloquial like the rest of the app's sentences, which is why the dual is
 * spelled out rather than written as a numeral.
 */
function formatAgeWaitPhrase(remainingMs) {
  const ms = Math.max(0, Number(remainingMs) || 0);
  // Under a minute there is no whole number to say, and "0 دقيقة" would be a refusal that reads as
  // no wait at all. Saying less than a minute is the honest form and it is still a wait.
  if (ms < 60_000) return 'أقل من دقيقة';
  const minutes = Math.ceil(ms / 60_000);
  if (minutes === 1) return 'دقيقة واحدة';
  if (minutes === 2) return 'دقيقتين';
  if (minutes <= 10) return `${minutes} دقائق`;
  if (minutes < 60) return `${minutes} دقيقة`;
  const hours = Math.ceil(minutes / 60);
  if (hours === 1) return 'ساعة واحدة';
  if (hours === 2) return 'ساعتين';
  if (hours <= 10) return `${hours} ساعات`;
  if (hours < 24) return `${hours} ساعة`;
  const days = Math.ceil(ms / 86_400_000);
  if (days === 1) return 'يوم واحد';
  if (days === 2) return 'يومين';
  if (days <= 10) return `${days} أيام`;
  return `${days} يوم`;
}

// One sentence per refusal, all three built from the same phrase so no two refusals can drift. A
// store that stops calling these says something else, and the parity case in
// ageVerificationWaitMessage.test.js is what notices.
function ageCooldownSentence(remainingMs) {
  return `يمكن إعادة تقديم طلب التحقق بعد ${formatAgeWaitPhrase(remainingMs)}.`;
}
function ageRateLimitedSentence(remainingMs) {
  return `تم تكرار محاولات التحقق من العمر. يمكنك المحاولة مرة أخرى بعد ${formatAgeWaitPhrase(remainingMs)}.`;
}
// The correction limit was the one age refusal left that named no time while carrying one: it said
// "after the waiting period ends", up to a day of it, and the client shows this sentence and nothing
// else. Same builder, so the wait it now states is the same nextAvailableAtMs it sends.
function ageCorrectionLimitedSentence(remainingMs) {
  return `تم تكرار محاولات تصحيح تاريخ الميلاد. يمكنك المحاولة مرة أخرى بعد ${formatAgeWaitPhrase(remainingMs)}.`;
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

// Keep the existing debit key on the row the old writer would name. A second debit gets its own
// disjoint namespace only when both buckets moved; the transfer and treasury keys never change.
function coinTransferDebits({ uid, key, fromHost, fromAgency, wallet, rate, usdCents }) {
  return [
    ['AGENCY_EARNINGS', fromAgency, wallet.subAgentsEarningsCoins, fromHost > 0 ? 'coin-transfer-agency-debit' : 'coin-transfer-debit'],
    ['HOST_EARNINGS', fromHost, wallet.hostEarningsCoins, 'coin-transfer-debit']
  ].filter(([, amount]) => amount > 0).map(([bucket, amount, balanceAfter, prefix]) => ({
    bucket,
    delta: -amount,
    balanceAfter,
    idempotencyKey: `${prefix}:${uid}:${key}`,
    metadata: { rateCoinsPerUsd: rate, usdCents, withdrawableCoins: amount,
      fromHostCoins: bucket === 'HOST_EARNINGS' ? amount : 0,
      fromAgencyCoins: bucket === 'AGENCY_EARNINGS' ? amount : 0 }
  }));
}

// Recovery provenance is part of the charge itself. There is no second write that can be lost
// after money moves. The published chat message records which stages actually reached the buyer.
function mediaRecoveryCharges(rows, { buyerUid, chatId, messageId }) {
  return rows.flatMap((row) => {
    if (row.uid !== buyerUid || row.entryType !== 'GIFT_SENT') return [];
    const { mediaRecovery } = row.metadata || {};
    if (mediaRecovery?.chatId !== chatId || mediaRecovery.messageId !== messageId) return [];
    return [{ stage: mediaRecovery.stage, coins: -Number(row.delta) }];
  });
}

/**
 * How many purchases one recovery read may answer with.
 *
 * A bound, not a policy, and the same size as the app's own record of these debts
 * (`PaidMediaChargedLedger.MAX_IDS`): a buyer owed more than fifty refunds at once is a support
 * case, and the read is answering a screen that can only show one chat's messages at a time. The
 * newest purchases are the ones kept, because a refund window runs from the purchase.
 */
const PAID_MEDIA_RECOVERY_LIST_LIMIT = 50;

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

/**
 * Charge rows to one purchase per message, keeping the order they arrived in and the stages that
 * paid for each. Both stores end here, so the memory and Postgres answers are the same shape.
 */
function groupPaidMediaCharges(rows, { limit = PAID_MEDIA_RECOVERY_LIST_LIMIT } = {}) {
  const purchases = new Map();
  for (const row of rows) {
    const key = `${row.chatId}|${row.messageId}`;
    const found = purchases.get(key);
    if (found) {
      found.charges.push({ stage: row.stage, coins: row.coins });
      found.refunded = found.refunded || row.refunded === true;
      continue;
    }
    purchases.set(key, {
      chatId: row.chatId,
      messageId: row.messageId,
      charges: [{ stage: row.stage, coins: row.coins }],
      refunded: row.refunded === true
    });
  }
  return Array.from(purchases.values()).slice(0, Math.max(1, Number(limit) || PAID_MEDIA_RECOVERY_LIST_LIMIT));
}

/**
 * Whether a profile is hidden from this caller.
 *
 * The same question firestore.rules answers for a direct read of users/{uid}: a PRIVATE_HIDDEN
 * profile is readable by its owner and by staff, and by nobody else. The public profile API is the
 * other door to the same document - display name, rank and the gifts an account received - and it
 * answered every signed-in account whatever the setting said, so a user who chose "completely
 * hidden" was hidden in the app's lists and still served by the API that the profile screen and the
 * gift feed call. Unknown uids keep the answer they had (nothing is hidden about a row that does not
 * exist), and the owner always sees their own.
 *
 * Declared at the end of the module so no line above moves: docs cite this file by line number.
 */
function isProfileHiddenFrom(user, { viewerUid = null, viewerIsStaff = false } = {}) {
  if (!user) return false;
  if (String(user.profileVisibility || 'PUBLIC').toUpperCase() !== 'PRIVATE_HIDDEN') return false;
  if (viewerIsStaff) return false;
  return !(viewerUid && String(viewerUid) === String(user.uid));
}
