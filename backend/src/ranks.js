// Account ranks: one tier per account, computed on the server from what the account has
// actually done. Nothing here trusts a client number; the score is arithmetic over ledger
// and activity counters the server already owns.
//
// The three inputs the user asked for are all present:
//   * purchases  - coins the account has ever had credited into its wallet
//   * spending   - coins the account has ever spent
//   * activity   - gifts sent and received, and calls completed

export const DEFAULT_RANK_WEIGHTS = Object.freeze({
  purchasedCoins: 1,
  spentCoins: 2,
  giftSent: 5,
  giftReceived: 3,
  callCompleted: 4
});

export const DEFAULT_RANK_TIERS = Object.freeze([
  Object.freeze({ tier: 'BRONZE', name: 'برونزي', nameEn: 'Bronze', minScore: 0 }),
  Object.freeze({ tier: 'SILVER', name: 'فضي', nameEn: 'Silver', minScore: 500 }),
  Object.freeze({ tier: 'GOLD', name: 'ذهبي', nameEn: 'Gold', minScore: 2_000 }),
  Object.freeze({ tier: 'PLATINUM', name: 'بلاتيني', nameEn: 'Platinum', minScore: 6_000 }),
  Object.freeze({ tier: 'DIAMOND', name: 'ألماسي', nameEn: 'Diamond', minScore: 15_000 }),
  Object.freeze({ tier: 'LEGEND', name: 'أسطوري', nameEn: 'Legend', minScore: 40_000 })
]);

export const RANK_LIMITS = Object.freeze({ maxTiers: 12, maxScore: 1_000_000_000 });

/**
 * The creator leaderboard is a page over the same score, so it needs bounds: a page size the
 * caller cannot push past, and a floor under which a "top creators" list would rank one or two
 * accounts and call it a ranking. Below the floor the card says there are not enough creators
 * yet instead of inventing positions.
 */
export const LEADERBOARD_LIMITS = Object.freeze({ defaultLimit: 20, maxLimit: 50, minimumRanked: 3 });

/**
 * Rank had no reward: it rendered as a chip and bought the account nothing. Each tier above
 * the first now takes 2% off the listed price of a gift, up to 10%. It is derived from the
 * tier's position, so an admin-defined tier set keeps working.
 */
export const GIFT_DISCOUNT_MAX_PERCENT = 10;

export function giftDiscountPercentForIndex(index) {
  const position = Math.floor(Number(index) || 0);
  if (position <= 0) return 0;
  return Math.min(GIFT_DISCOUNT_MAX_PERCENT, Math.min(RANK_LIMITS.maxTiers, position) * 2);
}

function nonNegativeInt(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** The score that decides a tier. Pure arithmetic, so it can be tested without a store. */
export function computeRankScore({
  purchasedCoins = 0,
  spentCoins = 0,
  giftsSent = 0,
  giftsReceived = 0,
  callsCompleted = 0
} = {}, weights = DEFAULT_RANK_WEIGHTS) {
  const score =
    nonNegativeInt(purchasedCoins) * nonNegativeInt(weights.purchasedCoins) +
    nonNegativeInt(spentCoins) * nonNegativeInt(weights.spentCoins) +
    nonNegativeInt(giftsSent) * nonNegativeInt(weights.giftSent) +
    nonNegativeInt(giftsReceived) * nonNegativeInt(weights.giftReceived) +
    nonNegativeInt(callsCompleted) * nonNegativeInt(weights.callCompleted);
  return Math.min(RANK_LIMITS.maxScore, score);
}

export function validateRankTiers(tiers) {
  if (!Array.isArray(tiers) || tiers.length === 0) throw new Error('EMPTY_RANK_TIERS');
  if (tiers.length > RANK_LIMITS.maxTiers) throw new Error('TOO_MANY_RANK_TIERS');
  const normalized = tiers.map((t) => {
    const tier = String(t?.tier || '').trim().toUpperCase();
    if (!/^[A-Z0-9_]{3,24}$/.test(tier)) throw new Error('INVALID_TIER_NAME');
    const name = String(t?.name || '').trim();
    if (!name) throw new Error('INVALID_TIER_LABEL');
    const minScore = Number(t?.minScore);
    if (!Number.isInteger(minScore) || minScore < 0 || minScore > RANK_LIMITS.maxScore) {
      throw new Error('INVALID_TIER_MIN_SCORE');
    }
    return {
      tier,
      name: name.slice(0, 40),
      nameEn: String(t?.nameEn || '').trim().slice(0, 40),
      minScore
    };
  });
  normalized.sort((a, b) => a.minScore - b.minScore);
  if (normalized[0].minScore !== 0) throw new Error('FIRST_TIER_MUST_START_AT_ZERO');
  for (let i = 1; i < normalized.length; i += 1) {
    if (normalized[i].minScore === normalized[i - 1].minScore) throw new Error('DUPLICATE_TIER_THRESHOLD');
    if (normalized[i].tier === normalized[i - 1].tier) throw new Error('DUPLICATE_TIER_NAME');
  }
  return normalized;
}

/** Which tier a score sits in, plus how far the next one is. */
export function resolveRankTier(score, tiers = DEFAULT_RANK_TIERS) {
  const safeScore = Math.max(0, Math.min(RANK_LIMITS.maxScore, Number(score) || 0));
  const ordered = Array.isArray(tiers) && tiers.length ? tiers : DEFAULT_RANK_TIERS;
  let current = ordered[0];
  let next = null;
  for (const tier of ordered) {
    if (safeScore >= tier.minScore) current = tier;
    else {
      next = tier;
      break;
    }
  }
  const span = next ? next.minScore - current.minScore : 0;
  const into = next ? safeScore - current.minScore : 0;
  return {
    tier: current.tier,
    name: current.name,
    nameEn: current.nameEn || '',
    minScore: current.minScore,
    score: safeScore,
    nextTier: next ? next.tier : null,
    nextMinScore: next ? next.minScore : null,
    // 0..1 progress toward the next tier; a top tier is always 1.
    progress: next ? Math.max(0, Math.min(1, span > 0 ? into / span : 1)) : 1
  };
}
