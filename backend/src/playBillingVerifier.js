import crypto from 'node:crypto';
import { CallEngineError } from './callEngine.js';
import { createTimedFetch, withOutboundRetry } from './outboundHttp.js';

// Minting a Play access token is a small POST on the buyer's path, so it gets a tighter budget than
// the process default.
const PLAY_OAUTH_TIMEOUT_MS = 8_000;

/**
 * Authoritative Coin Package Catalog (Server-side source of truth).
 * Product IDs match Google Play Console In-App Product SKUs.
 */
export const SERVER_COIN_CATALOG = Object.freeze({
  pkg_100: {
    packageId: 'pkg_100',
    productId: 'ayer_coins_100',
    baseCoins: 100,
    bonusCoins: 10,
    totalCoins: 110,
    priceUsd: 0.99
  },
  pkg_550: {
    packageId: 'pkg_550',
    productId: 'ayer_coins_550',
    baseCoins: 550,
    bonusCoins: 65,
    totalCoins: 615,
    priceUsd: 4.99
  },
  pkg_1200: {
    packageId: 'pkg_1200',
    productId: 'ayer_coins_1200',
    baseCoins: 1200,
    bonusCoins: 200,
    totalCoins: 1400,
    priceUsd: 9.99
  },
  pkg_3000: {
    packageId: 'pkg_3000',
    productId: 'ayer_coins_3000',
    baseCoins: 3000,
    bonusCoins: 600,
    totalCoins: 3600,
    priceUsd: 24.99
  },
  pkg_7500: {
    packageId: 'pkg_7500',
    productId: 'ayer_coins_7500',
    baseCoins: 7500,
    bonusCoins: 1800,
    totalCoins: 9300,
    priceUsd: 59.99
  }
});

export function resolveCatalogPackage(productIdOrPackageId) {
  const key = String(productIdOrPackageId || '').trim();
  if (!key) return null;
  if (SERVER_COIN_CATALOG[key]) return SERVER_COIN_CATALOG[key];
  return Object.values(SERVER_COIN_CATALOG).find((pkg) => pkg.productId === key) || null;
}

