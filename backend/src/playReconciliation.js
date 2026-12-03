import { getGooglePlayAccessToken } from './playBillingVerifier.js';

/**
 * Play refunds must not depend on a notification arriving.
 *
 * A voided purchase or a refund reaches the backend as an RTDN, and the RTDN path works,
 * but a missed or rejected notification (a misconfigured Pub/Sub topic, a rotated secret, a
 * delivery that never happened) would leave the coins credited forever. This job asks
 * Google directly, on a timer, for purchases voided inside a recent window and applies the
 * same clawback the webhook applies.
 *
 * `purchases.voidedpurchases.list` is the Play Developer API endpoint built for exactly
 * this, and it is idempotent on our side: processVoidedPurchase returns alreadyVoided for a
 * token the webhook already handled.
 */

export const PLAY_RECONCILE_DEFAULT_WINDOW_DAYS = 7;

function isoSeconds(ms) {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function playReconciliationConfigured(env = process.env) {
  return Boolean(String(env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON || '').trim());
}

export function resolveReconcileWindowDays(env = process.env) {
  const raw = Number(env.PLAY_RECONCILE_WINDOW_DAYS || PLAY_RECONCILE_DEFAULT_WINDOW_DAYS);
  if (!Number.isFinite(raw) || raw <= 0) return PLAY_RECONCILE_DEFAULT_WINDOW_DAYS;
  return Math.min(30, Math.floor(raw));
}

/** Returns the purchase tokens Google reports as voided inside the window. */
export async function fetchVoidedPurchaseTokens({
  env = process.env,
  fetchImpl = globalThis.fetch,
  startTimeMs,
  endTimeMs,
  packageName = null
}) {
  const pkg = packageName || env.ANDROID_PACKAGE_NAME || 'com.aistudio.ayer.live';
  const accessToken = await getGooglePlayAccessToken(env, fetchImpl);
  if (!accessToken) {
    return { configured: false, tokens: [], reason: 'PLAY_BILLING_NOT_CONFIGURED' };
  }
  const url =
    `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(pkg)}` +
    `/purchases/voidedpurchases?startTime=${encodeURIComponent(isoSeconds(startTimeMs))}` +
    `&endTime=${encodeURIComponent(isoSeconds(endTimeMs))}&type=1&maxResults=1000`;
  const res = await fetchImpl(url, { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) {
    return { configured: true, tokens: [], reason: `PLAY_VOIDED_PURCHASES_HTTP_${res.status}` };
  }
  const data = await res.json();
  const rows = Array.isArray(data?.voidedPurchases) ? data.voidedPurchases : [];
  const tokens = rows
    .map((row) => row?.purchaseToken)
    .filter((token) => typeof token === 'string' && token.length > 0);
  return { configured: true, tokens: Array.from(new Set(tokens)), reason: null };
}

/**
 * Applies the voided-purchase clawback for every token Google reports.
 * Never throws: a reconciliation failure is logged and retried on the next run.
 */
export async function reconcileVoidedPurchases({
  ledger,
  env = process.env,
  fetchImpl = globalThis.fetch,
  nowProvider = () => Date.now(),
  windowDays = null,
  logger = console
} = {}) {
  const startedAtMs = nowProvider();
  const days = windowDays ?? resolveReconcileWindowDays(env);
  const startTimeMs = startedAtMs - days * 24 * 60 * 60 * 1000;
  const summary = {
    ok: true,
    configured: false,
    windowDays: days,
    checked: 0,
    voided: 0,
    alreadyVoided: 0,
    unknown: 0,
    failed: 0,
    reason: null
  };

  if (!playReconciliationConfigured(env)) {
    summary.configured = false;
    summary.reason = 'PLAY_BILLING_NOT_CONFIGURED';
    return summary;
  }

  let fetched;
  try {
    fetched = await fetchVoidedPurchaseTokens({ env, fetchImpl, startTimeMs, endTimeMs: startedAtMs });
  } catch (err) {
    summary.ok = false;
    summary.reason = `PLAY_VOIDED_PURCHASES_FAILED:${err?.message || 'UNKNOWN'}`;
    logger.warn?.(`[play-reconcile] ${summary.reason}`);
    return summary;
  }
  summary.configured = fetched.configured;
  if (!fetched.configured) {
    summary.reason = fetched.reason;
    return summary;
  }
  if (fetched.reason) {
    summary.ok = false;
    summary.reason = fetched.reason;
    logger.warn?.(`[play-reconcile] ${summary.reason}`);
    return summary;
  }

  summary.checked = fetched.tokens.length;
  for (const purchaseToken of fetched.tokens) {
    try {
      const result = await ledger.processVoidedPurchase({ purchaseToken, reason: 'PLAY_RECONCILE_SWEEP' });
      if (result?.alreadyVoided) summary.alreadyVoided += 1;
      else summary.voided += 1;
    } catch (err) {
      if (err?.code === 'IAP_NOT_FOUND') {
        // A voided purchase for a token we never credited: nothing to claw back.
        summary.unknown += 1;
        continue;
      }
      summary.failed += 1;
      logger.warn?.(`[play-reconcile] clawback failed for a token: ${err?.message || 'UNKNOWN'}`);
    }
  }
  return summary;
}
