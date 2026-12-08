import crypto from 'node:crypto';
import { verifyGooglePlaySubscription, acknowledgeGooglePlaySubscription } from './playBillingVerifier.js';

/**
 * A purchase Play says is now paid for (notification 4) or a renewal (notification 2).
 *
 * Both used to fall through the webhook as "received": nothing was granted and nothing was
 * acknowledged. That leaves two holes. A renewal happens while the app is closed, so the period
 * the user paid for was never credited until they opened the app and the client called verify
 * again. And a purchase Play asked us to acknowledge stayed unacknowledged, which Play refunds
 * after three days.
 *
 * The work is the same as the app's verify path, so it goes through the same idempotent grant: a
 * notification that arrives after the client already verified is a no-op, not a second period.
 *
 * The token has to resolve to an account before anything can be credited, and it can only resolve
 * if that account already granted this token once. When it does not resolve, there is no uid to
 * credit and none is invented: the next launch of the app verifies the purchase from the client
 * and the period is granted there. The reason is returned so the caller can record it.
 */
export function obfuscatedAccountIdFor(uid) {
  return crypto.createHash('sha256').update(String(uid)).digest('hex');
}

export async function applyRtdnSubscriptionStart({
  activeLedger,
  env = process.env,
  fetchImpl = globalThis.fetch,
  packageName,
  purchaseToken,
  subscriptionId = null,
  syncClaims = null,
  verify = verifyGooglePlaySubscription,
  acknowledge = acknowledgeGooglePlaySubscription,
  nowMs = Date.now()
} = {}) {
  const result = {
    ignored: false,
    reason: '',
    granted: null,
    acknowledged: false,
    subscription: null
  };
  if (!purchaseToken) {
    return { ...result, ignored: true, reason: 'NO_PURCHASE_TOKEN' };
  }
  if (typeof activeLedger?.getSubscriptionUidByPurchaseToken !== 'function') {
    return { ...result, ignored: true, reason: 'LEDGER_CANNOT_RESOLVE_TOKEN' };
  }

  const uid = await activeLedger.getSubscriptionUidByPurchaseToken(purchaseToken);
  if (!uid) {
    return { ...result, ignored: true, reason: 'SUBSCRIPTION_NOT_LINKED' };
  }

  const stored = await activeLedger.getSubscription(uid).catch(() => null);
  const productId = subscriptionId || stored?.productId || null;
  if (!productId) {
    return { ...result, ignored: true, reason: 'NO_SUBSCRIPTION_PRODUCT' };
  }

  const verified = await verify({
    packageName,
    productId,
    purchaseToken,
    expectedObfuscatedAccountId: null,
    env,
    fetchImpl,
    nowMs
  });

  if (!verified?.active) {
    // Play says this subscription is not paid for right now (pending, on hold, expired). Nothing
    // is granted; the claims follow the ledger's own view so a lapsed membership loses the badge.
    if (syncClaims) await syncClaims(uid, { subscription: stored });
    return { ...result, reason: 'NOT_ACTIVE', subscription: stored };
  }

  // A token belongs to one account. If Google names the buyer, it has to be the account this
  // token is already recorded against, or the grant would move a paid period to someone else.
  const boundId = verified.obfuscatedExternalAccountId || null;
  if (boundId && boundId !== obfuscatedAccountIdFor(uid)) {
    return { ...result, ignored: true, reason: 'TOKEN_ACCOUNT_MISMATCH' };
  }

  const granted = await activeLedger.grantSubscriptionPeriod({
    uid,
    planId: verified.plan.planId,
    productId: verified.plan.productId,
    purchaseToken,
    orderId: verified.orderId || null,
    activeUntilMs: verified.activeUntilMs,
    autoRenewing: verified.autoRenewing,
    priceUsd: verified.plan.priceUsd,
    verificationSource: verified.verificationSource || 'google_play_androidpublisher_v3'
  });

  // Credit first, acknowledge second: an acknowledgement that fails is retried by Play, while an
  // acknowledgement without a grant would be the only record of a period the user paid for.
  const ack = await acknowledge({
    packageName,
    productId: verified.plan.productId,
    purchaseToken,
    env,
    fetchImpl
  }).catch(() => ({ acknowledged: false }));

  const subscription = await activeLedger.getSubscription(uid).catch(() => stored);
  if (syncClaims) await syncClaims(uid, { subscription });
  return {
    ignored: false,
    reason: 'GRANTED',
    granted,
    acknowledged: Boolean(ack?.acknowledged),
    subscription
  };
}
