import crypto from 'node:crypto';
import { CallEngineError } from './callEngine.js';
import { getClientIp } from './hardening.js';
import { createTimedFetch, withOutboundRetry } from './outboundHttp.js';

const GOOGLE_CERTS_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
// The certificate fetch is on the path of every authenticated request, so its budget is short on
// purpose: a slow answer from Google is the same outage as a refused one, and the cached keys are
// good for another hour of serving.
const DEFAULT_CERTS_TIMEOUT_MS = 5_000;
// After a failed refresh, serve the keys already held and do not call Google again for this long.
// Without it every request during an outage queues on its own 5s attempt, which is the stuck queue
// the audit found rather than a failed request.
const DEFAULT_CERTS_RETRY_BACKOFF_MS = 15_000;
// The floor between two forced refreshes, so a flood of tokens naming a key nobody has cannot turn
// into a flood of calls to Google.
const MIN_FORCED_REFRESH_INTERVAL_MS = 5_000;
let cachedCerts = null;
let cachedCertsExpiresAt = 0;
let certsRefreshBlockedUntil = 0;
let certsLastRefreshAt = 0;

export const ADMIN_ROLES = Object.freeze({
  NONE: 'NONE',
  SUPER_ADMIN: 'SUPER_ADMIN',
  FINANCE_ADMIN: 'FINANCE_ADMIN',
  MODERATION_ADMIN: 'MODERATION_ADMIN',
  AGENCY_MANAGER: 'AGENCY_MANAGER'
});

const VALID_ADMIN_ROLE_SET = new Set(Object.values(ADMIN_ROLES));
const ASSIGNABLE_ADMIN_ROLES = new Set([
  ADMIN_ROLES.SUPER_ADMIN,
  ADMIN_ROLES.FINANCE_ADMIN,
  ADMIN_ROLES.MODERATION_ADMIN,
  ADMIN_ROLES.AGENCY_MANAGER
]);

export const ADMIN_PERMISSIONS = Object.freeze({
  AGE_REVIEWS: 'AGE_REVIEWS',
  REPORTS_MODERATION: 'REPORTS_MODERATION',
  USER_STATUS: 'USER_STATUS',
  MODERATION_SAMPLES: 'MODERATION_SAMPLES',
  STREAM_TERMINATE: 'STREAM_TERMINATE',
  PAYOUTS_REVIEW: 'PAYOUTS_REVIEW',
  // There is no permission for reading an account number, because the platform holds none to read.
  // PAYOUTS_IBAN_REVEAL was the one permission that existed only to open a stored IBAN to a finance
  // operator, and it went with the route, the column and the destination row it guarded.
  ECONOMY_CONFIG_READ: 'ECONOMY_CONFIG_READ',
  ECONOMY_CONFIG_WRITE: 'ECONOMY_CONFIG_WRITE',
  BILLING_VOID: 'BILLING_VOID',
  HOST_APPLICATIONS: 'HOST_APPLICATIONS',
  AGENCY_ROLES_WRITE: 'AGENCY_ROLES_WRITE',
  ADMIN_ROLES_WRITE: 'ADMIN_ROLES_WRITE',
  CALLS_READ: 'CALLS_READ',
  CALLS_WRITE: 'CALLS_WRITE',
  BADGES_READ: 'BADGES_READ',
  BADGES_WRITE: 'BADGES_WRITE',
  AUDIT_LOGS_READ: 'AUDIT_LOGS_READ',
  APP_COPY_WRITE: 'APP_COPY_WRITE',
  // The content-purge queue is operator-only: it lists rows the sweep gave up on, and requeueing one
  // spends that row's attempt budget again. Both are super admin through the matrix below.
  CONTENT_PURGE_READ: 'CONTENT_PURGE_READ',
  CONTENT_PURGE_REQUEUE: 'CONTENT_PURGE_REQUEUE',
  // The send-coins switch. Super admin only through the matrix below: it decides whether an account
  // can turn earned coins into money at all, which is a stronger thing than reviewing a withdrawal.
  COIN_TRANSFER_ADMIN: 'COIN_TRANSFER_ADMIN',
  // The agent program: issuing a reward, and recording how one agent is paid. Minting coins for an
  // account is a stronger power than reviewing a withdrawal, so it is super admin only through the
  // matrix below - a finance operator who approves payouts does not thereby create coins.
  AGENT_REWARDS_ADMIN: 'AGENT_REWARDS_ADMIN'
});

