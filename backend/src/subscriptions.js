// The VIP monthly subscription: the only recurring product in the app.
//
// A subscription is not a coin pack with a nicer name. It charges every period whether or not
// the user opens the app, it grants an allowance the user has not paid for yet at the moment of
// purchase, and Google can renew, hold, pause, cancel or expire it without telling us. So the
// plan lives here, one server-side answer to "what does this cost and what does it give", and
// nothing about it is granted from a client claim.
//
// Everything is off until SUBSCRIPTIONS_ENABLED is true, because the Play Console subscription
// SKU has to exist before any client can buy it: a button that fails at the Play sheet is worse
// than no button.
export const SUBSCRIPTION_PLAN_ID = 'sub_vip_monthly';

export const SUBSCRIPTION_PLANS = Object.freeze({
  [SUBSCRIPTION_PLAN_ID]: {
    planId: SUBSCRIPTION_PLAN_ID,
    // Matches the Play Console subscription product id. The base plan is the one billed monthly.
    // Renamed from `ayer_sub_monthly` with the HUH branding. Nothing was ever created in the Play
    // Console under the old id, so the old one is superseded and must not be created now.
    productId: 'huh_sub_monthly',
    basePlanId: 'monthly',
    titleAr: 'عضوية VIP الشهرية',
    titleEn: 'VIP monthly',
    priceUsd: 4.99,
    periodDays: 30,
    // 700 coins a month against 615 for a one-off $4.99 pack: the recurring price has to be
    // worth committing to, or nobody subscribes and the whole lever is decorative.
    coinsPerPeriod: 700,
    // One free 24-hour profile boost each period, granted as a real boost charge so the
    // "is it active" check and the ledger agree.
    includesMonthlyBoost: true,
    badge: 'VIP'
  }
});

/** On only when the environment says so. Default off, including when the value is missing. */
export function subscriptionsEnabled(env = process.env) {
  return String(env.SUBSCRIPTIONS_ENABLED || '').trim().toLowerCase() === 'true';
}

/** Accepts either the Play product id or our plan id, because clients send the former. */
export function resolveSubscriptionPlan(productIdOrPlanId) {
  const key = String(productIdOrPlanId || '').trim();
  if (!key) return null;
  if (SUBSCRIPTION_PLANS[key]) return SUBSCRIPTION_PLANS[key];
  return Object.values(SUBSCRIPTION_PLANS).find((plan) => plan.productId === key) || null;
}

/**
 * What the app may show. The prices the app displays come from the server, so the subscription
 * card cannot promise an allowance the server will not grant.
 */
export function buildSubscriptionView({ enabled = false, planId = SUBSCRIPTION_PLAN_ID } = {}) {
  const plan = SUBSCRIPTION_PLANS[planId] || SUBSCRIPTION_PLANS[SUBSCRIPTION_PLAN_ID];
  return {
    enabled: Boolean(enabled),
    planId: plan.planId,
    productId: plan.productId,
    basePlanId: plan.basePlanId,
    titleAr: plan.titleAr,
    titleEn: plan.titleEn,
    priceUsd: plan.priceUsd,
    periodDays: plan.periodDays,
    coinsPerPeriod: plan.coinsPerPeriod,
    includesMonthlyBoost: plan.includesMonthlyBoost,
    badge: plan.badge
  };
}

// Google's subscription states, split by whether the user still has what they paid for.
// IN_GRACE_PERIOD and CANCELED keep access: Google is still retrying the card, or the user
// turned off auto-renew and the period they already paid for has not run out.
const ACTIVE_SUBSCRIPTION_STATES = new Set([
  'SUBSCRIPTION_STATE_ACTIVE',
  'SUBSCRIPTION_STATE_IN_GRACE_PERIOD',
  'SUBSCRIPTION_STATE_CANCELED'
]);

/**
 * Reads a Google Play subscriptionsv2 purchase into the four facts the ledger needs.
 * Returns `active: false` for expired, on-hold, paused and pending subscriptions, and never
 * trusts a missing expiry: an unreadable payload is a refusal, not a grant.
 */
export function parsePlaySubscription(payload, { nowMs = Date.now() } = {}) {
  const data = payload || {};
  const state = String(data.subscriptionState || '').trim();
  const lineItems = Array.isArray(data.lineItems) ? data.lineItems : [];
  const line = lineItems[0] || {};
  const expiryMs = line.expiryTime ? new Date(line.expiryTime).getTime() : 0;
  const autoRenewing = Boolean(line.autoRenewingPlan?.autoRenewEnabled);
  const productId = String(line.productId || '').trim();
  const plan = resolveSubscriptionPlan(productId);
  const active =
    ACTIVE_SUBSCRIPTION_STATES.has(state) && Number.isFinite(expiryMs) && expiryMs > Number(nowMs);
  return {
    state,
    active,
    planId: plan ? plan.planId : null,
    productId: productId || null,
    activeUntilMs: Number.isFinite(expiryMs) ? expiryMs : 0,
    autoRenewing,
    orderId: data.latestOrderId || null,
    purchaseToken: data.linkedPurchaseToken || null,
    acknowledged: data.acknowledgementState === 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',
    obfuscatedExternalAccountId: data.externalAccountIdentifiers?.obfuscatedExternalAccountId || null,
    testPurchase: Boolean(data.testPurchase)
  };
}
