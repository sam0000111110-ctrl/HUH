/**
 * Google Play purchases: the one-off coin purchase and the subscription grant.
 *
 * Both are money routes, and the money pipeline that guards them is keyed on the path rather than
 * on the handler, so it stays in server.js: App Check in money mode, the per-user money rate
 * limiter, and the fresh gate read all run before this dispatch is reached. What moved is the
 * verification and idempotency work, unchanged, including the order of the checks inside each
 * handler.
 *
 * The wallet routes (spend, gift, unlock, boost) are in wallet.js and are a different surface.
 */

import crypto from 'node:crypto';
import { CallEngineError } from '../callEngine.js';
import { acknowledgeAndConsumeGooglePlayPurchase, acknowledgeGooglePlaySubscription, verifyGooglePlayProductPurchase, verifyGooglePlaySubscription } from '../playBillingVerifier.js';
import { PRODUCT_ANALYTICS_EVENTS, coinsBucket } from '../productAnalytics.js';

export function createBillingRoutes({ assertFeatureEnabled, env, featureFlags, fetchImpl, playBillingConsumer, playBillingSubscriptionVerifier, playBillingVerifier, productAnalytics, readJsonBody, sendJson, syncEntitlementClaims }) {
  const dispatch = async ({ activeLedger, method, pathname, req, res, user }) => {
    if (method === 'POST' && pathname === '/api/billing/verify-play-purchase') {
      const body = await readJsonBody(req);
      if (!body.purchaseToken) {
        throw new CallEngineError('MISSING_PURCHASE_TOKEN', 'رمز شراء Google Play مطلوب', 400);
      }

      // 1. Idempotency check: If purchaseToken was already credited, return idempotent success
      const existingTx = await activeLedger.getIapTransaction(body.purchaseToken);
      if (existingTx) {
        if (existingTx.uid === user.uid) {
          // A refunded purchase had its coins clawed back, so "already credited" tells the buyer
          // the opposite of what happened. The token stays recorded, so it can never be claimed
          // again; the app gets a refusal it can show instead of a wallet that did not change.
          if (existingTx.isVoided) {
            throw new CallEngineError(
              'PURCHASE_VOIDED',
              'تم استرداد هذه العملية وخصم نقاطها، ولا يمكن إضافتها مرة أخرى',
              409
            );
          }
          if (!existingTx.acknowledged) {
            const ackRetry = await acknowledgeAndConsumeGooglePlayPurchase({
              packageName: body.packageName || env.ANDROID_PACKAGE_NAME || 'com.aistudio.ayer.live',
              productId: existingTx.productId,
              purchaseToken: body.purchaseToken,
              env,
              fetchImpl,
              customConsumer: playBillingConsumer
            }).catch(() => ({ acknowledged: false }));
            if (ackRetry?.acknowledged) {
              await activeLedger.markIapAcknowledged(body.purchaseToken).catch(() => {});
            }
          }
          const { wallet } = await activeLedger.ensureUser({ uid: user.uid });
          return sendJson(res, 200, {
            wallet,
            creditedCoins: existingTx.coinsCredited,
            alreadyCredited: true,
            duplicate: true
          });
        } else {
          throw new CallEngineError('DUPLICATE_PURCHASE_TOKEN_OTHER_USER', 'رمز الشراء مسجل لحساب مستخدم آخر', 409);
        }
      }

      // 2. Compute expected obfuscated external account id = SHA-256(uid) hex (64 chars)
      const expectedObfuscatedAccountId = crypto.createHash('sha256').update(String(user.uid)).digest('hex');

      // 3. Verify purchase with Google Play Developer API (validates SKU, state, and obfuscatedExternalAccountId)
      const verified = await verifyGooglePlayProductPurchase({
        packageName: body.packageName,
        productId: body.productId,
        purchaseToken: body.purchaseToken,
        expectedObfuscatedAccountId,
        env,
        fetchImpl,
        customVerifier: playBillingVerifier
      });

      // 4. Atomically credit purchase in server ledger BEFORE consuming on Google Play
      const credited = await activeLedger.creditPlayPurchase({
        uid: user.uid,
        displayName: user.name || '',
        email: user.email || '',
        packageId: verified.catalogEntry.packageId,
        productId: verified.catalogEntry.productId,
        coinsCredited: verified.catalogEntry.totalCoins,
        priceUsd: verified.catalogEntry.priceUsd,
        purchaseToken: body.purchaseToken,
        orderId: verified.orderId || body.orderId || null,
        purchaseState: verified.purchaseState ?? 0,
        acknowledged: verified.acknowledged ?? false,
        obfuscatedExternalAccountId: verified.obfuscatedExternalAccountId || expectedObfuscatedAccountId,
        verificationSource: verified.verificationSource || 'google_play_androidpublisher_v3',
        amountMicros: verified.chargedAmountMicros ?? null,
        currencyCode: verified.chargedCurrencyCode ?? null
      });

      // 5. Acknowledge & consume on Google Play Developer API strictly AFTER atomic ledger credit
      const ackResult = await acknowledgeAndConsumeGooglePlayPurchase({
        packageName: body.packageName,
        productId: verified.catalogEntry.productId,
        purchaseToken: body.purchaseToken,
        env,
        fetchImpl,
        customConsumer: playBillingConsumer
      }).catch(() => ({ acknowledged: false, consumed: false }));

      if (ackResult?.acknowledged && !verified.acknowledged) {
        await activeLedger.markIapAcknowledged(body.purchaseToken).catch(() => {});
      }

      // A sale the server verified, counted where the client cannot lie about it and does not have
      // to be running analytics to report it. The pack and the size of the pack only: the amount
      // paid and who paid it are in the ledger, which is the record that matters
      // (docs/PRODUCT_ANALYTICS.md, `purchase_verified`).
      productAnalytics?.record(PRODUCT_ANALYTICS_EVENTS.PURCHASE_VERIFIED, {
        product_id: verified.catalogEntry.productId,
        coins_bucket: coinsBucket(verified.catalogEntry.totalCoins)
      });

      return sendJson(res, 200, credited);
    }

    // VIP monthly subscription. Off unless SUBSCRIPTIONS_ENABLED is on: the Play Console
    // subscription SKU has to exist before any client can buy it, and a card that fails at
    // the Play sheet is worse than no card.
    if (method === 'POST' && pathname === '/api/billing/verify-play-subscription') {
      assertFeatureEnabled(featureFlags.subscriptionsEnabled, 'SUBSCRIPTIONS_ENABLED', 'الاشتراك الشهري');
      const body = await readJsonBody(req);
      if (!body.purchaseToken || !body.productId) {
        throw new CallEngineError('MISSING_PURCHASE_TOKEN', 'رمز الاشتراك ومعرّف الخطة مطلوبان', 400);
      }
      const packageName = body.packageName || env.ANDROID_PACKAGE_NAME || 'com.aistudio.ayer.live';
      // Same binding as a one-off purchase: the receipt must belong to the signed-in account.
      const expectedObfuscatedAccountId = crypto.createHash('sha256').update(String(user.uid)).digest('hex');
      const verified = await verifyGooglePlaySubscription({
        packageName,
        productId: body.productId,
        purchaseToken: body.purchaseToken,
        expectedObfuscatedAccountId,
        env,
        fetchImpl,
        customVerifier: playBillingSubscriptionVerifier
      });

      if (!verified.active) {
        // Google says this subscription is not currently paid for. The app must not show an
        // active membership, and nothing is granted. The token claim follows the same truth, so
        // a lapsed membership loses the badge instead of keeping the last true.
        const lapsed = await activeLedger.getSubscription(user.uid);
        await syncEntitlementClaims(user.uid, { subscription: lapsed });
        return sendJson(res, 200, {
          active: false,
          state: verified.state,
          creditedCoins: 0,
          duplicate: false,
          subscription: lapsed
        });
      }

      // Crediting happens before the Play acknowledgement, exactly like a coin pack: if the
      // acknowledgement fails the user keeps the period and Play retries the ack.
      const granted = await activeLedger.grantSubscriptionPeriod({
        uid: user.uid,
        displayName: user.name || '',
        email: user.email || '',
        planId: verified.plan.planId,
        productId: verified.plan.productId,
        purchaseToken: body.purchaseToken,
        // Google's order id only. A client-supplied one becomes part of the grant key, and a
        // key the client can choose is a second credit of the same period waiting to happen.
        orderId: verified.orderId || null,
        activeUntilMs: verified.activeUntilMs,
        autoRenewing: verified.autoRenewing,
        priceUsd: verified.plan.priceUsd,
        verificationSource: verified.verificationSource || 'google_play_androidpublisher_v3'
      });

      const ack = await acknowledgeGooglePlaySubscription({
        packageName,
        productId: verified.plan.productId,
        purchaseToken: body.purchaseToken,
        env,
        fetchImpl
      }).catch(() => ({ acknowledged: false }));

      await syncEntitlementClaims(user.uid, { subscription: await activeLedger.getSubscription(user.uid) });
      return sendJson(res, 200, { ...granted, active: true, state: verified.state, acknowledged: Boolean(ack?.acknowledged) });
    }

    // Nothing in this module matched: the caller answers 404 as it did when these
    // routes were the tail of a block in server.js.
    return false;
  };

  // The router. `!== false` rather than a truthiness test, because a handler that falls
  // through without returning answers undefined and that request was still handled.
  return async (ctx) => (await dispatch(ctx)) !== false;
}
