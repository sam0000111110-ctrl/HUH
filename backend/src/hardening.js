// Production hardening helpers: security headers, in-memory rate limiting,
// production env validation. No external dependencies.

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

export function getClientIp(req, env = process.env) {
  if (env.TRUST_PROXY === 'true') {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (fwd) return fwd;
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
  const url = String(env.LIVEKIT_URL || '');
  if (url && !/^wss:\/\//i.test(url)) problems.push('LIVEKIT_URL must use wss://');
  if (/your[_-]|replace_with|example/i.test(`${env.LIVEKIT_API_KEY || ''}${env.LIVEKIT_API_SECRET || ''}${env.FIREBASE_PROJECT_ID || ''}`)) {
    problems.push('Placeholder values from .env.example are still set');
  }
  if (/ayer_password@localhost/.test(String(env.DATABASE_URL || ''))) problems.push('DATABASE_URL still uses the example credentials');
  // Everything that must not be duplicated lives in process memory: rate limits, the
  // match queue and live call state. Two replicas would silently split them.
  const instances = Number(env.INSTANCE_COUNT || env.REPLICA_COUNT || 1);
  if (Number.isFinite(instances) && instances > 1) {
    problems.push('INSTANCE_COUNT > 1 is not supported: rate limits, the match queue and call state are per process');
  }
  return problems;
}
