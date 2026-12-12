/**
 * Authentication for Google Pub/Sub push requests (used by Play RTDN).
 *
 * A Pub/Sub push subscription cannot send a custom header such as x-rtdn-secret. What it can do is
 * attach a Google-signed OIDC JWT in the Authorization header, with the `email` of the push service
 * account and an `aud` you choose. This verifies that token against Google's published keys.
 *
 * PLAY_RTDN_AUTH picks what the RTDN route accepts:
 *   secret  (default) only the x-rtdn-secret header, exactly as before
 *   oidc    only a valid Pub/Sub OIDC token
 *   either  a valid OIDC token or the secret header (use while switching over)
 * OIDC needs PLAY_RTDN_OIDC_AUDIENCE (the audience set on the subscription) and
 * PLAY_RTDN_OIDC_EMAIL (the push auth service account). Without both, OIDC fails closed.
 */
import crypto from 'node:crypto';
import { createTimedFetch, withOutboundRetry } from './outboundHttp.js';

const JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const JWKS_TTL_MS = 6 * 60 * 60 * 1000;
const CLOCK_SKEW_SECONDS = 60;
// This runs on the Play RTDN webhook, which Google retries on a schedule of its own, so a slow answer
// is worse than a fast refusal: the push is redelivered and the reconciliation sweep is behind it.
const DEFAULT_JWKS_TIMEOUT_MS = 5_000;
const DEFAULT_FAILURE_BACKOFF_MS = 15_000;
// The floor between two forced refreshes, so a flood of tokens naming a key nobody has cannot turn
// into a flood of calls to Google.
const DEFAULT_MIN_REFRESH_INTERVAL_MS = 5_000;
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);

export const RTDN_AUTH_MODES = Object.freeze({ SECRET: 'secret', OIDC: 'oidc', EITHER: 'either' });

export function resolveRtdnAuthMode(env = process.env) {
  const raw = String(env.PLAY_RTDN_AUTH || '').trim().toLowerCase();
  if (raw === RTDN_AUTH_MODES.OIDC) return RTDN_AUTH_MODES.OIDC;
  if (raw === RTDN_AUTH_MODES.EITHER) return RTDN_AUTH_MODES.EITHER;
  return RTDN_AUTH_MODES.SECRET;
}

function b64urlDecode(input) {
  const n = String(input || '').replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(n + '='.repeat((4 - (n.length % 4)) % 4), 'base64');
}

function decodeJwt(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  try {
    return {
      header: JSON.parse(b64urlDecode(parts[0]).toString('utf8')),
      payload: JSON.parse(b64urlDecode(parts[1]).toString('utf8')),
      signingInput: `${parts[0]}.${parts[1]}`,
      signature: b64urlDecode(parts[2])
    };
  } catch {
    return null;
  }
}

export function bearerToken(headerValue) {
  const m = /^Bearer\s+(.+)$/i.exec(String(headerValue || '').trim());
  return m ? m[1].trim() : '';
}