const ROLE_PERMISSION_MATRIX = Object.freeze({
  [ADMIN_ROLES.SUPER_ADMIN]: new Set(Object.values(ADMIN_PERMISSIONS)),
  [ADMIN_ROLES.FINANCE_ADMIN]: new Set([
    ADMIN_PERMISSIONS.PAYOUTS_REVIEW,
    ADMIN_PERMISSIONS.ECONOMY_CONFIG_READ,
    ADMIN_PERMISSIONS.BILLING_VOID,
    ADMIN_PERMISSIONS.CALLS_READ,
    ADMIN_PERMISSIONS.CALLS_WRITE,
    ADMIN_PERMISSIONS.AUDIT_LOGS_READ
  ]),
  [ADMIN_ROLES.MODERATION_ADMIN]: new Set([
    ADMIN_PERMISSIONS.AGE_REVIEWS,
    ADMIN_PERMISSIONS.REPORTS_MODERATION,
    ADMIN_PERMISSIONS.USER_STATUS,
    ADMIN_PERMISSIONS.MODERATION_SAMPLES,
    ADMIN_PERMISSIONS.STREAM_TERMINATE
  ]),
  [ADMIN_ROLES.AGENCY_MANAGER]: new Set([
    ADMIN_PERMISSIONS.HOST_APPLICATIONS,
    ADMIN_PERMISSIONS.AGENCY_ROLES_WRITE
  ]),
  [ADMIN_ROLES.NONE]: new Set()
});

/**
 * The role an account actually holds.
 *
 * Only a recognised role string grants anything. An unrecognised one grants NONE - a role written by
 * a newer build, or a typo, must not resolve to the most powerful role - and a blank one grants NONE
 * too: a bare `isAdmin` boolean is not a role, and reading it as the highest role is the fail-open
 * this resolver exists to remove. An account that should be an admin carries an explicit role.
 */
export function normalizeAdminRole(rawRole) {
  const upper = String(rawRole || '').trim().toUpperCase();
  return VALID_ADMIN_ROLE_SET.has(upper) ? upper : ADMIN_ROLES.NONE;
}

export function resolveEffectiveAdminRole(user) {
  if (!user) return ADMIN_ROLES.NONE;
  // One resolution. Nothing here consults `isAdmin`.
  return normalizeAdminRole(user.adminRole);
}

// Which permissions move money. A list rather than a judgement at each rule site, so the boundary is
// something a reviewer can read: the panel groups these apart, and the two-person payout rule is
// written against the payout pair rather than against "anything that looks financial".
export const MONEY_ADMIN_PERMISSIONS = Object.freeze([
  ADMIN_PERMISSIONS.PAYOUTS_REVIEW,
  ADMIN_PERMISSIONS.BILLING_VOID,
  ADMIN_PERMISSIONS.COIN_TRANSFER_ADMIN,
  ADMIN_PERMISSIONS.AGENT_REWARDS_ADMIN,
  ADMIN_PERMISSIONS.ECONOMY_CONFIG_WRITE
]);

// The super admin's set is implicit, not stored. A stored list would be materialised once and then
// silently miss every permission that ships later, and the one account that must never be quietly
// narrowed is this one.
//
// The exclusion list is empty now: the one permission that was withheld from the super admin was
// PAYOUTS_IBAN_REVEAL, and it went with the account number it opened. The mechanism stays, and so
// does the field it feeds in the catalogue response, so that a permission the super admin must not
// hold has somewhere to be named instead of being enforced by a route forgetting to check it.
export const SUPER_ADMIN_EXCLUDED_PERMISSIONS = Object.freeze([]);

