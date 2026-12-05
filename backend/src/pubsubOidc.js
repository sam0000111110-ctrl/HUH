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

const JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const JWKS_TTL_MS = 6 * 60 * 60 * 1000;
const CLOCK_SKEW_SECONDS = 60;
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

export function createPubsubOidcVerifier({ env = process.env, fetchImpl = globalThis.fetch, now = () => Date.now() } = {}) {
  const audience = String(env.PLAY_RTDN_OIDC_AUDIENCE || '').trim();
  const email = String(env.PLAY_RTDN_OIDC_EMAIL || '').trim().toLowerCase();
  let keys = new Map();
  let until = 0;

  async function loadKeys() {
    if (keys.size > 0 && now() < until) return keys;
    if (typeof fetchImpl !== 'function') throw new Error('no fetch implementation available');
    const res = await fetchImpl(JWKS_URL, { headers: { Accept: 'application/json' } });
    if (!res || !res.ok) throw new Error(`JWKS fetch failed (${res ? res.status : 'no response'})`);
    const body = await res.json();
    const next = new Map();
    for (const jwk of body?.keys || []) {
      if (!jwk?.kid) continue;
      try {
        next.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: 'jwk' }));
      } catch {
        // skip keys we cannot parse
      }
    }
    if (next.size === 0) throw new Error('JWKS returned no usable keys');
    keys = next;
    until = now() + JWKS_TTL_MS;
    return keys;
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
    const pub = k.get(d.header.kid);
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

  return { verify, configured: Boolean(audience && email), resetKeyCache() { keys = new Map(); until = 0; } };
}
