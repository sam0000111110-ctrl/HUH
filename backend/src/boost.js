// Profile boost: the one product that sells attention rather than gifts.
//
// The entry type, the ledger bucket and the refusal path already existed; what was missing was
// a price. The price and the duration live here so the public price list, the charge, and the
// "is it still active" check can never disagree.
export const BOOST_PRICE_COINS = 100;
export const BOOST_DURATION_MS = 24 * 60 * 60 * 1000;
export const BOOST_ENTRY_TYPE = 'BOOST_PROFILE';

/** Active while the newest BOOST_PROFILE charge is younger than the duration. */
export function boostExpiryFrom(lastChargeAtMs) {
  const last = Number(lastChargeAtMs) || 0;
  return last > 0 ? last + BOOST_DURATION_MS : 0;
}