const PERMISSION_GROUPS = Object.freeze({
  AGE_REVIEWS: 'MODERATION',
  REPORTS_MODERATION: 'MODERATION',
  USER_STATUS: 'MODERATION',
  MODERATION_SAMPLES: 'MODERATION',
  STREAM_TERMINATE: 'MODERATION',
  PAYOUTS_REVIEW: 'MONEY',
  BILLING_VOID: 'MONEY',
  COIN_TRANSFER_ADMIN: 'MONEY',
  AGENT_REWARDS_ADMIN: 'MONEY',
  ECONOMY_CONFIG_WRITE: 'MONEY',
  ECONOMY_CONFIG_READ: 'ECONOMY',
  CALLS_READ: 'OPERATIONS',
  CALLS_WRITE: 'OPERATIONS',
  HOST_APPLICATIONS: 'AGENCY',
  AGENCY_ROLES_WRITE: 'AGENCY',
  ADMIN_ROLES_WRITE: 'GOVERNANCE',
  AUDIT_LOGS_READ: 'GOVERNANCE',
  BADGES_READ: 'CONTENT',
  BADGES_WRITE: 'CONTENT',
  APP_COPY_WRITE: 'CONTENT',
  CONTENT_PURGE_READ: 'CONTENT',
  CONTENT_PURGE_REQUEUE: 'CONTENT'
});

/** Every permission the platform has, with the group the panel shows it under and whether it moves money. */
export function adminPermissionCatalog() {
  return Object.values(ADMIN_PERMISSIONS)
    .map((name) => ({
      name,
      group: PERMISSION_GROUPS[name] || 'PLATFORM',
      money: MONEY_ADMIN_PERMISSIONS.includes(name)
    }))
    .sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
}

/** The four roles as the permission lists they stand for. Used to seed a grant, never to check one. */
export function adminRolePresets() {
  const presets = {};
  for (const role of Object.values(ADMIN_ROLES)) {
    if (role === ADMIN_ROLES.NONE) continue;
    presets[role] = [...ROLE_PERMISSION_MATRIX[role]].sort();
  }
  return presets;
}

/**
 * A stored grant list, cleaned: unknown names dropped, duplicates and blanks gone, sorted. Anything
 * the platform does not recognise is not a permission, so a typo or a name from a newer build
 * narrows rather than widens.
 */
export function normalizeAdminPermissions(list) {
  if (!Array.isArray(list)) return null;
  const known = new Set(Object.values(ADMIN_PERMISSIONS));
  const cleaned = list
    .map((entry) => String(entry || '').trim().toUpperCase())
    .filter((entry) => known.has(entry));
  return [...new Set(cleaned)].sort();
}

/**
 * What this account can actually do.
 *
 * The role decides whether the account is staff at all; the permissions decide what it may do. A
 * stored list wins for every role except SUPER_ADMIN, whose set stays implicit, and a role with no
 * stored list resolves to its preset - which is what every admin is today, so this changes nothing
 * until something is granted.
 */
export function resolveAdminPermissions(user) {
  const role = resolveEffectiveAdminRole(user);
  if (role === ADMIN_ROLES.NONE) return [];
  if (role === ADMIN_ROLES.SUPER_ADMIN) {
    return Object.values(ADMIN_PERMISSIONS)
      .filter((name) => !SUPER_ADMIN_EXCLUDED_PERMISSIONS.includes(name))
      .sort();
  }
  const stored = normalizeAdminPermissions(user && user.adminPermissions);
  if (stored) return stored;
  return [...ROLE_PERMISSION_MATRIX[role]].sort();
}

export function hasAdminPermission(user, permission) {
  return resolveAdminPermissions(user).includes(permission);
}

export function assertAdminPermission(user, permission) {
  const role = resolveEffectiveAdminRole(user);
  if (role === ADMIN_ROLES.NONE) {
    throw new CallEngineError('FORBIDDEN_ADMIN', 'صلاحية الإدارة مطلوبة', 403);
  }
  if (!hasAdminPermission(user, permission)) {
    throw new CallEngineError(
      'FORBIDDEN_ROLE_SCOPE',
      `دورك الإداري (${role}) لا يملك صلاحية تنفيذ هذا الإجراء (${permission}).`,
      403,
      { adminRole: role, requiredPermission: permission }
    );
  }
}

function decodeBase64UrlJson(segment) {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (segment.length % 4)) % 4);
  return JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
}

