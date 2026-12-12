/**
 * Firebase App Check verification for the backend API.
 *
 * The app already attests with Play Integrity App Check, but nothing checked the
 * resulting token on the server, so any script holding a valid account could call
 * every endpoint. This verifies the `X-Firebase-AppCheck` token against Google's
 * published JWKS.
 *
 * Three modes, chosen with APP_CHECK_MODE:
 *   off      (default) verification disabled, nothing changes for existing clients
 *   shadow   verify and report, but never reject (use this first in production)
 *   enforce  reject requests with a missing or invalid token
 *
 * Set FIREBASE_PROJECT_NUMBER to the numeric project number so `aud`/`iss` are
 * pinned. APP_CHECK_ALLOWED_APP_IDS (comma separated) optionally pins the app ids
 * that may call the API.
 */
import crypto from 'node:crypto';
import { createTimedFetch, withOutboundRetry } from './outboundHttp.js';

const JWKS_URL = 'https://firebaseappcheck.googleapis.com/v1/jwks';
const JWKS_TTL_MS = 6 * 60 * 60 * 1000;
const CLOCK_SKEW_SECONDS = 60;
// App Check runs before every /api/* request, so the JWKS call needs a short budget: a slow Google is
// the same outage as a refused one when the keys already held are still good.
const DEFAULT_JWKS_TIMEOUT_MS = 5_000;
// After a failed refresh, keep serving the keys in hand and do not call Google again for this long.
// This is the negative cache the audit asked for: without it, in enforce mode every request during
// an outage refetches, waits out its own deadline and fails, which is a queue that never drains
// rather than a request that fails.
const DEFAULT_JWKS_FAILURE_BACKOFF_MS = 15_000;
// The floor between two forced refreshes, so a flood of tokens naming a key nobody has cannot turn
// into a flood of calls to Google.
const DEFAULT_MIN_REFRESH_INTERVAL_MS = 5_000;

export const APP_CHECK_MODES = Object.freeze({ OFF: 'off', SHADOW: 'shadow', ENFORCE: 'enforce' });

export function resolveAppCheckMode(env = process.env) {
  const raw = String(env.APP_CHECK_MODE || '').trim().toLowerCase();
  if (raw === APP_CHECK_MODES.ENFORCE) return APP_CHECK_MODES.ENFORCE;
  if (raw === APP_CHECK_MODES.SHADOW) return APP_CHECK_MODES.SHADOW;
  return APP_CHECK_MODES.OFF;
}

function base64UrlDecode(input) {
  const normalized = String(input || '').replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

function decodeJwt(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(base64UrlDecode(parts[0]).toString('utf8'));
    const payload = JSON.parse(base64UrlDecode(parts[1]).toString('utf8'));
    return {
      header,
      payload,
      signingInput: `${parts[0]}.${parts[1]}`,
      signature: base64UrlDecode(parts[2])
    };
  } catch {
    return null;
  }
}

