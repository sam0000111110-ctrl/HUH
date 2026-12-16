/* eslint-disable no-control-regex */
import crypto from 'node:crypto';
import { normalizeAdminRole } from '../authMiddleware.js';
import { CallEngineError } from '../callEngine.js';
import { LEADERBOARD_LIMITS, resolveRankTier } from '../ranks.js';
import { BAN_OR_SUSPEND_ACTIONS } from '../adminAuthority.js';
import { DELIVERED_PAID_SCOPE } from '../mediaQuota.js';

export const MIN_PLATFORM_PERCENT = 15;
// The primary agent's cut of an agent's commission share, per primary account (migration 044).
// Sam's model: one rate per primary, set from the admin panel, and the primary takes a small
// percentage of what each agent under him earns.
export const DEFAULT_PRIMARY_CUT_PERCENT = 10;
export const MAX_PRIMARY_CUT_PERCENT = 50;
export const COINS_PER_USD = 250; // $0.0040/coin < net Play proceeds on cheapest pack ($0.004515/coin after 30% Google cut)
export const MIN_PAYOUT_COINS = 500;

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

export {
  normalizePayoutHoldHours,
  TOP_GIFTS_IN_STREAM_TOTALS,
  GIFT_EVENT_PUBLIC_SQL,
  isPublicGiftEvent,
  sanitizePhoneNumber,
  startOfUtcDay,
  resolveRankGiftDiscountEnabled,
  resolveAgenciesEnabled,
  resolveFirstPurchaseBonusPercent,
  shapeLeaderboardEntry,
  shapeLeaderboardResponse,
  clampLeaderboardLimit,
  normalizeGiftFeedCursor,
  generateReferralCode,
  hashDeviceId,
  requireDeviceHash,
  VALID_USER_STATUSES,
  validateCommissionPair,
  sanitizeSpendDescription,
  cleanSafetyReference,
  payoutTerms,
  assertActionAppliesToReport,
  assertSamePayoutAttempt,
  MAX_OPEN_AGENCY_INVITES,
  resolveAgencyInviteTtlMs,
  normalizeInvitePhone,
  normalizeInviteEmail,
  normalizeInviteContact,
  normalizeInviteRate,
  publicAgencyInvite
};
