// Profile boost: the one product that sells attention rather than gifts.
//
// The entry type, the ledger bucket and the refusal path already existed; what was missing was
// a price. The price and the duration live here so the public price list, the charge, and the
// "is it still active" check can never disagree.
export const BOOST_PRICE_COINS = 100;
export const BOOST_DURATION_MS = 24 * 60 * 60 * 1000;
export const BOOST_ENTRY_TYPE = 'BOOST_PROFILE';
// A subscription that includes a boost grants it without a charge. It is its own entry type so
// the ledger never shows a free boost as a paid one, and both types count as a boost here.
export const SUBSCRIPTION_BOOST_ENTRY_TYPE = 'SUBSCRIPTION_BOOST';
export const BOOST_ENTRY_TYPES = Object.freeze([BOOST_ENTRY_TYPE, SUBSCRIPTION_BOOST_ENTRY_TYPE]);

/** Active while the newest BOOST_PROFILE charge is younger than the duration. */
export function boostExpiryFrom(lastChargeAtMs) {
  const last = Number(lastChargeAtMs) || 0;
  return last > 0 ? last + BOOST_DURATION_MS : 0;
}
