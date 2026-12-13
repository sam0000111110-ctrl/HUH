// Production hardening helpers: security headers, response compression,
// conditional GET, HTTP timeouts, in-memory rate limiting, production env
// validation. No external dependencies.

import crypto from 'node:crypto';
import zlib from 'node:zlib';

export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'"
};

export function applySecurityHeaders(res) {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
}

/**
 * The caller's address. With TRUST_PROXY=true the proxy's own entry is the one to trust: each
 * proxy appends the address it saw, so the entries on the LEFT are whatever the client sent.
 * TRUST_PROXY_HOPS is how many trusted proxies sit in front of this server (default 1, a
 * single load balancer). The address is read that many entries from the RIGHT.
 */
export function getClientIp(req, env = process.env) {
  if (env.TRUST_PROXY === 'true') {
    const entries = String(req.headers['x-forwarded-for'] || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const hops = Math.max(1, Math.floor(Number(env.TRUST_PROXY_HOPS) || 1));
    if (entries.length > 0) {
      return entries[Math.max(0, entries.length - hops)];
    }
  }
  return req.socket?.remoteAddress || 'unknown';
}

/** Fixed-window per-key limiter. Single-instance only; use Redis/edge limits when scaling out. */
export class RateLimiter {
  constructor({ limit = 120, windowMs = 60_000, maxKeys = 50_000, now = () => Date.now() } = {}) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.maxKeys = maxKeys;
    this.now = now;
    this.hits = new Map();
  }

  check(key) {
    const t = this.now();
    let entry = this.hits.get(key);
    if (!entry || t >= entry.resetAt) {
      if (this.hits.size >= this.maxKeys) this.prune(t);
      entry = { count: 0, resetAt: t + this.windowMs };
      this.hits.set(key, entry);
    }
    entry.count += 1;
    return {
      allowed: entry.count <= this.limit,
      remaining: Math.max(0, this.limit - entry.count),
      retryAfterSec: Math.ceil((entry.resetAt - t) / 1000)
    };
  }

  prune(t = this.now()) {
    for (const [k, v] of this.hits) if (t >= v.resetAt) this.hits.delete(k);
    if (this.hits.size >= this.maxKeys) this.hits.clear();
  }
}

export function createRateLimiter(env = process.env) {
  return new RateLimiter({
    limit: Number(env.RATE_LIMIT_PER_MINUTE) || 120
  });
}

/**
 * Money endpoints get their own per-user budget. The global limiter keys on the
 * client IP, which does nothing against one account rotating IPs or hammering a
 * single expensive route, so spending, gifting and payouts are counted per uid.
 */
export function createMoneyRateLimiter(env = process.env) {
  return new RateLimiter({
    limit: Number(env.MONEY_RATE_LIMIT_PER_MINUTE) || 30,
    windowMs: 60_000
  });
}

/**
 * Stricter per-user budgets for the routes where one extra call is expensive: a payout
 * request, a purchase or subscription verification (token guessing), a paid-media unlock.
 * These sit on top of the general per-route money limiter above. `0` in the env value
 * is ignored (bad values fall back to the default), so a typo cannot switch a limit off.
 */
export const STRICT_MONEY_ROUTE_LIMITS = Object.freeze({
  '/api/payouts/request': { limit: 5, windowMs: 3_600_000, envKey: 'PAYOUT_REQUEST_LIMIT_PER_HOUR' },
  '/api/payouts/cancel': { limit: 10, windowMs: 3_600_000, envKey: 'PAYOUT_CANCEL_LIMIT_PER_HOUR' },
  '/api/billing/verify-play-subscription': { limit: 10, windowMs: 60_000, envKey: 'SUBSCRIPTION_VERIFY_LIMIT_PER_MINUTE' },
  '/api/billing/verify-play-purchase': { limit: 10, windowMs: 60_000, envKey: 'PURCHASE_VERIFY_LIMIT_PER_MINUTE' },
  '/api/paid-media/unlock': { limit: 20, windowMs: 60_000, envKey: 'UNLOCK_LIMIT_PER_MINUTE' },
  '/api/wallet/daily-bonus': { limit: 5, windowMs: 60_000, envKey: 'DAILY_BONUS_LIMIT_PER_MINUTE' },
  '/api/wallet/mission-reward': { limit: 10, windowMs: 60_000, envKey: 'MISSION_REWARD_LIMIT_PER_MINUTE' }
});

