/**
 * The claims the stream-chat rule reads, derived from the two things that own the truth.
 *
 * `vipActive` comes from the subscription view the ledger already computes (`active` is
 * `activeUntilMs > now`), and `broadcastLevel` from the badge level the ledger stores.
 *
 * The two absences mean different things on purpose. An absent argument (undefined) means this
 * write has no opinion and the claim is left alone. A null or unusable level at a moment that does
 * own the level means the level is gone: it is written as 0, because a revocation that only
 * omitted the claim would leave the old rank on the token and let the holder keep posting at it.
 */
export function entitlementClaimsFrom({ subscription, badgeLevel } = {}) {
  const claims = {};
  if (subscription !== undefined) {
    claims.vipActive = Boolean(subscription && subscription.active === true);
  }
  if (badgeLevel !== undefined) {
    claims.broadcastLevel = Number.isInteger(badgeLevel) && badgeLevel >= 0 ? badgeLevel : 0;
  }
  return claims;
}