export function createPubsubOidcVerifier({
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  jwksTtlMs = JWKS_TTL_MS,
  jwksTimeoutMs = DEFAULT_JWKS_TIMEOUT_MS,
  failureBackoffMs = DEFAULT_FAILURE_BACKOFF_MS,
  minRefreshIntervalMs = DEFAULT_MIN_REFRESH_INTERVAL_MS
} = {}) {
  const audience = String(env.PLAY_RTDN_OIDC_AUDIENCE || '').trim();
  const email = String(env.PLAY_RTDN_OIDC_EMAIL || '').trim().toLowerCase();
  let keys = new Map();
  let until = 0;
  let refreshBlockedUntil = 0;
  let lastRefreshAt = 0;
  let lastRefreshError = null;

  /**
   * Google's published signing keys.
   *
   * A key rotation used to be answered from a six-hour cache: the new kid was simply not there, and
   * every RTDN push in that window was refused as UNKNOWN_KEY_ID. Two things fix that. A kid we do
   * not hold forces one refresh (rate-limited, so it cannot be driven by a flood of bad tokens), and
   * the response's own `Cache-Control: max-age` decides how long the keys are trusted, instead of a
   * constant this file picked.
   *
   * A refresh that fails keeps the keys already held: a Google outage must not stop the webhook, and
   * the keys in hand are the ones that verified the last push.
   */
  async function loadKeys({ force = false } = {}) {
    const nowMs = now();
    if (!force && keys.size > 0 && nowMs < until) return keys;
    const forced = force && nowMs - lastRefreshAt >= minRefreshIntervalMs;
    if (nowMs < refreshBlockedUntil || (force && !forced)) {
      if (keys.size > 0) return keys;
      throw new Error(`JWKS refresh suppressed after a recent failure (${lastRefreshError || 'unknown error'})`);
    }
    if (typeof fetchImpl !== 'function') throw new Error('no fetch implementation available');

    const timedFetch = createTimedFetch({ fetchImpl, timeoutMs: jwksTimeoutMs });
    try {
      const { next, ttlMs } = await withOutboundRetry(async () => {
        lastRefreshAt = now();
        const res = await timedFetch(JWKS_URL, { headers: { Accept: 'application/json' } });
        if (!res || !res.ok) {
          const err = new Error(`JWKS fetch failed (${res ? res.status : 'no response'})`);
          err.status = res ? res.status : 0;
          throw err;
        }
        const body = await res.json();
        const parsed = new Map();
        for (const jwk of body?.keys || []) {
          if (!jwk?.kid) continue;
          try {
            parsed.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: 'jwk' }));
          } catch {
            // skip keys we cannot parse
          }
        }
        if (parsed.size === 0) throw new Error('JWKS returned no usable keys');
        const cacheControl = String((res.headers && res.headers.get && res.headers.get('cache-control')) || '');
        const maxAge = /max-age=(\d+)/i.exec(cacheControl);
        const ttlMs = maxAge ? Math.max(60_000, Number(maxAge[1]) * 1000) : jwksTtlMs;
        return { next: parsed, ttlMs };
      }, { retries: 1, baseDelayMs: 150 });
      keys = next;
      until = now() + ttlMs;
      refreshBlockedUntil = 0;
      lastRefreshError = null;
      return keys;
    } catch (err) {
      refreshBlockedUntil = now() + failureBackoffMs;
      lastRefreshError = err?.code || err?.message || 'error';
      if (keys.size > 0) return keys;
      throw err;
    }
  }

  async function verify(token) {
    if (!audience || !email) return { ok: false, reason: 'OIDC_NOT_CONFIGURED' };
    const raw = String(token || '').trim();
    if (!raw) return { ok: false, reason: 'MISSING_TOKEN' };
    const d = decodeJwt(raw);
    if (!d) return { ok: false, reason: 'MALFORMED_TOKEN' };
    if (String(d.header.alg || '').toUpperCase() !== 'RS256') return { ok: false, reason: 'UNSUPPORTED_ALG' };
    if (!d.header.kid) return { ok: false, reason: 'MISSING_KEY_ID' };
    let k;
    try {
      k = await loadKeys();
    } catch (err) {
      return { ok: false, reason: 'JWKS_UNAVAILABLE', error: err.message };
    }
    let pub = k.get(d.header.kid);
    if (!pub) {
      // The rotation case: Google signed this push with a key this process has never seen. Ask once
      // more before refusing, instead of refusing for the rest of the cache's life.
      try {
        const refreshed = await loadKeys({ force: true });
        pub = refreshed.get(d.header.kid);
      } catch (err) {
        return { ok: false, reason: 'JWKS_UNAVAILABLE', error: err.message };
      }
    }
    if (!pub) return { ok: false, reason: 'UNKNOWN_KEY_ID' };
    if (!crypto.verify('RSA-SHA256', Buffer.from(d.signingInput), pub, d.signature)) {
      return { ok: false, reason: 'INVALID_SIGNATURE' };
    }
    const exp = Number(d.payload.exp);
    if (!Number.isFinite(exp)) return { ok: false, reason: 'MISSING_EXPIRY' };
    if (exp + CLOCK_SKEW_SECONDS < Math.floor(now() / 1000)) return { ok: false, reason: 'EXPIRED' };
    if (!ISSUERS.has(String(d.payload.iss || ''))) return { ok: false, reason: 'INVALID_ISSUER' };
    if (String(d.payload.aud || '') !== audience) return { ok: false, reason: 'INVALID_AUDIENCE' };
    if (String(d.payload.email || '').toLowerCase() !== email) return { ok: false, reason: 'EMAIL_NOT_ALLOWED' };
    if (d.payload.email_verified !== true) return { ok: false, reason: 'EMAIL_NOT_VERIFIED' };
    return { ok: true };
  }

  return {
    verify,
    configured: Boolean(audience && email),
    resetKeyCache() {
      keys = new Map();
      until = 0;
      refreshBlockedUntil = 0;
      lastRefreshAt = 0;
      lastRefreshError = null;
    }
  };
}