export function createStrictMoneyRateLimiters(env = process.env) {
  const map = new Map();
  for (const [route, cfg] of Object.entries(STRICT_MONEY_ROUTE_LIMITS)) {
    const n = Math.floor(Number(env[cfg.envKey]));
    map.set(route, new RateLimiter({ limit: Number.isFinite(n) && n > 0 ? n : cfg.limit, windowMs: cfg.windowMs }));
  }
  return {
    check(uid, route) {
      const l = map.get(route);
      return l ? l.check(uid) : { allowed: true, remaining: Infinity, retryAfterSec: 0 };
    }
  };
}

/**
 * Returns a list of fatal problems for a production environment.
 * Empty list means the configuration passes. Only runs when NODE_ENV=production.
 */
export function validateProductionEnv(env = process.env) {
  if (env.NODE_ENV !== 'production') return [];
  const problems = [];
  const required = ['LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'FIREBASE_PROJECT_ID', 'DATABASE_URL', 'GOOGLE_PLAY_SERVICE_ACCOUNT_JSON'];
  for (const key of required) if (!String(env[key] || '').trim()) problems.push(`${key} is required in production`);
  if (env.ALLOW_DEV_AUTH === 'true') problems.push('ALLOW_DEV_AUTH must not be true in production');
  if (env.ALLOW_ADMIN_API_KEY_IN_PROD === 'true') problems.push('ALLOW_ADMIN_API_KEY_IN_PROD must not be true in production');
  if (env.ALLOW_MISSING_OBFUSCATED_ACCOUNT_ID === 'true') problems.push('ALLOW_MISSING_OBFUSCATED_ACCOUNT_ID must not be true in production: it lets a purchase token be credited to any account');
  const url = String(env.LIVEKIT_URL || '');
  if (url && !/^wss:\/\//i.test(url)) problems.push('LIVEKIT_URL must use wss://');
  if (/your[_-]|replace_with|example/i.test(`${env.LIVEKIT_API_KEY || ''}${env.LIVEKIT_API_SECRET || ''}${env.FIREBASE_PROJECT_ID || ''}`)) {
    problems.push('Placeholder values from .env.example are still set');
  }
  if (/ayer_password@localhost/.test(String(env.DATABASE_URL || ''))) problems.push('DATABASE_URL still uses the example credentials');
  // UGC moderation. Without a provider key the service falls back to keyword matching, and an
  // image sample comes back CLEAN with the note "external key unset": every image would pass.
  // That is a silent no-op in front of the content Play reviews, so production must either
  // configure a provider or say out loud that it accepts keyword-only moderation.
  const moderationProvider = String(env.MODERATION_PROVIDER || '').trim().toLowerCase();
  const hasModerationKey = Boolean(
    String(env.GOOGLE_VISION_API_KEY || '').trim() ||
    (String(env.SIGHTENGINE_API_USER || '').trim() && String(env.SIGHTENGINE_API_SECRET || '').trim()) ||
    String(env.OPENAI_API_KEY || '').trim()
  );
  if (!hasModerationKey && moderationProvider !== 'heuristic_local') {
    problems.push('No moderation provider is configured (GOOGLE_VISION_API_KEY, SIGHTENGINE_API_USER/SECRET or OPENAI_API_KEY): image samples would all come back CLEAN. Set a key, or set MODERATION_PROVIDER=heuristic_local to accept keyword-only moderation');
  }
  // The chat-media gate scores every image through that same provider. With it on and only the
  // keyword fallback configured, every chat image comes back CLEAN and passes: a gate that cannot
  // say no is worse than none, because the flag says the images are checked.
  if (String(env.CHAT_MEDIA_MODERATION_ENABLED || '').trim().toLowerCase() === 'true' && !hasModerationKey) {
    problems.push('CHAT_MEDIA_MODERATION_ENABLED is on with no image moderation provider key: every chat image would score CLEAN and pass. Configure GOOGLE_VISION_API_KEY, SIGHTENGINE_API_USER/SECRET or OPENAI_API_KEY, or turn the flag off');
  }
  // Everything that must not be duplicated lives in process memory: rate limits, the
  // match queue and live call state. Two replicas would silently split them.
  const instances = Number(env.INSTANCE_COUNT || env.REPLICA_COUNT || 1);
  if (Number.isFinite(instances) && instances > 1) {
    problems.push('INSTANCE_COUNT > 1 is not supported: rate limits, the match queue and call state are per process');
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Transport hardening: response compression, conditional GET (ETag) and HTTP
// server timeouts. All pure Node built-ins; every threshold is env-tunable and
// clamped, so a bad environment value cannot disable the protection.
// ---------------------------------------------------------------------------

/** Payloads below this size are not worth a gzip round trip. */
export const COMPRESSION_THRESHOLD_BYTES = 1024;
/** Above this size the payload is compressed even if it compresses badly. */
export const COMPRESSION_FORCE_BYTES = 8 * 1024 * 1024;

function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

/** True when an Accept-Encoding header allows gzip (q=0 refuses it). */
export function acceptsGzip(acceptEncoding) {
  const header = String(acceptEncoding || '').trim().toLowerCase();
  if (!header) return false;
  for (const part of header.split(',')) {
    const [tokenRaw, ...params] = part.split(';');
    const token = tokenRaw.trim();
    if (token !== 'gzip' && token !== '*') continue;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    if (!q) return true;
    const quality = Number(q.slice(2));
    return Number.isFinite(quality) ? quality > 0 : true;
  }
  return false;
}

/**
 * Compress a JSON body when the client accepts gzip and the body is big enough.
 * Returns the bytes to write plus the Content-Encoding to advertise (or null).
 */
export function compressPayload(body, { acceptEncoding = '', thresholdBytes = COMPRESSION_THRESHOLD_BYTES, forceBytes = COMPRESSION_FORCE_BYTES } = {}) {
  const raw = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ''), 'utf8');
  if (!acceptsGzip(acceptEncoding)) return { body: raw, encoding: null, savedBytes: 0 };
  if (raw.length < thresholdBytes) return { body: raw, encoding: null, savedBytes: 0 };
  let compressed;
  try {
    compressed = zlib.gzipSync(raw, { level: zlib.constants.Z_BEST_SPEED });
  } catch {
    return { body: raw, encoding: null, savedBytes: 0 };
  }
  // Tiny or already-compressed payloads can grow; keep the original unless it is large.
  if (compressed.length >= raw.length && raw.length < forceBytes) {
    return { body: raw, encoding: null, savedBytes: 0 };
  }
  return { body: compressed, encoding: 'gzip', savedBytes: raw.length - compressed.length };
}

/**
 * Weak ETag for a response body: stable for identical bytes, cheap to compare.
 *
 * A cache validator, and nothing else: the digest is computed per response, returned to the client
 * that already has the body it describes, never stored, and no authorisation decision reads it.
 * Collision resistance is the one property an ETag needs - two different bodies must never share a
 * validator - and SHA-1 does not have it, so this is SHA-256. A password hash needs more than that,
 * which is why a plain digest is the right tool here rather than a shortcut.
 */
export function weakEtag(body) {
  const raw = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ''), 'utf8');
  // A cache validator over a response body, not a secret hash: the client already holds the body
  // this describes, the digest is never stored and never compared against a secret, and no
  // authorisation decision reads it. CodeQL reaches this line only because the bodies hashed here
  // carry uid-derived fields.
  // codeql[js/insufficient-password-hash]
  const digest = crypto.createHash('sha256').update(raw).digest('base64url');
  return `W/"${raw.length.toString(36)}-${digest}"`;
}

