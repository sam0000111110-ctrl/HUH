// Gift catalog: the server's list of paid gifts, its prices, and the asset slots the app
// plays. The catalog is data (an admin can change prices and availability), never a
// client constant, and every entry names the animation and sound the client should use.
/** Tier only changes presentation (bigger overlay, louder sound), never the price rule. */
export const GIFT_TIERS = Object.freeze(['STANDARD', 'PREMIUM', 'LEGENDARY']);

export const GIFT_LIMITS = Object.freeze({
  maxGifts: 60,
  minCoinsCost: 1,
  maxCoinsCost: 100_000,
  maxNameLength: 48,
  maxKeyLength: 64
});

/**
 * The catalog as shipped. Prices match SERVER_GIFT_CATALOG exactly so an upgrade does not
 * change what an existing gift costs; the animation and sound keys are the slots the app
 * looks up in its assets.
 */
export const DEFAULT_GIFT_CATALOG = Object.freeze([
  { giftId: 'gift_rose', name: 'وردة حمراء', nameEn: 'Red Rose', emoji: '🌹', coinsCost: 5, tier: 'STANDARD', animationKey: 'gift_rose', soundKey: 'gift_rose', sortOrder: 10 },
  { giftId: 'gift_heart', name: 'قلب نيون', nameEn: 'Neon Heart', emoji: '💖', coinsCost: 15, tier: 'STANDARD', animationKey: 'gift_heart', soundKey: 'gift_heart', sortOrder: 20 },
  { giftId: 'gift_crown', name: 'تاج الملوك', nameEn: 'Royal Crown', emoji: '👑', coinsCost: 50, tier: 'PREMIUM', animationKey: 'gift_crown', soundKey: 'gift_crown', sortOrder: 30 },
  { giftId: 'gift_diamond', name: 'ماسة زرقاء', nameEn: 'Blue Diamond', emoji: '💎', coinsCost: 100, tier: 'PREMIUM', animationKey: 'gift_diamond', soundKey: 'gift_diamond', sortOrder: 40 },
  { giftId: 'gift_car', name: 'سيارة رياضية', nameEn: 'Sports Car', emoji: '🏎️', coinsCost: 300, tier: 'LEGENDARY', animationKey: 'gift_car', soundKey: 'gift_car', sortOrder: 50 },
  { giftId: 'gift_rocket', name: 'صاروخ الفضاء', nameEn: 'Space Rocket', emoji: '🚀', coinsCost: 600, tier: 'LEGENDARY', animationKey: 'gift_rocket', soundKey: 'gift_rocket', sortOrder: 60 }
].map((g) => Object.freeze(g)));

function cleanKey(value, max = GIFT_LIMITS.maxKeyLength) {
  return String(value || '').trim().slice(0, max);
}

/** Validate one admin-supplied catalog entry and return the normalized form. */
export function normalizeGiftCatalogEntry(entry = {}) {
  const giftId = cleanKey(entry.giftId);
  if (!/^[a-z0-9_]{3,40}$/.test(giftId)) {
    throw new Error('INVALID_GIFT_ID');
  }
  const name = String(entry.name || '').trim();
  if (!name || name.length > GIFT_LIMITS.maxNameLength) throw new Error('INVALID_GIFT_NAME');
  const coinsCost = Number(entry.coinsCost);
  if (!Number.isInteger(coinsCost) || coinsCost < GIFT_LIMITS.minCoinsCost || coinsCost > GIFT_LIMITS.maxCoinsCost) {
    throw new Error('INVALID_GIFT_PRICE');
  }
  const tier = String(entry.tier || 'STANDARD').trim().toUpperCase();
  if (!GIFT_TIERS.includes(tier)) throw new Error('INVALID_GIFT_TIER');
  return {
    giftId,
    name,
    nameEn: String(entry.nameEn || '').trim().slice(0, GIFT_LIMITS.maxNameLength),
    emoji: String(entry.emoji || '').trim().slice(0, 8),
    coinsCost,
    tier,
    // Empty keys mean "no asset yet": the client falls back to the emoji and stays silent.
    animationKey: cleanKey(entry.animationKey),
    soundKey: cleanKey(entry.soundKey),
    sortOrder: Number.isFinite(Number(entry.sortOrder)) ? Math.trunc(Number(entry.sortOrder)) : 0,
    isActive: entry.isActive === undefined ? true : Boolean(entry.isActive)
  };
}

/** Validate a whole catalog: unique ids, bounded size, at least one active gift. */
export function normalizeGiftCatalog(entries) {
  if (!Array.isArray(entries) || entries.length === 0) throw new Error('EMPTY_GIFT_CATALOG');
  if (entries.length > GIFT_LIMITS.maxGifts) throw new Error('TOO_MANY_GIFTS');
  const normalized = entries.map(normalizeGiftCatalogEntry);
  const ids = new Set();
  for (const gift of normalized) {
    if (ids.has(gift.giftId)) throw new Error('DUPLICATE_GIFT_ID');
    ids.add(gift.giftId);
  }
  if (!normalized.some((g) => g.isActive)) throw new Error('NO_ACTIVE_GIFTS');
  return normalized.sort((a, b) => a.sortOrder - b.sortOrder || a.giftId.localeCompare(b.giftId));
}

/**
 * The price this user actually pays for a gift: the list price less their rank discount.
 *
 * One function, because two places need the same number - the ledger charges it and the gift
 * list publishes it. The app used to recompute the discount with its own copy of this
 * arithmetic, so a change to the rule could show one price and charge another.
 */
export function giftPriceForUser({ listCoinsCost, discountPercent = 0 }) {
  const list = Number(listCoinsCost);
  if (!Number.isFinite(list) || list <= 0) return 0;
  const percent = Math.max(0, Math.min(100, Math.floor(Number(discountPercent) || 0)));
  if (percent === 0) return list;
  return Math.max(GIFT_LIMITS.minCoinsCost, list - Math.floor((list * percent) / 100));
}

/**
 * Price a gift from the live catalog. This is the only place a gift price is decided, so
 * the ledger and the admin panel can never disagree about what a gift costs.
 */
export function resolveGiftPrice(catalog, { giftId, coinsCost } = {}) {
  const id = String(giftId || '').trim();
  const item = catalog instanceof Map ? catalog.get(id) : (Array.isArray(catalog) ? catalog.find((g) => g.giftId === id) : catalog?.[id]);
  if (!item) return { error: 'UNKNOWN_GIFT_ID' };
  if (item.isActive === false) return { error: 'GIFT_UNAVAILABLE' };
  const claimed = coinsCost === undefined || coinsCost === null ? null : Number(coinsCost);
  if (claimed !== null && claimed !== item.coinsCost) {
    return { error: 'GIFT_PRICE_MISMATCH', expectedCoinsCost: item.coinsCost, receivedCoinsCost: claimed };
  }
  return { gift: item, coinsCost: item.coinsCost };
}

/** The catalog as the client needs it: no admin flags, only what it must render. */
export function publicGiftView(gift) {
  return {
    giftId: gift.giftId,
    name: gift.name,
    nameEn: gift.nameEn || '',
    emoji: gift.emoji || '',
    coinsCost: gift.coinsCost,
    tier: gift.tier,
    animationKey: gift.animationKey || '',
    soundKey: gift.soundKey || '',
    sortOrder: gift.sortOrder || 0
  };
}