function base64UrlEncode(obj) {
  const buf = Buffer.isBuffer(obj) ? obj : Buffer.from(JSON.stringify(obj), 'utf8');
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

export async function getGooglePlayAccessToken(env, fetchImpl = globalThis.fetch) {
  if (env.GOOGLE_PLAY_ACCESS_TOKEN) {
    return env.GOOGLE_PLAY_ACCESS_TOKEN;
  }
  // Minting an access token is a read of a credential: it has no side effect a repeat could double,
  // so it is one of the few calls in this backend that is retried. The API call that spends the
  // token is not, because a repeated purchase verification would credit twice.
  const timedFetch = createTimedFetch({ fetchImpl, timeoutMs: PLAY_OAUTH_TIMEOUT_MS });
  const rawJson = env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
  if (!rawJson) {
    return null;
  }
  const creds = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
  const nowSec = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT' };
  const claim = {
    iss: creds.client_email,
    scope: 'https://www.googleapis.com/auth/androidpublisher',
    aud: creds.token_uri || 'https://oauth2.googleapis.com/token',
    iat: nowSec,
    exp: nowSec + 3600
  };
  const signingInput = `${base64UrlEncode(header)}.${base64UrlEncode(claim)}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const sig = signer.sign(creds.private_key);
  const assertion = `${signingInput}.${base64UrlEncode(sig)}`;

  const tokenRes = await withOutboundRetry(async () => {
    const res = await timedFetch(claim.aud, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion
      })
    });
    if (!res.ok) {
      const err = new CallEngineError('PLAY_OAUTH_FAILED', 'تعذر الحصول على رمز مصادقة Google Play Developer API', 502);
      err.status = res.status;
      throw err;
    }
    return res;
  }, { retries: 1, baseDelayMs: 200 });
  const tokenJson = await tokenRes.json();
  return tokenJson.access_token;
}

/**
 * Verifies a Google Play consumable purchase via Google Play Developer API v3.
 * Decoupled from consumption: verifies purchase status and obfuscated account id,
 * allowing ledger crediting to happen before consumption.
 */
export async function verifyGooglePlayProductPurchase({
  packageName,
  productId,
  purchaseToken,
  expectedObfuscatedAccountId = null,
  env = process.env,
  fetchImpl = globalThis.fetch,
  customVerifier = null
}) {
  if (!packageName || !productId || !purchaseToken) {
    throw new CallEngineError('INVALID_IAP_PAYLOAD', 'بيانات شراء Google Play غير مكتملة', 400);
  }

  const expectedPkgName = env.ANDROID_PACKAGE_NAME || 'com.aistudio.ayer.live';
  if (packageName !== expectedPkgName) {
    throw new CallEngineError('INVALID_PACKAGE_NAME', 'معرّف التطبيق غير مطابق للحزمة المعتمدة', 403);
  }

  const catalogEntry = resolveCatalogPackage(productId);
  if (!catalogEntry) {
    throw new CallEngineError('UNKNOWN_PRODUCT_ID', 'حزمة النقاط غير معروفة في كتالوج الخادم', 400);
  }

  if (customVerifier) {
    const verified = await customVerifier({
      packageName,
      productId: catalogEntry.productId,
      purchaseToken,
      expectedObfuscatedAccountId
    });
    // A custom verifier answers for Google, so its answer is held to the same bar the real API
    // response is held to below. Without this a verifier that reported a canceled or pending
    // purchase still credited the coins, and one that reported an already-consumed token credited
    // it a second time.
    // Fail closed. The real API path refuses a response that carries no purchase state, and a
    // verifier that omits the field must not be read as "completed": absent is not zero.
    if (verified.purchaseState !== 0) {
      throw new CallEngineError('PLAY_PURCHASE_NOT_COMPLETED', 'حالة الشراء غير مكتملة أو ملغاة', 402);
    }
    if (verified.consumptionState === 1) {
      throw new CallEngineError('PLAY_PURCHASE_ALREADY_CONSUMED', 'تم استهلاك عملية الشراء هذه مسبقاً', 409);
    }
    if (expectedObfuscatedAccountId) {
      const actualId = verified.obfuscatedExternalAccountId || null;
      if (!actualId && env.ALLOW_MISSING_OBFUSCATED_ACCOUNT_ID !== 'true') {
        throw new CallEngineError('FORBIDDEN_PURCHASE_ACCOUNT_MISSING', 'معرف الحساب المشفر مفقود في إيصال الشراء', 403);
      }
      if (actualId && actualId !== expectedObfuscatedAccountId) {
        throw new CallEngineError('FORBIDDEN_PURCHASE_ACCOUNT_MISMATCH', 'معرف الحساب المشفر لا يطابق المستخدم الموثق', 403);
      }
    }
    return {
      catalogEntry,
      orderId: verified.orderId || null,
      purchaseState: verified.purchaseState ?? 0,
      acknowledged: verified.acknowledged ?? false,
      obfuscatedExternalAccountId: verified.obfuscatedExternalAccountId || null,
      verificationSource: verified.verificationSource || 'custom_verifier',
      // Only what the receipt reports. purchases.products.get has no price field, so this stays null
      // on a real Google verification and the ledger row is marked as the catalog price instead.
      chargedAmountMicros: verified.priceAmountMicros != null ? Number(verified.priceAmountMicros) : null,
      chargedCurrencyCode: verified.priceCurrencyCode || null
    };
  }

  const accessToken = await getGooglePlayAccessToken(env, fetchImpl);
  if (!accessToken) {
    throw new CallEngineError(
      'PLAY_BILLING_NOT_CONFIGURED',
      'خدمة التحقق من Google Play غير مهيأة على الخادم (GOOGLE_PLAY_SERVICE_ACCOUNT_JSON)',
      503
    );
  }

  const baseApi = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(packageName)}/purchases/products/${encodeURIComponent(catalogEntry.productId)}/tokens/${encodeURIComponent(purchaseToken)}`;
  const res = await fetchImpl(baseApi, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  if (!res.ok) {
    throw new CallEngineError('PLAY_VERIFICATION_REJECTED', 'فشل التحقق من إيصال Google Play', 402);
  }
  const purchase = await res.json();
  // purchaseState: 0 = Purchased, 1 = Canceled, 2 = Pending
  if (purchase.purchaseState !== 0) {
    throw new CallEngineError('PLAY_PURCHASE_NOT_COMPLETED', 'حالة الشراء غير مكتملة أو ملغاة', 402);
  }
  if (purchase.consumptionState === 1) {
    throw new CallEngineError('PLAY_PURCHASE_ALREADY_CONSUMED', 'تم استهلاك عملية الشراء هذه مسبقاً', 409);
  }

  if (expectedObfuscatedAccountId) {
    const actualId = purchase.obfuscatedExternalAccountId || null;
    if (!actualId && env.ALLOW_MISSING_OBFUSCATED_ACCOUNT_ID !== 'true') {
      throw new CallEngineError('FORBIDDEN_PURCHASE_ACCOUNT_MISSING', 'معرف الحساب المشفر مفقود في إيصال Google Play', 403);
    }
    if (actualId && actualId !== expectedObfuscatedAccountId) {
      throw new CallEngineError('FORBIDDEN_PURCHASE_ACCOUNT_MISMATCH', 'معرف الحساب المشفر لا يطابق المستخدم الموثق', 403);
    }
  }

  const acknowledged = purchase.acknowledgementState === 1;

  return {
    catalogEntry,
    orderId: purchase.orderId || null,
    purchaseState: purchase.purchaseState,
    acknowledged,
    obfuscatedExternalAccountId: purchase.obfuscatedExternalAccountId || null,
    verificationSource: 'google_play_androidpublisher_v3',
    chargedAmountMicros: purchase.priceAmountMicros != null ? Number(purchase.priceAmountMicros) : null,
    chargedCurrencyCode: purchase.priceCurrencyCode || null
  };
}

/**
 * Acknowledges and consumes a verified purchase on Google Play Developer API v3.
 * Called strictly AFTER atomic crediting in the server ledger.
 */
export async function acknowledgeAndConsumeGooglePlayPurchase({
  packageName,
  productId,
  purchaseToken,
  env = process.env,
  fetchImpl = globalThis.fetch,
  customConsumer = null
}) {
  if (!packageName || !productId || !purchaseToken) {
    return { acknowledged: false, consumed: false };
  }

  if (customConsumer) {
    return await customConsumer({ packageName, productId, purchaseToken });
  }

  const catalogEntry = resolveCatalogPackage(productId);
  const actualProductId = catalogEntry?.productId || productId;

  const accessToken = await getGooglePlayAccessToken(env, fetchImpl).catch(() => null);
  if (!accessToken) {
    return { acknowledged: false, consumed: false, note: 'ACCESS_TOKEN_UNAVAILABLE' };
  }

  const baseApi = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(packageName)}/purchases/products/${encodeURIComponent(actualProductId)}/tokens/${encodeURIComponent(purchaseToken)}`;

  let acknowledged = false;
  try {
    const ackRes = await fetchImpl(`${baseApi}:acknowledge`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ developerPayload: 'ayer_verified' })
    });
    acknowledged = ackRes.ok;
  } catch {
    // Non-fatal: ledger already credited
  }

  let consumed = false;
  try {
    const conRes = await fetchImpl(`${baseApi}:consume`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    consumed = conRes.ok;
  } catch {
    // Non-fatal: user has coins, subsequent retries are idempotent
  }

  return { acknowledged, consumed };
}

/**
 * Verifies a Google Play subscription via the subscriptionsv2 endpoint.
 *
 * A subscription is not consumed, so this never asks Google to consume anything; it asks what
 * the subscription currently is, and the answer decides whether coins are granted. The same
 * purchase token is re-checked on every renewal and on every real-time developer notification,
 * which is why the result is a snapshot rather than a one-off receipt.
 */
export async function verifyGooglePlaySubscription({
  packageName,
  productId,
  purchaseToken,
  expectedObfuscatedAccountId = null,
  env = process.env,
  fetchImpl = globalThis.fetch,
  customVerifier = null,
  nowMs = Date.now()
}) {
  if (!packageName || !productId || !purchaseToken) {
    throw new CallEngineError('INVALID_IAP_PAYLOAD', 'بيانات اشتراك Google Play غير مكتملة', 400);
  }

  const expectedPkgName = env.ANDROID_PACKAGE_NAME || 'com.aistudio.ayer.live';
  if (packageName !== expectedPkgName) {
    throw new CallEngineError('INVALID_PACKAGE_NAME', 'معرّف التطبيق غير مطابق للحزمة المعتمدة', 403);
  }

  const { resolveSubscriptionPlan, parsePlaySubscription } = await import('./subscriptions.js');
  const plan = resolveSubscriptionPlan(productId);
  if (!plan) {
    throw new CallEngineError('UNKNOWN_SUBSCRIPTION_ID', 'خطة الاشتراك غير معروفة في كتالوج الخادم', 400);
  }

  if (customVerifier) {
    const raw = await customVerifier({ packageName, productId: plan.productId, purchaseToken, expectedObfuscatedAccountId });
    const parsed = parsePlaySubscription(raw, { nowMs });
    if (expectedObfuscatedAccountId) {
      const actualId = parsed.obfuscatedExternalAccountId || null;
      if (!actualId && env.ALLOW_MISSING_OBFUSCATED_ACCOUNT_ID !== 'true') {
        throw new CallEngineError('FORBIDDEN_PURCHASE_ACCOUNT_MISSING', 'معرف الحساب المشفر مفقود في إيصال الاشتراك', 403);
      }
      if (actualId && actualId !== expectedObfuscatedAccountId) {
        throw new CallEngineError('FORBIDDEN_PURCHASE_ACCOUNT_MISMATCH', 'معرف الحساب المشفر لا يطابق المستخدم الموثق', 403);
      }
    }
    return { ...parsed, plan, verificationSource: 'custom_verifier' };
  }

  const accessToken = await getGooglePlayAccessToken(env, fetchImpl);
  if (!accessToken) {
    throw new CallEngineError(
      'PLAY_BILLING_NOT_CONFIGURED',
      'خدمة التحقق من Google Play غير مهيأة على الخادم (GOOGLE_PLAY_SERVICE_ACCOUNT_JSON)',
      503
    );
  }

  const api = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(packageName)}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`;
  const res = await fetchImpl(api, { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) {
    throw new CallEngineError('PLAY_VERIFICATION_REJECTED', 'فشل التحقق من اشتراك Google Play', 402);
  }
  const parsed = parsePlaySubscription(await res.json(), { nowMs });
  if (!parsed.planId) {
    throw new CallEngineError('UNKNOWN_SUBSCRIPTION_ID', 'خطة الاشتراك غير معروفة في كتالوج الخادم', 400);
  }
  if (expectedObfuscatedAccountId) {
    const actualId = parsed.obfuscatedExternalAccountId || null;
    if (!actualId && env.ALLOW_MISSING_OBFUSCATED_ACCOUNT_ID !== 'true') {
      throw new CallEngineError('FORBIDDEN_PURCHASE_ACCOUNT_MISSING', 'معرف الحساب المشفر مفقود في إيصال الاشتراك', 403);
    }
    if (actualId && actualId !== expectedObfuscatedAccountId) {
      throw new CallEngineError('FORBIDDEN_PURCHASE_ACCOUNT_MISMATCH', 'معرف الحساب المشفر لا يطابق المستخدم الموثق', 403);
    }
  }
  return { ...parsed, plan, verificationSource: 'google_play_androidpublisher_v3' };
}

/**
 * Acknowledges a subscription on Google Play. Subscriptions are acknowledged, never consumed:
 * consuming one would end it.
 */
export async function acknowledgeGooglePlaySubscription({
  packageName,
  productId,
  purchaseToken,
  env = process.env,
  fetchImpl = globalThis.fetch,
  customAcknowledger = null
}) {
  if (!packageName || !productId || !purchaseToken) {
    return { acknowledged: false };
  }
  if (customAcknowledger) {
    return await customAcknowledger({ packageName, productId, purchaseToken });
  }
  const accessToken = await getGooglePlayAccessToken(env, fetchImpl).catch(() => null);
  if (!accessToken) {
    return { acknowledged: false, note: 'ACCESS_TOKEN_UNAVAILABLE' };
  }
  const api = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(packageName)}/purchases/subscriptions/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(purchaseToken)}:acknowledge`;
  try {
    const ackRes = await fetchImpl(api, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ developerPayload: 'ayer_vip' })
    });
    return { acknowledged: ackRes.ok };
  } catch {
    // Non-fatal: the ledger already granted the period, and Play retries acknowledgement.
    return { acknowledged: false };
  }
}
