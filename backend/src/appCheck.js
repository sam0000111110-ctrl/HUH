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

const JWKS_URL = 'https://firebaseappcheck.googleapis.com/v1/jwks';
const JWKS_TTL_MS = 6 * 60 * 60 * 1000;
const CLOCK_SKEW_SECONDS = 60;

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
  jwksTtlMs = JWKS_TTL_MS
} = {}) {
  const mode = resolveAppCheckMode(env);
  const projectNumber = String(env.FIREBASE_PROJECT_NUMBER || '').trim();
  const allowedAppIds = String(env.APP_CHECK_ALLOWED_APP_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  let cachedKeys = new Map();
  let cachedUntil = 0;

  async function loadKeys() {
    if (cachedKeys.size > 0 && now() < cachedUntil) return cachedKeys;
    if (typeof fetchImpl !== 'function') throw new Error('no fetch implementation available');
    const res = await fetchImpl(JWKS_URL, { headers: { Accept: 'application/json' } });
    if (!res || !res.ok) throw new Error(`App Check JWKS fetch failed (${res ? res.status : 'no response'})`);
    const body = await res.json();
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
    return keys;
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
    const publicKey = keys.get(header.kid);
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