export function createAppCheckVerifier({
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  jwksTtlMs = JWKS_TTL_MS,
  jwksTimeoutMs = DEFAULT_JWKS_TIMEOUT_MS,
  failureBackoffMs = DEFAULT_JWKS_FAILURE_BACKOFF_MS,
  minRefreshIntervalMs = DEFAULT_MIN_REFRESH_INTERVAL_MS
} = {}) {
  const mode = resolveAppCheckMode(env);
  const projectNumber = String(env.FIREBASE_PROJECT_NUMBER || '').trim();
  const allowedAppIds = String(env.APP_CHECK_ALLOWED_APP_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  let cachedKeys = new Map();
  let cachedUntil = 0;
  let refreshBlockedUntil = 0;
  let lastRefreshAt = 0;
  let lastRefreshError = null;

  /**
   * The published keys, with the three things an outage needs: a deadline, a retry, and the keys
   * already held served instead of an error.
   *
   * `force` asks for a refresh because a token named a key we do not hold - the rotation case. It is
   * allowed past the cached TTL, but not past the failure backoff or the forced-refresh floor.
   */
  async function loadKeys({ force = false } = {}) {
    const nowMs = now();
    if (!force && cachedKeys.size > 0 && nowMs < cachedUntil) return cachedKeys;
    const forced = force && nowMs - lastRefreshAt >= minRefreshIntervalMs;
    if (nowMs < refreshBlockedUntil || (force && !forced)) {
      if (cachedKeys.size > 0) return cachedKeys;
      throw new Error(
        `App Check JWKS refresh suppressed after a recent failure (${lastRefreshError || 'unknown error'})`
      );
    }
    if (typeof fetchImpl !== 'function') throw new Error('no fetch implementation available');

    const timedFetch = createTimedFetch({ fetchImpl, timeoutMs: jwksTimeoutMs });
    try {
      const body = await withOutboundRetry(async () => {
        lastRefreshAt = now();
        const res = await timedFetch(JWKS_URL, { headers: { Accept: 'application/json' } });
        if (!res || !res.ok) {
          const err = new Error(`App Check JWKS fetch failed (${res ? res.status : 'no response'})`);
          err.status = res ? res.status : 0;
          throw err;
        }
        return res.json();
      }, { retries: 1, baseDelayMs: 150 });
      const keys = new Map();
      for (const jwk of body?.keys || []) {
        if (!jwk?.kid) continue;
        try {
          keys.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: 'jwk' }));
        } catch {
          // Ignore keys we cannot parse; a later rotation may add a usable one.
        }
      }
      if (keys.size === 0) throw new Error('App Check JWKS returned no usable keys');
      cachedKeys = keys;
      cachedUntil = now() + jwksTtlMs;
      refreshBlockedUntil = 0;
      lastRefreshError = null;
      return keys;
    } catch (err) {
      refreshBlockedUntil = now() + failureBackoffMs;
      lastRefreshError = err?.code || err?.message || 'error';
      if (cachedKeys.size > 0) {
        // The keys in hand verified every token before the outage and are still the keys Google
        // published. Serving them for the length of the outage is what keeps /api/* up; refusing
        // them turns a Google outage into an outage of this API.
        return cachedKeys;
      }
      throw err;
    }
  }

  async function verify(token) {
    const raw = String(token || '').trim();
    if (!raw) return { ok: false, reason: 'MISSING_TOKEN' };
    const decoded = decodeJwt(raw);
    if (!decoded) return { ok: false, reason: 'MALFORMED_TOKEN' };
    const { header, payload, signingInput, signature } = decoded;
    if (String(header.alg || '').toUpperCase() !== 'RS256') return { ok: false, reason: 'UNSUPPORTED_ALG' };
    if (!header.kid) return { ok: false, reason: 'MISSING_KEY_ID' };

    let keys;
    try {
      keys = await loadKeys();
    } catch (err) {
      // A JWKS outage must not take the API down; the caller decides what to do.
      return { ok: false, reason: 'JWKS_UNAVAILABLE', error: err.message };
    }
    let publicKey = keys.get(header.kid);
    if (!publicKey) {
      // A key we do not hold is a rotation far more often than it is an attack, and the cache used to
      // answer it with a refusal for the rest of its six hours. Refetch once, then decide.
      try {
        const refreshed = await loadKeys({ force: true });
        publicKey = refreshed.get(header.kid);
      } catch (err) {
        return { ok: false, reason: 'JWKS_UNAVAILABLE', error: err.message };
      }
    }
    if (!publicKey) return { ok: false, reason: 'UNKNOWN_KEY_ID' };

    const verified = crypto.verify('RSA-SHA256', Buffer.from(signingInput), publicKey, signature);
    if (!verified) return { ok: false, reason: 'INVALID_SIGNATURE' };

    const nowSec = Math.floor(now() / 1000);
    const exp = Number(payload.exp);
    if (!Number.isFinite(exp)) return { ok: false, reason: 'MISSING_EXPIRY' };
    if (exp + CLOCK_SKEW_SECONDS < nowSec) return { ok: false, reason: 'EXPIRED' };

    const aud = String(payload.aud || '');
    // Without a pinned project number any attacker's own Firebase project would mint a token
    // that passes (the issuer is derived from `aud`), so an unpinned verifier fails closed.
    if (!projectNumber) return { ok: false, reason: 'PROJECT_NUMBER_NOT_CONFIGURED' };
    if (aud !== projectNumber) return { ok: false, reason: 'INVALID_AUDIENCE' };
    const expectedIssuer = `https://firebaseappcheck.googleapis.com/${aud || projectNumber}`;
    if (String(payload.iss || '') !== expectedIssuer) return { ok: false, reason: 'INVALID_ISSUER' };

    const appId = String(payload.sub || '');
    if (allowedAppIds.length > 0 && !allowedAppIds.includes(appId)) {
      return { ok: false, reason: 'APP_ID_NOT_ALLOWED' };
    }

    return { ok: true, appId, audience: aud };
  }

  return {
    mode,
    enabled: mode !== APP_CHECK_MODES.OFF,
    verify,
    resetKeyCache() {
      cachedKeys = new Map();
      cachedUntil = 0;
      refreshBlockedUntil = 0;
      lastRefreshAt = 0;
      lastRefreshError = null;
    }
  };
}

/**
 * One line for a production boot with App Check not enforcing.
 *
 * The app refuses to send without a token, so it looks protected from the client side, but the
 * server does not verify that token unless the mode says enforce. The device cap, the free-coin
 * ceilings and push registration all rest on a claim nothing checks. This does not change the
 * default: enforcing before Play Integrity is registered in Play Console would refuse every money
 * route at launch, and that registration is Sam's step. It makes the state impossible to miss
 * instead of quiet.
 */
export function appCheckBootWarning({ mode, nodeEnv = '' } = {}) {
  const resolved = mode || APP_CHECK_MODES.OFF;
  if (String(nodeEnv || '').toLowerCase() !== 'production') return null;
  if (resolved === APP_CHECK_MODES.ENFORCE) return null;
  return JSON.stringify({
    level: 'warn',
    msg: 'app_check_not_enforcing',
    mode: resolved,
    advisory: ['device cap', 'free-coin ceilings', 'push registration'],
    detail: 'The app sends an App Check token and the server does not verify it, so these limits rest on a claim nothing checks.',
    howToEnable: 'Register Play Integrity in Play Console, then set APP_CHECK_MODE=enforce. Money routes can ramp first with APP_CHECK_MONEY_MODE=enforce.'
  });
}

/** Paths that cannot carry an App Check token because a provider calls them. */
export function isAppCheckExemptPath(pathname) {
  return (
    pathname === '/live' ||
    pathname === '/health' ||
    pathname === '/ready' ||
    pathname === '/api/webhooks/livekit' ||
    pathname === '/api/billing/webhook/play-rtdn'
  );
}