function decodeBase64UrlBuffer(segment) {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (segment.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

/**
 * The Firebase signing certificates, with the three things an outage needs: a deadline, a retry, and
 * the keys already held served instead of an error.
 *
 * `force` asks for a refresh because a token named a key we do not hold - the rotation case. It is
 * allowed past the cached expiry, but not past the failure backoff or the forced-refresh floor: a
 * refresh that keeps failing, or one per request, is how a key rotation becomes an outage of its
 * own.
 */
async function fetchFirebaseCerts(
  fetchImpl = globalThis.fetch,
  {
    timeoutMs = DEFAULT_CERTS_TIMEOUT_MS,
    failureBackoffMs = DEFAULT_CERTS_RETRY_BACKOFF_MS,
    minForcedRefreshMs = MIN_FORCED_REFRESH_INTERVAL_MS,
    force = false,
    now = () => Date.now()
  } = {}
) {
  const nowMs = now();
  if (!force && cachedCerts && nowMs < cachedCertsExpiresAt) {
    return cachedCerts;
  }
  const forced = force && nowMs - certsLastRefreshAt >= minForcedRefreshMs;
  if (nowMs < certsRefreshBlockedUntil || (force && !forced)) {
    if (cachedCerts) return cachedCerts;
    throw new Error('Failed to fetch Firebase public keys: refresh suppressed after a recent failure');
  }

  const timedFetch = createTimedFetch({ fetchImpl, timeoutMs });
  try {
    const { keys, maxAgeSec } = await withOutboundRetry(async () => {
      certsLastRefreshAt = Date.now();
      const res = await timedFetch(GOOGLE_CERTS_URL);
      if (!res.ok) {
        const err = new Error(`Failed to fetch Firebase public keys: ${res.status}`);
        err.status = res.status;
        throw err;
      }
      const cacheControl = res.headers.get('cache-control') || '';
      const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
      return { keys: await res.json(), maxAgeSec: maxAgeMatch ? Number(maxAgeMatch[1]) : 3600 };
    }, { retries: 1, baseDelayMs: 150 });
    cachedCerts = keys;
    cachedCertsExpiresAt = nowMs + maxAgeSec * 1000;
    certsRefreshBlockedUntil = 0;
    return cachedCerts;
  } catch (err) {
    certsRefreshBlockedUntil = Date.now() + failureBackoffMs;
    if (cachedCerts) {
      // The keys in hand verified every token before the outage and are still the keys Google
      // published; serving them for the length of an outage is what keeps the API up.
      console.error(
        `firebase_certs_stale: serving the cached signing keys because the refresh failed (${err?.code || err?.message || 'error'}). Refusing a refresh for ${Math.round(failureBackoffMs / 1000)}s.`
      );
      return cachedCerts;
    }
    throw err;
  }
}

/** Test seam: the certificate cache is process state, and a test that pins a fetch must start clean. */
export function resetFirebaseCertCache() {
  cachedCerts = null;
  cachedCertsExpiresAt = 0;
  certsRefreshBlockedUntil = 0;
  certsLastRefreshAt = 0;
}

export function parseConfiguredAdminRoleMap(env) {
  const map = new Map();
  const adminUids = String(env.ADMIN_UIDS || '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const uid of adminUids) {
    map.set(uid, ADMIN_ROLES.SUPER_ADMIN);
  }
  const rawMap = String(env.ADMIN_ROLE_MAP || '').trim();
  if (rawMap) {
    if (rawMap.startsWith('{')) {
      try {
        const parsed = JSON.parse(rawMap);
        for (const [uid, role] of Object.entries(parsed)) {
          const cleanRole = normalizeAdminRole(role);
          if (uid && cleanRole !== ADMIN_ROLES.NONE) {
            map.set(uid.trim(), cleanRole);
          }
        }
      } catch {
        // Ignore invalid JSON config safely
      }
    } else {
      for (const pair of rawMap.split(',')) {
        const [uid, role] = pair.split(':').map((s) => s?.trim());
        const cleanRole = normalizeAdminRole(role);
        if (uid && cleanRole !== ADMIN_ROLES.NONE) {
          map.set(uid, cleanRole);
        }
      }
    }
  }
  return map;
}

function timingSafeCompareStrings(a, b) {
  const hashA = crypto.createHash('sha256').update(String(a || ''), 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(String(b || ''), 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function extractClientIp(req, env) {
  const ip = getClientIp(req, env);
  return String(ip && ip !== 'unknown' ? ip : (req.connection?.remoteAddress || req.ip || '127.0.0.1')).trim();
}

function isIpAllowedForAdminKey(clientIp, env) {
  const configured = String(env.ADMIN_KEY_ALLOWED_IPS || '127.0.0.1,::1,::ffff:127.0.0.1')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (configured.includes('*')) return true;
  const normalizedIp = clientIp.replace(/^::ffff:/, '');
  return configured.some((allowed) => {
    const normAllowed = allowed.replace(/^::ffff:/, '');
    return clientIp === allowed || normalizedIp === normAllowed;
  });
}

/**
 * Verifies a Firebase Auth RS256 ID Token against Google's X.509 certificates.
 */
export async function verifyFirebaseIdToken(
  idToken,
  {
    projectId,
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_CERTS_TIMEOUT_MS,
    minForcedRefreshMs = MIN_FORCED_REFRESH_INTERVAL_MS
  } = {}
) {
  if (!idToken || typeof idToken !== 'string') {
    throw new Error('Missing Firebase ID token');
  }
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Firebase ID token');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = decodeBase64UrlJson(headerB64);
  const payload = decodeBase64UrlJson(payloadB64);

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported Firebase token algorithm or missing kid');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.sub || typeof payload.sub !== 'string') {
    throw new Error('Missing subject uid');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Firebase token expired');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('Invalid Firebase token issued-at');
  }
  if (projectId) {
    if (payload.aud !== projectId || payload.iss !== `https://securetoken.google.com/${projectId}`) {
      throw new Error('Firebase token audience/issuer mismatch');
    }
  }

  let certs = await fetchFirebaseCerts(fetchImpl, { timeoutMs, minForcedRefreshMs });
  let certPem = certs[header.kid];
  if (!certPem) {
    // A key we do not hold is a rotation far more often than it is an attack, and the cache used to
    // answer it with a refusal for the rest of its hour. Refetch once, then decide.
    certs = await fetchFirebaseCerts(fetchImpl, { timeoutMs, minForcedRefreshMs, force: true });
    certPem = certs[header.kid];
  }
  if (!certPem) {
    throw new Error('Unknown Firebase signing key ID');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();

  const signature = decodeBase64UrlBuffer(sigB64);
  if (!verifier.verify(certPem, signature)) {
    throw new Error('Invalid Firebase token signature');
  }

  const adminRole = normalizeAdminRole(payload.adminRole);

  return {
    uid: payload.sub,
    name: payload.name || payload.email || payload.sub,
    email: payload.email || null,
    isAdmin: adminRole !== ADMIN_ROLES.NONE,
    adminRole,
    claimStatus: payload.status ? String(payload.status).toUpperCase() : (payload.banned === true ? 'BANNED' : null),
    // When the user actually authenticated, not when this token was minted for them. Session
    // revocation compares it against the time a revocation was stamped.
    authenticatedAtMs: Number.isFinite(Number(payload.auth_time)) ? Number(payload.auth_time) * 1000 : null,
    claimAgeVerified: typeof payload.ageVerified === 'boolean' ? payload.ageVerified : null,
    // A contact detail is proof only where the token says so: Firebase puts phone_number on the
    // token only for a number it verified, and email_verified only after the address was confirmed.
    phoneNumber: typeof payload.phone_number === 'string' ? payload.phone_number : null,
    phoneVerified: typeof payload.phone_number === 'string' && payload.phone_number.trim() !== '',
    emailVerified: payload.email_verified === true
  };
}

/**
 * The authenticated identity, with no role attached.
 *
 * A token is proof of who is asking, never of what they may do. The ledger row is the authority and
 * the account gate reads it on every request (`server.js`, `effectiveUser`); the deployment's
 * ADMIN_ROLE_MAP/ADMIN_UIDS is only the source `/api/auth/sync` adopts a first admin from, once,
 * with an audit row. So neither the token's `adminRole` claim nor a map entry is carried on the
 * request user: a route that read `user.isAdmin` would otherwise hand admin back to whoever holds
 * the Admin SDK credential, which is the hole the gate change closed.
 */
function withoutRole(user) {
  if (!user) return null;
  return {
    ...user,
    adminRole: ADMIN_ROLES.NONE,
    isAdmin: false
  };
}

/**
 * Resolves authenticated user from Authorization Bearer header.
 * Hardened x-admin-key: disabled in production, requires timingSafeEqual + IP allowlist + individual operator attribution.
 */
let authMiddlewareAdminMapWarned = false;

export async function authenticateRequest(req, env = process.env, customVerifier = null) {
  const authHeader = req.headers['authorization'] || req.headers['Authorization'] || '';
  const match = String(authHeader).match(/^Bearer\s+(.+)$/i);
  const adminKeyHeader = String(req.headers['x-admin-key'] || '').trim();
  const configuredRoleMap = parseConfiguredAdminRoleMap(env);
  // Nothing else grants a role now - an unknown role is NONE and a bare isAdmin is not a role - so an
  // empty admin map means no account in this deployment can reach an admin route. Say it once, loudly,
  // rather than failing every admin request with a 403 that looks like a permissions bug.
  if (configuredRoleMap.size === 0 && env.NODE_ENV === 'production' && !authMiddlewareAdminMapWarned) {
    authMiddlewareAdminMapWarned = true;
    console.error(
      'admin_role_map_empty: ADMIN_UIDS and ADMIN_ROLE_MAP are both empty in production. With roles resolved fail-closed, no account holds an admin role and every admin route will refuse. Set ADMIN_ROLE_MAP to recover.'
    );
  }

  if (adminKeyHeader) {
    if (env.NODE_ENV === 'production' && env.ALLOW_ADMIN_API_KEY_IN_PROD !== 'true') {
      throw new CallEngineError(
        'ADMIN_KEY_DISABLED_IN_PRODUCTION',
        'استخدام مفتاح الإدارة السريع (x-admin-key) معطل نهائياً في بيئة الإنتاج. استخدم مصادقة Firebase RBAC.',
        403
      );
    }
    if (!env.ADMIN_API_KEY || !timingSafeCompareStrings(adminKeyHeader, env.ADMIN_API_KEY)) {
      throw new CallEngineError('INVALID_ADMIN_KEY', 'مفتاح الإدارة غير صالح', 401);
    }
    const clientIp = extractClientIp(req, env);
    if (!isIpAllowedForAdminKey(clientIp, env)) {
      throw new CallEngineError('FORBIDDEN_ADMIN_IP', 'عنوان IP غير مصرح له باستخدام مفتاح الإدارة', 403, { clientIp });
    }
    const actorUid = String(req.headers['x-admin-actor-uid'] || '').trim();
    if (!actorUid || actorUid === 'admin_console' || actorUid === 'system') {
      throw new CallEngineError(
        'MISSING_ADMIN_ACTOR_UID',
        'يلزم إرسال معرف المشرف الفردي (x-admin-actor-uid) غير المشترك للتدقيق المحاسبي والأمني',
        401
      );
    }
    const allowedActors = String(env.ADMIN_CONSOLE_ACTOR_UIDS || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (allowedActors.length > 0 && !allowedActors.includes(actorUid)) {
      throw new CallEngineError('FORBIDDEN_ADMIN_ACTOR', 'معرف المشرف غير مدرج ضمن قائمة المشغلين المصرح لهم', 403);
    }
    // H21: the actor has to be named in the configured map, or the key may not act as them at all.
    // The x-admin-actor-role header is ignored here on purpose: it used to be the fallback, and
    // because an unknown value fell through to SUPER_ADMIN, anyone holding the key could take
    // full control by naming any uid and sending nothing else. An actor the map does not name
    // is refused rather than quietly downgraded.
    //
    // The map names who the key may act as; it does not grant the role. The account gate reads the
    // actor's ledger row like it does for a token, so this identity carries no role either (H235).
    const mappedRole = configuredRoleMap.get(actorUid);
    if (!mappedRole) {
      throw new CallEngineError(
        'ADMIN_ACTOR_ROLE_UNMAPPED',
        'معرف المشرف هذا غير مدرج في خريطة أدوار الإدارة، فلا يُمنح أي صلاحية',
        403,
        { actorUid }
      );
    }
    return refuseReservedUid(withoutRole({
      uid: actorUid,
      name: `Admin Operator (${actorUid})`,
      email: null,
      authMethod: 'admin_api_key'
    }));
  }

  if (!match) {
    return null;
  }

  const token = match[1].trim();
  if (customVerifier) {
    const user = await customVerifier(token);
    return refuseReservedUid(withoutRole(user));
  }

  if (token.startsWith('dev:')) {
    // Opt-in twice over. The flag alone is not enough, because `NODE_ENV !== 'production'` is true
    // for the deploy that never set NODE_ENV at all - which is a common deploy state - and that
    // deploy used to accept `dev:<any uid>` as that user with no signature and no expiry. The
    // environment now has to be named as well, and a refused dev token is a clean 401 rather than
    // falling through to Firebase verification.
    const nodeEnv = String(env.NODE_ENV || '').trim().toLowerCase();
    if (env.ALLOW_DEV_AUTH !== 'true' || nodeEnv === '' || nodeEnv === 'production') {
      throw new CallEngineError(
        'DEV_AUTH_DISABLED',
        'المصادقة التجريبية معطلة: يلزم ALLOW_DEV_AUTH=true و NODE_ENV غير الإنتاج',
        401
      );
    }
    const uid = token.slice(4).trim();
    if (!uid) return null;
    return refuseReservedUid(withoutRole({
      uid,
      name: uid,
      email: null,
      isAdmin: false,
      adminRole: ADMIN_ROLES.NONE
    }));
  }

  if (!env.FIREBASE_PROJECT_ID) {
    throw new Error('FIREBASE_PROJECT_ID is not configured on backend');
  }

  const user = await verifyFirebaseIdToken(token, { projectId: env.FIREBASE_PROJECT_ID });
  return refuseReservedUid(withoutRole(user));
}

/**
 * The uid the ledger keeps the platform's own money in.
 *
 * Duplicated from `PLATFORM_TREASURY_UID` rather than imported: the auth path is loaded by every
 * request, and importing the ledger module into it to reach one string would make the door depend
 * on the vault. `backend/test/reservedTreasuryUidRefused.test.js` takes the value from
 * `ledgerStore.js` and asserts the refusal fires for it, so a rename fails a test here instead of
 * quietly reopening the door.
 *
 * Declared at the end of the module with the guard that reads it, so no line above moves: docs cite
 * this file up to :315 and three of them are frozen.
 */
const RESERVED_TREASURY_UID = '__platform__';

/**
 * No request may act as the treasury.
 *
 * The row is a ledger account, not a person: it is born `isAdmin: true` / `SUPER_ADMIN`
 * (ledgerStore.js:921-922), it has no sign-in, and the last-admin guard excludes it from its count
 * or the guard would be vacuous. Nothing refused the uid, so what kept it out was that no Firebase
 * account carries it - an assumption, not a property. A token for it minted with the project's
 * service-account credentials, or a `dev:` token on a deploy that opted in, would authenticate as
 * the treasury: the platform's own wallet, and the one account the admin guard cannot see. Refused
 * at every return of an authenticated identity - admin-key operator, dev token, custom verifier and
 * a verified Firebase token alike - so no route has to remember.
 */
function refuseReservedUid(user) {
  // Trimmed exactly as the ledger trims before it keys a row (`ledgerStore.js:896`,
  // `String(uid || '').trim()`): a guard that compares the raw string lets `'__platform__ '`
  // through, and the row that padded uid reaches is the treasury's. A guard and a normalizer that
  // disagree about the value are two rules, and only one of them is the one the ledger obeys.
  if (user && String(user.uid || '').trim() === RESERVED_TREASURY_UID) {
    throw new CallEngineError(
      'RESERVED_UID_REFUSED',
      'هذا المعرف محجوز لخزينة المنصة ولا يمكن تسجيل الدخول به',
      403
    );
  }
  return user;
}

/**
 * The roles firestore.rules treats as staff.
 *
 * Three of the four, and AGENCY_MANAGER is the one left out on purpose: its permissions are backend
 * routes and it has no Firestore path (firestore.rules, the note at the end of that file). Exported
 * so the one backend route that has to answer the same question the rules answer - the public
 * profile API, which must honour PRIVATE_HIDDEN the way the users get rule does - reads this list
 * instead of re-deriving it, and so a role added here is a decision made once.
 *
 * Declared at the end of the module with the treasury constant's reason: docs cite this file by
 * line, and nothing above should move for a list nothing above reads.
 */
export const PLATFORM_STAFF_ROLES = Object.freeze([
  ADMIN_ROLES.SUPER_ADMIN,
  ADMIN_ROLES.FINANCE_ADMIN,
  ADMIN_ROLES.MODERATION_ADMIN
]);

/** Whether this account holds a role the Firestore rules treat as staff. */
export function isPlatformStaff(user) {
  return PLATFORM_STAFF_ROLES.includes(resolveEffectiveAdminRole(user));
}