/** RFC 9110 weak comparison between an If-None-Match header and our ETag. */
export function etagMatches(ifNoneMatch, etag) {
  if (!ifNoneMatch || !etag) return false;
  const strip = (v) => String(v).trim().replace(/^W\//, '');
  const target = strip(etag);
  return String(ifNoneMatch)
    .split(',')
    .map((part) => strip(part))
    .some((part) => part === '*' || part === target);
}

/** HTTP server timeouts, clamped so no environment value can widen them unsafely. */
export function resolveHttpTimeouts(env = process.env) {
  const headersTimeoutMs = clampInt(env.HTTP_HEADERS_TIMEOUT_MS, 20_000, 5_000, 60_000);
  const keepAliveTimeoutMs = clampInt(env.HTTP_KEEPALIVE_TIMEOUT_MS, 5_000, 1_000, 60_000);
  return {
    // Node requires requestTimeout to cover the body, headers included.
    requestTimeoutMs: clampInt(env.HTTP_REQUEST_TIMEOUT_MS, 30_000, 10_000, 300_000),
    // headersTimeout must stay above keepAliveTimeout or idle sockets get killed early.
    headersTimeoutMs: Math.max(headersTimeoutMs, keepAliveTimeoutMs + 1_000),
    keepAliveTimeoutMs,
    maxHeadersCount: clampInt(env.HTTP_MAX_HEADERS, 100, 20, 2_000)
  };
}

/** Apply the resolved timeouts to an http.Server instance. */
export function applyHttpTimeouts(server, env = process.env) {
  const timeouts = resolveHttpTimeouts(env);
  server.requestTimeout = timeouts.requestTimeoutMs;
  server.headersTimeout = timeouts.headersTimeoutMs;
  server.keepAliveTimeout = timeouts.keepAliveTimeoutMs;
  server.maxHeadersCount = timeouts.maxHeadersCount;
  return timeouts;
}
