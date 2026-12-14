import crypto from 'node:crypto';
import http from 'node:http';
import { analyzeLedgerForAbuse, resolveMonitorConfig, MONITORED_ENTRY_TYPES } from './paymentsMonitor.js';
import { AuthoritativeCallEngine, CallEngineError, CLIENT_END_STATUSES } from './callEngine.js';
import { LiveKitRoomClient, verifyHs256Jwt, verifyLivekitWebhook } from './livekitJwt.js';
import { PAID_VIDEO_BOUNDS_DOC_PATH, paidVideoBoundsForPublish } from './paidVideo.js';
import { deletionMoneyNotice, authDeletionNotice } from './accountDeletionCopy.js';
import { resolveCallReliabilityConfig } from './callReliability.js';
import { CallTelemetryStore } from './callTelemetry.js';
import { CallStateSweeper } from './callStateMachine.js';
import { createCallBillingScheduler } from './callBillingScheduler.js';
import { CallPrewarmCache } from './callPrewarm.js';
import { RingRetryScheduler } from './ringRetry.js';
import { ADMIN_PERMISSIONS, assertAdminPermission, authenticateRequest, hasAdminPermission, isPlatformStaff, parseConfiguredAdminRoleMap } from './authMiddleware.js'; import { handleAdminPermissionRoutes } from './routes/adminPermissions.js'; // one line: this file is cited by line number in 129 places in docs/
import { assertAccountActive, assertAdultVerified, COINS_PER_USD, DAILY_BONUS_COINS, createLedgerStore, isChildSafetyReport, MemoryLedgerStore, MODERATION_REPORTS_PER_DAY, PostgresLedgerStore, resolveAdminRoleSync, URGENT_TARGETS_PER_HOUR } from './ledgerStore.js';
import { MemoryCallStore, PostgresCallStore } from './callStore.js';
import { verifyGooglePlayProductPurchase, acknowledgeAndConsumeGooglePlayPurchase, verifyGooglePlaySubscription, acknowledgeGooglePlaySubscription } from './playBillingVerifier.js';
import { buildSubscriptionView, subscriptionsEnabled } from './subscriptions.js';
import { RealtimeBroadcastAndMatchEngine, calculateMatchCost } from './realtimeEngine.js';
import { buildPricingView } from './pricingCatalog.js';
import { reconcileLedgerFrom } from './reconcileLedger.js';
import { FirebaseAdminBridge } from './firebaseAdminBridge.js';
import { entitlementClaimsFrom } from './entitlementClaims.js';
import { ModerationService, MODERATION_STATUS, MODERATION_COVERAGE_REASON, callerSampleTypeFor } from './moderationService.js';
import { buildPostgresSsl, postgresSslWarning } from './postgresSsl.js';
import { buildPoolConfig } from './pgResilience.js';
import { nextAdminCursor, parseAdminPage } from './adminPaging.js';
import { adminLiveHostsLimit, listAdminLiveHosts } from './adminLiveHosts.js';
import { isPlainUid, countPendingOutgoing, PENDING_FRIEND_REQUEST_LIMIT } from './friendRequests.js';
import { deleteFriendsForDeletedUser } from './friendCleanup.js';
import { deleteAccountScopedDocuments } from './accountDocuments.js';
import { anonymizeProfileForDeletedUser } from './profileAnonymize.js';
import { deleteAuthUserForDeletedAccount } from './accountAuthDeletion.js';
import { applyRtdnSubscriptionStart } from './subscriptionRtdn.js';
import { reconcileVoidedPurchases, playReconciliationConfigured } from './playReconciliation.js';
import { PushService } from './pushService.js';
import {
  applyHttpTimeouts,
  applySecurityHeaders,
  compressPayload,
  createMoneyRateLimiter,
  createRateLimiter,
  RateLimiter,
  createStrictMoneyRateLimiters,
  etagMatches,
  getClientIp,
  validateProductionEnv,
  weakEtag
} from './hardening.js';
import { createAccountGate } from './accountGate.js';
import { createLogger, createMetrics, isMetricsAuthorized, routeLabel } from './observability.js';
import { createPubsubOidcVerifier, resolveRtdnAuthMode, bearerToken, RTDN_AUTH_MODES } from './pubsubOidc.js';
import { createAppCheckVerifier, isAppCheckExemptPath, resolveAppCheckMode, appCheckBootWarning, APP_CHECK_MODES } from './appCheck.js';
import { installOutboundFetchGuard } from './outboundHttp.js';
import { createAppCopyRoutes } from './routes/appCopy.js';
import { MemoryAppCopyStore, PostgresAppCopyStore } from './appCopyStore.js';
import { createWalletRoutes } from './routes/wallet.js';
import { deliverPaidMediaToChat } from './paidMediaDelivery.js';
import { takedownPaidMedia } from './paidMediaTakedown.js';
import { revokeRefundedPaidMedia, privateChatIdFor, sweepPendingPaidMediaRevocations } from './paidMediaRefundRevoke.js';
import { cleanupPaidMediaForDeletedUser } from './paidMediaRetention.js';
import { cleanupContentForDeletedUser, isPurgeQueueId } from './contentRetention.js';
import { runContentPurge, createParkedRowsMonitor } from './contentPurge.js';
import { resolveChatMediaUrl, CHAT_MEDIA_TTL_SECONDS } from './chatMediaAccess.js';
import { verifyChatMediaUpload, resolveChatMediaReview, CHAT_MEDIA_REFUSAL_MESSAGES } from './chatMediaClearance.js';
import { runRetentionPurge, resolveRetentionConfig } from './retentionPurge.js';
import { runMediaQuotaSweep } from './mediaQuota.js';

function secretsMatch(provided, expected) {
  const a = Buffer.from(String(provided || ''), 'utf8');
  const b = Buffer.from(String(expected || ''), 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

async function releaseHoldSafely(activeLedger, holdId, reason) {
  if (!holdId) return null;
  try {
    return await activeLedger.releaseHold({ holdId, reason });
  } catch (err) {
    if (err instanceof CallEngineError && (err.code === 'HOLD_ALREADY_SETTLED' || err.code === 'HOLD_NOT_FOUND')) {
      return null;
    }
    throw err;
  }
}

async function releaseExpiredQueueHolds(activeLedger, expiredEntries) {
  if (!Array.isArray(expiredEntries) || expiredEntries.length === 0) return;
  for (const entry of expiredEntries) {
    if (entry?.holdId) {
      await releaseHoldSafely(activeLedger, entry.holdId, 'MATCH_QUEUE_EXPIRED');
    }
  }
}

function readRawBody(req, maxBytes = 65_536) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new CallEngineError('PAYLOAD_TOO_LARGE', 'حجم الطلب يتجاوز الحد المسموح', 413));
        req.destroy();
        return;
      }
      raw += chunk.toString('utf8');
    });
    req.on('end', () => resolve(raw));
    req.on('error', reject);
  });
}

function readJsonBody(req, maxBytes = 65_536) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new CallEngineError('PAYLOAD_TOO_LARGE', 'حجم الطلب يتجاوز الحد المسموح', 413));
        req.destroy();
        return;
      }
      raw += chunk.toString('utf8');
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new CallEngineError('INVALID_JSON', 'صيغة JSON غير صالحة', 400));
      }
    });
    req.on('error', reject);
  });
}

// JSON responses are compressed for clients that accept gzip and answered with a
// weak ETag so an unchanged body can come back as a 304. The request is attached
// to the response by the server handler (res.request) because route tables are
// built once with this function and never see the request.
function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  const req = res.request;
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    // Route handlers may opt into a revalidating cache policy by setting the
    // header first; everything else stays uncacheable.
    'Cache-Control': res.getHeader('Cache-Control') || 'no-store'
  };
  if (req) headers.Vary = 'Accept-Encoding';
  const isRead = Boolean(req) && (req.method === 'GET' || req.method === 'HEAD');
  if (isRead && statusCode === 200 && !res.headersSent) {
    const etag = weakEtag(body);
    headers.ETag = etag;
    if (etagMatches(req.headers['if-none-match'], etag)) {
      delete headers['Content-Type'];
      res.writeHead(304, headers);
      return res.end();
    }
  }
  const { body: out, encoding } = compressPayload(body, { acceptEncoding: req?.headers['accept-encoding'] });
  if (encoding) headers['Content-Encoding'] = encoding;
  headers['Content-Length'] = out.length;
  res.writeHead(statusCode, headers);
  res.end(out);
}

function parseBoolFlag(value, defaultValue = false) {
  if (value === undefined || value === null || String(value).trim() === '') return defaultValue;
  return String(value).trim().toLowerCase() === 'true';
}

export function resolveFeatureFlags(env = process.env) {
  return {
    payoutsEnabled: parseBoolFlag(env.PAYOUTS_ENABLED, false),
    missionRewardsEnabled: parseBoolFlag(env.MISSION_REWARDS_ENABLED, false),
    paidMediaEnabled: parseBoolFlag(env.PAID_MEDIA_ENABLED, false),
    // Off until Sam turns it on: refund buyers when moderation removes a paid image.
    takedownRefundEnabled: parseBoolFlag(env.PAID_MEDIA_TAKEDOWN_REFUND_ENABLED, false),
    // Paid in-chat video. Off, and closed even when on until PAID_VIDEO_MIN_PRICE_COINS is set.
    paidVideoEnabled: parseBoolFlag(env.PAID_VIDEO_ENABLED, false),
    agenciesEnabled: parseBoolFlag(env.AGENCIES_ENABLED, false),
    // The agent program: the badge, platform rewards, an agent-only transfer and the per-agent
    // payout method. Off until Sam turns it on, and off is today's behaviour - no badge, no mint,
    // no transfer, and the routes answer 503 rather than half-working.
    agentRewardsEnabled: parseBoolFlag(env.AGENT_REWARDS_ENABLED, false),
    // The app keeps a failed write on disk and replays it later. Off by default.
    offlineWriteQueue: parseBoolFlag(env.OFFLINE_WRITE_QUEUE_ENABLED, false),
    // Chat images are scored only when this is on: every scored image is a provider call the owner
    // pays for, so the pipeline ships off until he sets a budget.
    chatMediaModerationEnabled: parseBoolFlag(env.CHAT_MEDIA_MODERATION_ENABLED, false),
    // Off until the Play Console subscription SKU exists: the app hides the card rather than
    // showing a button that fails at the Play sheet.
    subscriptionsEnabled: parseBoolFlag(env.SUBSCRIPTIONS_ENABLED, false),
    // The admin live-host picker only, not the flag beside it: it lists the hosts who are live
    // now, with their viewer counts, so an admin can choose one and open that broadcast.
    adminLiveHostPickerEnabled: parseBoolFlag(env.ADMIN_LIVE_HOST_PICKER_ENABLED, false), genderFieldEnabled: parseBoolFlag(env.GENDER_FIELD_ENABLED, false)
  };
}

function assertFeatureEnabled(enabled, featureCode, arabicLabel) {
  if (!enabled) {
    throw new CallEngineError(
      'FEATURE_DISABLED',
      `ميزة ${arabicLabel} متوقفة مؤقتاً (${featureCode}) حتى استكمال مراجعة الأمان والمالية.`,
      503,
      { feature: featureCode }
    );
  }
}

// At most three emergency stops per user per hour: a troll can no longer walk
// through the live list shutting every stream down.
const EMERGENCY_STOP_LIMIT = 3;
const EMERGENCY_STOP_WINDOW_MS = 60 * 60 * 1000;

/** Routes that move coins. Each one is also rate limited per user, not per IP. */
const MONEY_ROUTES = new Set([
  '/api/wallet/spend',
  '/api/wallet/gift',
  '/api/wallet/daily-bonus',
  '/api/wallet/mission-reward',
  '/api/billing/verify-play-purchase',
  '/api/billing/verify-play-subscription',
  '/api/payouts/request',
  '/api/payouts/cancel',
  '/api/coin-transfer',
  '/api/agent/transfer',
  '/api/agent/gift-transfer',
  '/api/paid-media/unlock',
  '/api/paid-media/refund',
  '/api/match/join'
]);

// How often the ledger's record of which account uses which device is refreshed. The row is an
// upsert keyed by the device hash, so this throttles writes, not rows.
const DEVICE_SEEN_REFRESH_MS = 60 * 60 * 1000;
const deviceSeenAt = new Map();

export function createCallServer({
  env = process.env,
  engine = null,
  // The call engine's clock. The engine reads the wall clock for the daily and monthly buckets, so a
  // caller that needs a fixed instant - a test about the UTC day boundary - has to be able to give it
  // one instead of reaching into the instance after the fact.
  nowProvider = null,
  ledger = null,
  callStore = null,
  pool = null,
  tokenVerifier = null,
  playBillingVerifier = null,
  playBillingConsumer = null,
  playBillingSubscriptionVerifier = null,
  firebaseAdminBridge = null,
  realtimeEngine: realtimeEngineOverride = null,
  moderationService = null,
  pushService = null,
  moderationProvider = null,
  ageVerificationProvider = null,
  appCopyStore = null,
  fetchImpl = globalThis.fetch,
  paidMediaDeliverer = deliverPaidMediaToChat
} = {}) {

  // Every outbound call this process makes gets a deadline, from one place. Each module defaults its
  // fetch to `globalThis.fetch` when it is called, so wrapping it here covers all 43 call sites -
  // including the ones in files this change never opens. Budgets and the retry policy live in
  // outboundHttp.js; the guard is idempotent, so a second server in the same process is a no-op.
  installOutboundFetchGuard({ env });

  // At most three emergency stops per user per hour: a troll can no longer walk
  // through the live list shutting every stream down.
  const emergencyStopHistory = new Map();
  const consumeEmergencyStopBudget = (uid) => {
    const now = Date.now();
    const recent = (emergencyStopHistory.get(uid) || []).filter((t) => now - t < EMERGENCY_STOP_WINDOW_MS);
    if (recent.length >= EMERGENCY_STOP_LIMIT) {
      emergencyStopHistory.set(uid, recent);
      return false;
    }
    recent.push(now);
    emergencyStopHistory.set(uid, recent);
    return true;
  };
  const livekitUrl = env.LIVEKIT_URL || '';
  const apiKey = env.LIVEKIT_API_KEY || '';
  const apiSecret = env.LIVEKIT_API_SECRET || '';
  // Off by default: with it on, signing out refuses every token the account already holds, which a
  // client that keeps a token in memory would notice as a 401 on the next call. Operators turn it on
  // once the app handles TOKEN_REVOKED by signing in again.
  const tokenRevocationEnabled = String(env.AUTH_REVOKE_ON_LOGOUT || '').trim().toLowerCase() === 'true';
  const dataFile = env.DATA_FILE || '';

  // fetchImpl is threaded in so a test can answer the provider without a network, and so the
  // presence probe below is exercised through the same client the room closer uses.
  const roomClient = new LiveKitRoomClient({ livekitUrl, apiKey, apiSecret, fetchImpl });
  const adminBridge = firebaseAdminBridge || new FirebaseAdminBridge({ env, fetchImpl });
  const push = pushService || new PushService({ env, bridge: adminBridge, fetchImpl });
  const modService = moderationService || new ModerationService({ env, fetchImpl, provider: moderationProvider });

  const callEngine = engine || new AuthoritativeCallEngine({
    livekitUrl,
    apiKey,
    apiSecret,
    coinsPerMinute: env.CALL_MINUTE_COINS !== undefined ? Number(env.CALL_MINUTE_COINS) : 5,
    roomCloser: (roomName) => roomClient.deleteRoom(roomName),
    // P4-1: the provider's own list of who is in the room, for the sweep that ends a call nobody is
    // on any more. It is the only presence answer that needs neither a client heartbeat (the app
    // only sends one when CALL_RELIABILITY_STATE_MACHINE is on, which ships off) nor a webhook.
    roomPresence: (roomName) => roomClient.listParticipants(roomName),
    ...(nowProvider ? { nowProvider } : {})
  });

  const realtimeEngine = realtimeEngineOverride || new RealtimeBroadcastAndMatchEngine({
    livekitUrl,
    apiKey,
    apiSecret,
    // No default: the share address belongs to whoever runs the web front end, and an invented
    // one is a dead link in someone else's chat. Unset means the app offers no share action.
    shareBaseUrl: env.PUBLIC_SHARE_BASE_URL,
    roomCloser: (roomName) => roomClient.deleteRoom(roomName),
    // An end the engine performs on its own - a LiveKit webhook, or a host's previous broadcast
    // replaced - returns nothing a route could write a trail from, so the engine says so here and
    // the row is written by the same writer every other engine end uses. The ledger's dedupe key
    // keeps one stream end to one row when a route ending races this.
    onStreamEnded: async ({ stream, path }) => {
      await auditEngineStreamEnd({
        stream,
        actorUid: stream?.endedByUid || 'system',
        endedRole: stream?.endedByRole || 'SYSTEM',
        path
      });
    },
    sessionRecorder: async (session) => {
      const store = await getLedger();
      const recorded = await store.recordBroadcastSession(session);
      // A finished session can move the badge level, and the level is a token claim.
      if (recorded && !recorded.duplicate) {
        // A finished session is a level moment: a level that came out unusable is written as 0,
        // not skipped, or a demoted host keeps the old rank on the token.
        await syncEntitlementClaims(session.hostUid, {
          badgeLevel: Number.isInteger(recorded.currentLevel) ? recorded.currentLevel : null
        });
      }
      return recorded;
    }
  });

  /**
   * Applies one claims write and says what happened to it.
   *
   * The write is skipped when the account's current claims cannot be read, and a skip used to look
   * exactly like a success: the ban was in the database, the claim never changed, and nobody was
   * told. The skip is logged and handed back so the admin response carries it.
   */
  async function applyClaimsWrite(uid, payload) {
    const result = await adminBridge
      .syncUserClaims({ uid, ...payload })
      .catch((e) => ({ ok: false, error: String(e?.message || e) }));
    // The claim alone cannot end a listener: rules are evaluated when one opens, so a banned user's
    // open chat listener keeps receiving until the client reconnects. The rules compare this field on
    // every snapshot instead, and it is written here because both status paths - the admin status
    // route and the report decision - already come through this function.
    await markAccessRevoked(uid, payload.status);
    if (!result || result.skipped || result.ok === false) {
      const reason = result?.reason || result?.error || 'unknown';
      logger.warn('claims_write_not_applied', { uid, reason });
      return { ok: false, skipped: Boolean(result?.skipped), reason };
    }
    return { ok: true };
  }

  /**
   * Records, in a document firestore.rules reads, when an account's admin role last changed.
   *
   * The claim is rewritten at the moment of the change (`applyClaimsWrite`) and the refresh tokens are
   * revoked with it, but an ID token already minted stays valid for up to an hour and keeps the role
   * it was minted with - so a demoted moderator kept every staff call site in the rules, including the
   * update on any user document, until it expired. The rules compare the token's `iat` against this
   * stamp, so a token minted before the change stops being staff at the change instead of an hour
   * later. `staff_authority` is written by the Admin SDK only; no client path reaches it, and the
   * owner of the document cannot write it.
   *
   * Best effort on purpose: a stamp that cannot be written leaves the old behaviour (a stale token is
   * staff until it expires) rather than locking a working admin out, and the failure is logged and
   * returned so the admin response carries it.
   */
  async function stampStaffRoleChange(uid, adminRole, changedAtMs = Date.now()) {
    const safeUid = String(uid || '').trim();
    if (!safeUid || !adminBridge) return { ok: false, reason: 'MIRROR_UNAVAILABLE' };
    try {
      await adminBridge.setDocument({
        path: `staff_authority/${safeUid}`,
        fields: { changedAtMs, adminRole: String(adminRole || 'NONE') },
        merge: true
      });
      return { ok: true };
    } catch (err) {
      logger.warn('staff_authority_stamp_failed', { uid: safeUid, reason: String(err?.message || err) });
      return { ok: false, reason: String(err?.message || err) };
    }
  }

  /**
   * Puts the two entitlement claims on the account's ID token, from the ledger's own truth.
   *
   * The stream-chat rule reads `vipActive` and `broadcastLevel` from the token, so they have to be
   * written where those values change and nowhere else. A failure here never fails the caller's
   * request: the badge is a display, and a missing claim degrades to no badge rather than to a
   * false one.
   */
  /**
   * The revocation mark the Firestore rules compare against a token's `auth_time`.
   *
   * Written with the Admin service account, which bypasses the rules, so it cannot be forged or
   * cleared by the account it applies to. Clearing it on ACTIVE is the same call with the fields
   * removed, so re-activation cannot leave a stale ban behind.
   */
  // How far ahead of this server's clock the revocation mark is written. See markAccessRevoked.
  const ACCESS_REVOKE_TOLERANCE_MS = 60_000;

  // Counted, not just logged: a mark that never lands is a listener that keeps receiving, and one
  // warn line in a busy log is how that goes unnoticed.
  let accessRevocationFailures = 0;
  // A retry is a Firestore write, and while the bridge is down every request would make another one.
  // The cap is per account and lives in this process: at most one attempt a minute, so an outage costs
  // one write per account per minute instead of one per request. A restart forgets the window, which
  // is the behaviour we want after a deploy: the next request tries at once.
  const accessRevokeRetryAt = new Map();
  const ACCESS_REVOKE_RETRY_MIN_MS = 60_000;

  // markAccessRevoked runs outside a request, so it cannot close over the handler's ledger binding: it
  // asks for it. A ledger that cannot be reached only means the flag is not written this time.
  const withLedger = async (fn) => {
    try {
      return await fn(await getLedger());
    } catch (err) {
      logger.warn('access_revocation_flag_unavailable', { reason: String(err?.message || err) });
      return null;
    }
  };

  async function markAccessRevoked(uid, status) {
    if (!adminBridge || !uid) return null;
    const normalized = String(status || '').trim().toUpperCase();
    // No status is not a reactivation. The age-verification review and the admin role edit both
    // write claims without one, and treating that as "clear the mark" deleted the revocation the
    // rules compare against - which is the exact case the mark exists for: a token minted before the
    // ban, whose claim still says active, reading again until it expires.
    if (normalized === '') return null;
    try {
      if (normalized === 'ACTIVE') {
        const cleared = await adminBridge.deleteDocumentFields({
          path: `users/${uid}`,
          fieldPaths: ['accessRevokedAtMs', 'accessRevokedReason']
        });
        // The status itself, in words, for the client. The mark above is what the rules compare
        // against; this is what the app reads, and until now nothing ever wrote it, so a document
        // that never mentioned a status was indistinguishable from one the server had not spoken
        // about. Re-activation says ACTIVE explicitly rather than removing the field.
        await adminBridge.setDocument({
          path: `users/${uid}`,
          fields: { status: 'ACTIVE' },
          merge: true
        });
        // Nothing is owed once the mark is gone. A re-activation whose clear failed has to leave the
        // flag behind too, or the mirror keeps a mark that nothing is owed for and no retry ever
        // clears it: the account stays out of its own private chats until some later status change.
        await withLedger((l) => l.clearAccessRevokePending?.({ uid }));
        accessRevokeRetryAt.delete(uid);
        return cleared;
      }
      // A minute ahead of this server's clock, not now. The rules compare this number with Google's
      // auth_time, and the two clocks are never the same: a mark written at Date.now() on a server
      // running behind Google leaves a token minted just before the ban readable, which fails in the
      // security direction. A future mark refuses more, which is right for a revoked account, and
      // re-activation clears the field so nobody stays locked out.
      const written = await adminBridge.setDocument({
        path: `users/${uid}`,
        fields: {
          accessRevokedAtMs: Date.now() + ACCESS_REVOKE_TOLERANCE_MS,
          accessRevokedReason: normalized,
          // The same fact in the word the client parses. ACTIVE / SUSPENDED / BANNED are the values
          // VALID_USER_STATUSES accepts and the ones the app's AccountStatus reads, so no client
          // change is needed to interpret it. DELETED also arrives here, from the account-deletion
          // path: the ledger's column is a CHECK over the three, and a deleted account keeps its old
          // status there, so DELETED exists only on the document - which is why the retry above has
          // to read the row's deletedAt rather than its status.
          status: normalized
        },
        merge: true
      });
      // The mirror is up to date again, so nothing is owed. Best effort: a failure here only means the
      // next request retries a write that already succeeded.
      await withLedger((l) => l.clearAccessRevokePending?.({ uid }));
      accessRevokeRetryAt.delete(uid);
      return written;
    } catch (err) {
      // A failed mark must never fail the moderation action itself: the token claim and the token
      // revocation above still apply, and the next status change writes the field again.
      accessRevocationFailures += 1;
      logger.warn('access_revocation_write_failed', {
        uid,
        reason: String(err?.message || err),
        failures: accessRevocationFailures
      });
      // The ledger says revoked and the mirror the rules read does not: leave a durable flag on the
      // row so the account's next authenticated request lands the mark instead of waiting for the
      // next status change, which may never come.
      await withLedger((l) => l.markAccessRevokePending?.({ uid, atMs: Date.now() }));
      return { ok: false, error: String(err?.message || err) };
    }
  }

  // The underage lock lives in the ledger; the rules read `underageLocked` off the user document and
  // fail closed, so a lock the mirror never received refuses a legitimate applicant instead of
  // letting a locked one through. One retry inline, then a durable flag on the row so the account's
  // next authenticated request lands it: a failed mirror is not a log line, it is someone who cannot
  // submit.
  const underageLockRetryAt = new Map();
  const UNDERAGE_LOCK_RETRY_MIN_MS = 60_000;
  let underageLockMirrorFailures = 0;

  async function mirrorUnderageLock(uid, locked = true) {
    const safeUid = String(uid || '').trim();
    if (!safeUid || !adminBridge) return { ok: false, error: 'MIRROR_UNAVAILABLE' };
    const isLocked = Boolean(locked);
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await adminBridge.setDocument({
          path: `users/${safeUid}`,
          fields: isLocked
            ? { underageLocked: true, underageLockedReason: 'UNDERAGE_SUBMISSION', underageLockedAtMs: Date.now() }
            : { underageLocked: false, underageLockedReason: null, underageLockedAtMs: null },
          merge: true
        });
        await withLedger((l) => l.clearUnderageLockPending?.({ uid: safeUid }));
        underageLockRetryAt.delete(safeUid);
        return { ok: true };
      } catch (err) {
        lastError = err;
      }
    }
    underageLockMirrorFailures += 1;
    metrics.inc('underage_lock_mirror_failures_total');
    logger.warn('underage_lock_write_failed', {
      uid: safeUid,
      reason: String(lastError?.message || lastError),
      failures: underageLockMirrorFailures
    });
    await withLedger((l) => l.markUnderageLockPending?.({ uid: safeUid, atMs: Date.now() }));
    return { ok: false, error: String(lastError?.message || lastError) };
  }

  async function syncEntitlementClaims(uid, { subscription, badgeLevel } = {}) {
    if (!adminBridge || !uid) return null;
    try {
      const claims = entitlementClaimsFrom({ subscription, badgeLevel });
      const result = await adminBridge.syncUserClaims({ uid, ...claims });
      if (result && result.skipped) {
        logger.warn('entitlement_claims_skipped', { uid, reason: result.reason || 'unknown' });
      }
      return result;
    } catch (e) {
      logger.warn('entitlement_claims_sync_failed', { uid, error: String(e?.message || e) });
      return null;
    }
  }

  let sharedPool = pool || null;
  let poolPromise = sharedPool ? Promise.resolve(sharedPool) : null;
  const getPool = async () => {
    if (sharedPool) return sharedPool;
    if (!env.DATABASE_URL) return null;
    if (!poolPromise) {
      poolPromise = import('pg').then(({ Pool }) => {
        sharedPool = new Pool({
          connectionString: env.DATABASE_URL,
          ssl: buildPostgresSsl(env),
          ...buildPoolConfig(env)
        });
        return sharedPool;
      });
    }
    return poolPromise;
  };

  const immediateLedger = ledger || (!env.DATABASE_URL && !pool ? new MemoryLedgerStore({ env, ageVerificationProvider }) : null);
  let resolvedLedger = immediateLedger;
  let ledgerPromise = immediateLedger ? Promise.resolve(immediateLedger) : null;
  const getLedger = async () => {
    if (resolvedLedger) return resolvedLedger;
    if (!ledgerPromise) {
      ledgerPromise = (async () => {
        const pgPool = await getPool();
        const store = pgPool
          ? new PostgresLedgerStore({ pool: pgPool, env, ageVerificationProvider })
          : await createLedgerStore(env);
        await store.init();
        resolvedLedger = store;
        return store;
      })();
    }
    return ledgerPromise;
  };

  // One cached account gate for the whole server: the profile status a request needs, without a
  // write transaction per request. GATE_CACHE_TTL_MS is how long a ban or role change can lag.
  const accountGate = createAccountGate({
    ledgerProvider: getLedger,
    ttlMs: Number(env.GATE_CACHE_TTL_MS ?? 10_000),
    maxEntries: Number(env.GATE_CACHE_MAX ?? 50_000)
  });

  const immediateCallStore = callStore || (!env.DATABASE_URL && !pool ? new MemoryCallStore({ dataFile }) : null);
  let resolvedCallStore = immediateCallStore;
  let callStoreInitPromise = null;
  const getCallStoreAndHydrate = async () => {
    if (!callStoreInitPromise) {
      callStoreInitPromise = (async () => {
        if (!resolvedCallStore) {
          const pgPool = await getPool();
          resolvedCallStore = pgPool
            ? new PostgresCallStore({ pool: pgPool, env, ...(nowProvider ? { nowProvider } : {}) })
            : new MemoryCallStore({ dataFile });
        }
        await resolvedCallStore.init();
        if (!engine) {
          const loaded = await resolvedCallStore.loadState();
          if (loaded) {
            callEngine.hydrateState(loaded);
          }
        }
        return resolvedCallStore;
      })();
    }
    return callStoreInitPromise;
  };

  // The call ids this process has written. The initiate route answers a repeat with 200, and that
  // answer says the call exists and is ringing; when the first request died before its row landed,
  // the repeat is the only chance to write it.
  const persistedCallIds = new Set();
  const pendingMatchSettlements = new Set();
  const persistCallMutation = async ({ calls = [], config = null, alerts = [] } = {}) => {
    const store = await getCallStoreAndHydrate();
    if (config) {
      await store.saveConfig(config, callEngine);
    }
    for (const c of calls) {
      if (c) {
        await store.upsertCall(c, callEngine);
        persistedCallIds.add(String(c.callId));
      }
    }
    const newLogs = callEngine.drainPendingLogs();
    for (const entry of newLogs) {
      await store.appendCallLog(entry, callEngine);
    }
    const newAlerts = [...alerts, ...callEngine.drainPendingAlerts()];
    for (const alert of newAlerts) {
      if (alert) await store.upsertAlert(alert, callEngine);
    }
  };

  const save = () => persistCallMutation({ calls: Array.from(callEngine.calls.values()), config: callEngine.getConfig() });
  const terminateAllUserRealtimeSessions = async ({ uid, activeLedger, reason = 'ACCOUNT_SUSPENDED', actorUid = null }) => {
    const rtResult = await realtimeEngine.terminateUserSessions({ uid, reason });
    // A suspension ends the account's broadcast inside the engine, which writes no row. The actor is
    // the admin whose request did the suspending when the caller has one; when nothing performed
    // this but the account's own state change (a deletion, a ban the gate enforced), the row names
    // the system. It is never the host's uid: the host did not end this room.
    const endingActor = String(actorUid || '').trim();
    for (const endedId of rtResult?.endedStreamIds || []) {
      const endedStream = realtimeEngine.streams.get(endedId);
      if (!endedStream) continue;
      await auditEngineStreamEnd({
        stream: endedStream,
        actorUid: endingActor || 'system',
        endedRole: endingActor ? 'ADMIN' : 'SYSTEM',
        path: 'TERMINATE_USER_SESSIONS'
      });
    }
    if (rtResult?.waitingHoldId) {
      await releaseHoldSafely(activeLedger, rtResult.waitingHoldId, reason).catch(() => {});
    }
    await getCallStoreAndHydrate();
    const endedCalls = [];
    for (const call of callEngine.calls.values()) {
      if ((call.callerId === uid || call.calleeId === uid) && !['ENDED', 'REJECTED', 'MISSED', 'FAILED'].includes(call.status)) {
        const ended = await callEngine.endCall({
          callId: call.callId,
          actorId: 'system',
          reason,
          systemOverride: true
        }).catch(() => null);
        if (ended?.call) endedCalls.push(ended.call);
      }
    }
    if (endedCalls.length > 0) {
      await persistCallMutation({ calls: endedCalls }).catch(() => {});
    }
    return { ...rtResult, endedCallIds: endedCalls.map((c) => c.callId) };
  };
  const featureFlags = resolveFeatureFlags(env);
  // Call-reliability thresholds and flags: one place, resolved once, served to the app.
  const callReliabilityConfig = resolveCallReliabilityConfig(env);
  // What a reconnect may be free for, and whether a client's claim is believed at all.
  callEngine.setReconnectPolicy({
    honestConnected: callReliabilityConfig.flags.honestConnected,
    rejoinWindowMs: callReliabilityConfig.stateMachine.rejoinWindowMs,
    zombieTimeoutMs: callReliabilityConfig.stateMachine.zombieTimeoutMs
  });
  // The abandoned-call thresholds. Not a flag: a call nobody is on any more is ended whatever the
  // reliability flags say, because the flags are exactly what is off when this matters.
  callEngine.setAbandonmentPolicy(callReliabilityConfig.abandonment);
  callEngine.setAdmission({
    enabled: callReliabilityConfig.flags.admissionControl,
    maxConcurrentCalls: callReliabilityConfig.admission.maxConcurrentCalls
  });
  // A plain env cap for the same thing, so an operator can set MAX_CONCURRENT_CALLS without editing
  // the call-reliability JSON. Over the cap a call is refused with a clear busy message and nothing
  // is charged (SERVER_OVERLOAD, callEngine.js:541).
  const envMaxCalls = Number(env.MAX_CONCURRENT_CALLS || 0);
  if (envMaxCalls > 0) {
    callEngine.setAdmission({ enabled: true, maxConcurrentCalls: envMaxCalls });
  }
  // Broadcasts: short queue then a clear busy answer, per Sam's decision in docs/CAPACITY_LIMITS.md.
  realtimeEngine.setStreamAdmission({
    enabled: Number(env.MAX_CONCURRENT_STREAMS || 0) > 0,
    maxConcurrentStreams: Number(env.MAX_CONCURRENT_STREAMS || 0),
    queueTimeoutMs: Number(env.STREAM_QUEUE_TIMEOUT_MS || 15_000)
  });
  // A host's leave is not proof the broadcast is over: a reconnection looks like a leave and then a
  // join. Off by default. The window is resolved in callReliability.js next to the call webhook's
  // own grace, so the two cannot drift apart.
  realtimeEngine.setStreamHostGrace({
    enabled: callReliabilityConfig.flags.streamHostGrace,
    graceMs: callReliabilityConfig.grace.streamHostGraceMs
  });
  // A fresh token for someone already in a live room, for broadcasts that outlive the one hour a
  // participant token lasts. Off by default: the route then does not exist.
  realtimeEngine.setStreamTokenRefresh({
    enabled: callReliabilityConfig.flags.streamTokenRefresh
  });
  // A host who stops publishing while the room still looks live. Off by default: nothing beats and
  // nothing is swept. The silence window is resolved in callReliability.js with bounds, so a bad
  // value cannot end a healthy broadcast a second after it starts.
  realtimeEngine.setStreamHeartbeat({
    enabled: callReliabilityConfig.flags.streamHeartbeat,
    silenceMs: callReliabilityConfig.grace.streamHostSilenceMs
  });

  // One outgoing call per account at a time, whatever the admission cap says.
  callEngine.setOutgoingLimit({
    maxOutgoingPerUser: callReliabilityConfig.admission.maxOutgoingPerUser
  });
  // Ring retries are bounded by the call-reliability config, and off unless the incoming-call
  // flag is on. A dropped push is otherwise a missed call nobody can explain.
  const ringRetry = new RingRetryScheduler({
    engine: null,
    push,
    maxAttempts: callReliabilityConfig.flags.incomingCallUi ? callReliabilityConfig.incoming.pushRetryCount : 0,
    intervalMs: callReliabilityConfig.incoming.pushRetryIntervalMs
  });
  ringRetry.engine = callEngine;
  // Every method here is a no-op while CALL_RELIABILITY_TELEMETRY is off.
  const callTelemetry = new CallTelemetryStore({ config: callReliabilityConfig });
  // Server-authoritative state: legal moves only, plus the zombie and rejoin timers. Inert
  // while CALL_RELIABILITY_STATE_MACHINE is off.
  const callStateSweeper = new CallStateSweeper({ config: callReliabilityConfig });
  // A short-lived token a client may hold before it needs one, so accepting a call can join
  // without waiting for a round trip. Off unless CALL_RELIABILITY_STARTUP_SPEED is on.
  const callPrewarm = new CallPrewarmCache({ config: callReliabilityConfig });
  // App copy overrides: Postgres when the ledger is in Postgres, memory otherwise (a
  // single instance with no database has nowhere else to keep them).
  const copyStore = appCopyStore || (env.DATABASE_URL ? new PostgresAppCopyStore({ getPool }) : new MemoryAppCopyStore());
  const appCopyRoutes = createAppCopyRoutes({
    sendJson,
    readJsonBody,
    assertAdminPermission,
    permission: ADMIN_PERMISSIONS.APP_COPY_WRITE,
    historyPermission: ADMIN_PERMISSIONS.AUDIT_LOGS_READ,
    copyStore
  });
  // Route tables are built once: each entry is "METHOD /path" -> handler.
  const walletRoutes = createWalletRoutes({
    sendJson,
    readJsonBody,
    assertFeatureEnabled,
    featureFlags,
    realtimeEngine,
    adminBridge,
    fetchImpl,
    paidMediaDeliverer,
    env
  });

  const rateLimiter = createRateLimiter(env);
  // Signed-in traffic is budgeted per user, not per IP. A carrier NAT puts thousands of real users
  // behind one address, and the 120/min per-IP budget locked them out (measured: 115 requests, then
  // 429 for the rest of the window). Anonymous traffic keeps the per-IP budget; signed-in traffic
  // keeps a much higher per-IP ceiling as a flood guard and gets its own per-user budget.
  const authedIpLimiter = new RateLimiter({ limit: Number(env.RATE_LIMIT_PER_IP_AUTH_PER_MINUTE) || 1200 });
  const userLimiter = new RateLimiter({ limit: Number(env.RATE_LIMIT_PER_USER_PER_MINUTE) || 300 });
  // Reports of any type from one account, per minute. This is flood control, not a volume cap: a
  // person filing a real report will never come near it, and it is what makes "never refuse an
  // urgent report" safe to keep.
  const reportsLimiter = new RateLimiter({ limit: Number(env.RATE_LIMIT_REPORTS_PER_MINUTE) || 10 });
  // A stream token is minted when the hour a participant token lasts is up, so a handful a minute is
  // already generous. Without its own budget a viewer could loop the route and mint an unbounded
  // number of one-hour tokens for their own identity, which the general 300/min budget does not
  // bound in any useful way. The budget is per process: RateLimiter keeps its counts in memory, so
  // on the single-container deploy it is exact, but a scaled-out backend would make it 6/min per
  // instance rather than 6/min in total.
  const streamTokenLimiter = new RateLimiter({ limit: Number(env.RATE_LIMIT_STREAM_TOKEN_PER_MINUTE) || 6 });
  // One stored message, one notification. The push service bounds how often a pair is notified, but
  // nothing tied a notification to a specific message, so the same stored message could be pushed in
  // a loop. The key is the message; the window is long because a message is never new twice.
  const chatNotifyDedupe = new RateLimiter({ limit: 1, windowMs: 12 * 60 * 60 * 1000, maxKeys: 100000 });
  const moneyLimiter = createMoneyRateLimiter(env);
  const strictMoneyLimiter = createStrictMoneyRateLimiters(env);
  const logger = createLogger({ env });
  const metrics = createMetrics();
  /**
   * Tell the person an invite is for, when they already have an account to be told on.
   *
   * Delivery is not part of the offer. The row is created first and stands whatever this returns, and
   * a failed lookup or a phone with no device token is a notification that did not go out, not a
   * refused invite. The contact is used to find the account and goes nowhere else: the payload carries
   * the inviter's name and the rate, and the phone that receives it already belongs to the person it
   * is about.
   */
  const deliverAgencyInvite = async ({ ledger, invite, inviterName = '' } = {}) => {
    if (!invite?.id) return { sent: false, reason: 'NO_INVITE' };
    let target;
    try {
      target = await ledger.findVerifiedAccountByContact({
        phone: invite.inviteePhone || '',
        email: invite.inviteeEmail || ''
      });
    } catch (err) {
      // The contact is not in this line either. The invite id is enough to find the row.
      logger.error('agency_invite_contact_lookup_failed', {
        inviteId: invite.id,
        reason: String(err?.message || err).slice(0, 200)
      });
      return { sent: false, reason: 'LOOKUP_FAILED' };
    }
    if (!target?.uid) return { sent: false, reason: 'NO_VERIFIED_ACCOUNT' };
    return push.notifyAgencyInvite({
      inviteId: invite.id,
      recipientUid: target.uid,
      inviterName,
      commissionPercent: invite.commissionPercent
    });
  };
  const countRateLimited = metrics.counter('http_rate_limited_total');
  const appCheck = createAppCheckVerifier({ env, fetchImpl });
  // Said out loud at boot, once, because "App Check is off" is invisible otherwise and the limits it
  // is supposed to back look enforced. The default is not touched here: enforcing before Play
  // Integrity is registered in Play Console refuses every money route at launch.
  const appCheckWarning = appCheckBootWarning({ mode: appCheck.mode, nodeEnv: env.NODE_ENV });
  if (appCheckWarning) console.warn(appCheckWarning);
  // The mode in the boot summary as well, so an operator reading the journal sees the state whether
  // or not the warning above was the interesting line that day.
  console.log(`[ayer-calls-backend] App Check: ${appCheck.mode}` + (
    appCheck.mode === APP_CHECK_MODES.ENFORCE
      ? ''
      : ' (advisory: set APP_CHECK_MODE=enforce once Play Integrity is registered in Play Console)'
  ));
  // The stream sampler is always on, and with no provider key every frame is "scored" by the local
  // heuristic, which inspects nothing. Said out loud at boot, once, because the alternative is a
  // dashboard where every room reads as sampled and nothing is checking it.
  const moderationProviderName = modService?.provider?.name || 'unknown';
  if (moderationProviderName === 'heuristic_local') {
    console.warn(
      '[ayer-calls-backend] Moderation provider: heuristic_local - no image provider key is configured ' +
        '(GOOGLE_VISION_API_KEY, SIGHTENGINE_API_USER+SIGHTENGINE_API_SECRET or OPENAI_API_KEY), so every ' +
        'sampled frame is recorded as unverified_key_unset and no live room counts as moderated'
    );
  }
  const pubsubOidc = createPubsubOidcVerifier({ env, fetchImpl });
  const moneyAppCheckMode = resolveAppCheckMode({ APP_CHECK_MODE: env.APP_CHECK_MONEY_MODE });
  const server = http.createServer(async (req, res) => {
    const startedAtNs = process.hrtime.bigint();
    const requestId = crypto.randomUUID();
    // sendJson needs the request for compression and conditional GET; route
    // tables receive only the response.
    res.request = req;
    res.setHeader('X-Request-Id', requestId);
    const requestPath = String(req.url || '/').split('?')[0];
    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - startedAtNs) / 1e6;
      const route = routeLabel(requestPath);
      metrics.inc('http_requests_total', { method: req.method || 'GET', route, status: String(res.statusCode) });
      metrics.observe('http_request_duration_ms', durationMs, { route });
      logger.info('http_request', {
        requestId,
        method: req.method || 'GET',
        path: requestPath,
        status: res.statusCode,
        durationMs: Math.round(durationMs * 10) / 10,
        ip: getClientIp(req, env)
      });
    });
    try {
      applySecurityHeaders(res);
      const parsedUrl = new URL(req.url || '/', 'http://localhost');
      const pathname = parsedUrl.pathname;
      const method = req.method || 'GET';

      if (method === 'GET' && pathname === '/live') {
        return sendJson(res, 200, { status: 'alive' });
      }
      if (method === 'GET' && pathname === '/metrics') {
        if (!isMetricsAuthorized(env, req.headers)) {
          return sendJson(res, 403, { error: 'FORBIDDEN', message: 'Metrics are not public' });
        }
        res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(metrics.render());
      }
      if (pathname !== '/health' && pathname !== '/ready') {
        const carriesToken = Boolean(String(req.headers['authorization'] || '').trim());
        const verdict = (carriesToken ? authedIpLimiter : rateLimiter).check(getClientIp(req, env));
        if (!verdict.allowed) {
          countRateLimited();
          res.setHeader('Retry-After', String(verdict.retryAfterSec));
          return sendJson(res, 429, { error: 'RATE_LIMITED', message: 'Too many requests' });
        }
      }

      // App Check: proves the caller is our real app on a genuine device. Shadow mode
      // only records the verdict; enforce mode rejects. Provider webhooks are exempt
      // because Google, not the app, calls them.
      if (appCheck.enabled && pathname.startsWith('/api/') && !isAppCheckExemptPath(pathname)) {
        const verdict = await appCheck.verify(req.headers['x-firebase-appcheck']);
        if (!verdict.ok) {
          if (appCheck.mode === APP_CHECK_MODES.ENFORCE) {
            return sendJson(res, 401, {
              error: 'APP_CHECK_REQUIRED',
              message: 'تعذر التحقق من التطبيق الأصلي. حدّث التطبيق من Google Play وحاول مرة أخرى.',
              reason: verdict.reason
            });
          }
          console.warn(`[ayer-calls-backend] app-check shadow rejection: ${verdict.reason}`);
        }
      }

      // Money routes can require a genuine-app proof on their own, independent of the global
      // APP_CHECK_MODE, so Sam can ramp: global shadow first, then APP_CHECK_MONEY_MODE=enforce.
      // Fail closed: when enforcing, a missing, invalid or unverifiable token is rejected.
      if (moneyAppCheckMode !== APP_CHECK_MODES.OFF && method === 'POST' && MONEY_ROUTES.has(pathname)) {
        const verdict = await appCheck.verify(req.headers['x-firebase-appcheck']);
        if (!verdict.ok) {
          metrics.inc('money_app_check_rejected_total', { route: pathname, mode: moneyAppCheckMode });
          if (moneyAppCheckMode === APP_CHECK_MODES.ENFORCE) {
            return sendJson(res, 401, {
              error: 'APP_CHECK_REQUIRED',
              message: 'تعذر التحقق من التطبيق الأصلي. حدّث التطبيق من Google Play وحاول مرة أخرى.',
              reason: verdict.reason
            });
          }
          console.warn(`[ayer-calls-backend] money-route app-check shadow rejection: ${verdict.reason}`);
        }
      }

      if (method === 'GET' && pathname === '/ready') {
        try {
          await Promise.all([getLedger(), getCallStoreAndHydrate()]);
          return sendJson(res, 200, { status: 'ready' });
        } catch {
          return sendJson(res, 503, { status: 'not_ready' });
        }
      }

      if (method === 'GET' && pathname === '/health') {
        const [activeLedger, activeCallStore] = await Promise.all([
          getLedger(),
          getCallStoreAndHydrate()
        ]);
        return sendJson(res, 200, {
          status: 'ok',
          provider: 'livekit',
          livekitConfigured: Boolean(livekitUrl && apiKey && apiSecret),
          storageMode: activeLedger.mode,
          callPersistenceMode: activeCallStore.mode,
          // Rate limits, the match queue and live call state are per process. There is
          // no Redis client in this build, so one instance is the only supported
          // topology and the health output must not imply otherwise.
          realtimeArchitecture: 'single-instance',
          multiInstanceSupported: false,
          playBillingConfigured: Boolean(env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON || env.GOOGLE_PLAY_ACCESS_TOKEN),
          pushConfigured: push.isConfigured(),
          appCheckMode: appCheck.mode,
          featureFlags, ...parkedRowsMonitor.healthFields() // present only while a purge row is parked; status stays ok
        });
      }

      if (method === 'GET' && pathname === '/api/config/flags') {
        // Public, identical for every caller and unchanged between deploys, so a
        // client may revalidate instead of re-downloading it. Must revalidate:
        // flags flip with the environment.
        res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
        return sendJson(res, 200, featureFlags);
      }

      // Public like /api/config/flags: the app needs the thresholds before it can place a
      // call, and every flag in here is OFF unless the server environment turns it on.
      if (method === 'GET' && pathname === '/api/config/call-reliability') {
        res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
        return sendJson(res, 200, callReliabilityConfig);
      }

      // Paid gift catalog and the public gift feed. Both are read-only and safe before
      // login: the app renders the catalog, and the feed is what makes gifts visible to
      // everyone rather than only to the two people involved.
      if (method === 'GET' && pathname === '/api/gifts') {
        res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
        const giftsLedger = await getLedger();
        // The caller's own price, not the list price: the app used to recompute the rank
        // discount with its own copy of the arithmetic, so it could show a number the ledger
        // would not charge. Both now come from giftPriceForUser.
        //
        // This route is served before the handler authenticates, and it stays public: a caller
        // with no valid token gets the list prices rather than a 401.
        let giftViewer = null;
        try {
          giftViewer = await authenticateRequest(req, env, tokenVerifier);
        } catch {
          giftViewer = null;
        }
        const giftDiscountPercent = giftViewer ? await giftsLedger.getGiftDiscountPercent(giftViewer.uid) : 0;
        return sendJson(res, 200, {
          gifts: await giftsLedger.getGiftCatalog({ discountPercent: giftDiscountPercent }),
          giftDiscountPercent
        });
      }

      if (method === 'GET' && pathname === '/api/gifts/feed') {
        const limit = Number(parsedUrl.searchParams.get('limit') || '20');
        // Optional room filter, and a cursor that walks back past one page. The feed stopped at 50
        // rows with no way past them, so on a busy stream it simply ended.
        const streamId = parsedUrl.searchParams.get('streamId');
        const cursor = parsedUrl.searchParams.get('cursor');
        const page = await (await getLedger()).listGiftFeedPage({ limit, streamId, before: cursor });
        return sendJson(res, 200, { gifts: page.gifts, nextCursor: page.nextCursor });
      }

      // The prices the app must show. Public, like the catalog: every number here is one the
      // server will actually charge, generated by the same functions that charge.
      if (method === 'GET' && pathname === '/api/pricing') {
        const pricingLedger = await getLedger();
        const economyConfig = await pricingLedger.getEconomyConfig();
        res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
        return sendJson(res, 200, {
          ...buildPricingView({
            callCoinsPerMinute: callEngine.coinsPerMinute,
            economyConfig,
            dailyBonusCoins: DAILY_BONUS_COINS,
            coinsPerUsd: COINS_PER_USD,
            // The published floor for the app version, from MIN_SUPPORTED_VERSION_CODE alone. It is
            // read at boot, so changing it needs a restart. The economy config does not carry this
            // number: moving it there needs a column on that table plus a field in the admin route,
            // and until both exist a config value would be a lever that does nothing.
            minSupportedVersionCode: env.MIN_SUPPORTED_VERSION_CODE
          }),
          // The app shows the subscription card from this, so the price and the allowance it
          // promises are the ones the server will grant.
          subscription: buildSubscriptionView({ enabled: subscriptionsEnabled(env) })
        });
      }

      // A public profile: display name, rank and the gifts the account has received.
      // Nothing private is in here - no email, no phone, no balance.
      // Public: the app fetches these overrides at startup and falls back to its own
      // strings, so this route has to work before authentication.
      // The copy bundle is read on every app start and changes rarely: revalidate
      // rather than re-download.
      // Only the public copy route: this block runs before authentication, and the same table also
      // holds the admin routes (the history read). Matching any GET in it would hand an admin route
      // to a caller with no user at all.
      const appCopyReadHandler = pathname === '/api/config/copy' ? appCopyRoutes[`GET ${pathname}`] : null;
      if (method === 'GET' && appCopyReadHandler) {
        res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
        return await appCopyReadHandler({ req, res, parsedUrl });
      }

      // LiveKit Server Webhook handler (no user bearer token; uses LiveKit signed Authorization JWT)
      if (method === 'POST' && pathname === '/api/webhooks/livekit') {
        const rawBody = await readRawBody(req);
        const authJwt = String(req.headers['authorization'] || '').replace(/^Bearer\s+/i, '').trim();
        if (apiSecret) {
          try {
            verifyLivekitWebhook(authJwt, apiSecret, rawBody);
          } catch {
            return sendJson(res, 401, { error: 'UNAUTHORIZED_WEBHOOK', message: 'Invalid LiveKit webhook signature' });
          }
        } else {
          // No secret means no way to tell a LiveKit event from anyone's POST, and this route ends
          // broadcasts and evicts viewers on request: it is refused in every environment, not only
          // where NODE_ENV happens to say production. A NODE_ENV string comparison is not a guard -
          // the RTDN route above was tightened for the same reason.
          return sendJson(res, 503, { error: 'WEBHOOK_NOT_CONFIGURED', message: 'LiveKit webhook secret is not configured' });
        }
        let body;
        try {
          body = rawBody ? JSON.parse(rawBody) : {};
        } catch {
          return sendJson(res, 400, { error: 'INVALID_JSON', message: 'Invalid JSON' });
        }
        const eventName = body?.event;
        const roomName = body?.room?.name;
        const participantIdentity = body?.participant?.identity || null;
        if (roomName) {
          await getCallStoreAndHydrate();
          const matchingCall = Array.from(callEngine.calls.values()).find((c) => c.roomName === roomName);
          if (matchingCall && eventName === 'room_finished') {
            const ended = await callEngine.endCall({
              callId: matchingCall.callId,
              actorId: 'livekit_webhook',
              reason: 'WEBHOOK_ROOM_FINISHED',
              systemOverride: true
            });
            await persistCallMutation({ calls: [ended.call] });
            callTelemetry.finishCall(matchingCall.callId, {
              status: ended.call?.status,
              reason: 'ROOM_DISCONNECT',
              endedAtMs: ended.call?.endedAt
            });
          } else if (matchingCall && (eventName === 'participant_joined' || eventName === 'participant_left')) {
            // The provider's own event time, not the time we processed it: this is the moment the
            // server has evidence a participant was in the room.
            const eventAtMs = Date.parse(body?.createdAt || '');
            callEngine.noteServerObservation({
              callId: matchingCall.callId,
              uid: participantIdentity,
              atMs: Number.isFinite(eventAtMs) ? eventAtMs : null,
              source: `livekit_webhook:${eventName}`
            });
          }
          if (matchingCall && eventName === 'participant_left') {
            if (callReliabilityConfig.flags.graceHangup) {
              // A full reconnection makes the client leave and come back, so a leave alone is
              // not proof the call is over. Record it; the sweeper ends it after the grace.
              const marked = callEngine.markPendingPeerLeave({ callId: matchingCall.callId });
              if (marked) await persistCallMutation({ calls: [marked] });
            } else {
              const ended = await callEngine.endCall({
                callId: matchingCall.callId,
                actorId: 'livekit_webhook',
                reason: 'WEBHOOK_PARTICIPANT_LEFT',
                systemOverride: true
              });
              await persistCallMutation({ calls: [ended.call] });
              callTelemetry.finishCall(matchingCall.callId, {
                status: ended.call?.status,
                reason: 'PEER_LEFT',
                endedAtMs: ended.call?.endedAt
              });
            }
          } else if (matchingCall && eventName === 'participant_joined' && callReliabilityConfig.flags.graceHangup) {
            const cleared = callEngine.clearPendingPeerLeave({ callId: matchingCall.callId });
            if (cleared) await persistCallMutation({ calls: [cleared] });
          }
          await realtimeEngine.handleLiveKitWebhook({ eventName, roomName, participantIdentity });
        }
        return sendJson(res, 200, { received: true });
      }

      // Google Play Real-Time Developer Notifications (RTDN) Webhook
      if (method === 'POST' && pathname === '/api/billing/webhook/play-rtdn') {
        const secret = env.PLAY_RTDN_SECRET;
        const rtdnAuthMode = resolveRtdnAuthMode(env);
        if (rtdnAuthMode === RTDN_AUTH_MODES.SECRET) {
          if (env.NODE_ENV === 'production' && !secret) {
            return sendJson(res, 503, { error: 'RTDN_NOT_CONFIGURED', message: 'رمز أمان RTDN غير مهيأ على خادم الإنتاج' });
          }
          // No secret configured: accepting an unsigned RTDN is now an explicit choice. The old
          // gate was `NODE_ENV !== 'production'`, which is a string comparison, not a guard, on a
          // route that voids purchases and creates debt. Default off, so a deployment that forgot
          // the secret refuses the notification instead of acting on it.
          if (!secret) {
            if (!parseBoolFlag(env.ALLOW_UNAUTHENTICATED_RTDN, false)) {
              return sendJson(res, 503, { error: 'RTDN_NOT_CONFIGURED', message: 'رمز أمان RTDN غير مهيأ على الخادم' });
            }
          } else if (!secretsMatch(req.headers['x-rtdn-secret'], secret)) {
            // Header only: a secret in the query string lands in proxy logs, browser history and
            // referrers, so the query fallback is gone.
            return sendJson(res, 401, { error: 'UNAUTHORIZED_RTDN', message: 'رمز أمان RTDN غير صالح' });
          }
        } else {
          // Pub/Sub push cannot send x-rtdn-secret; it sends a Google-signed OIDC token instead.
          const oidc = await pubsubOidc.verify(bearerToken(req.headers.authorization));
          const secretOk = rtdnAuthMode === RTDN_AUTH_MODES.EITHER && Boolean(secret) && secretsMatch(req.headers['x-rtdn-secret'], secret);
          if (!oidc.ok && !secretOk) {
            return sendJson(res, 401, { error: 'UNAUTHORIZED_RTDN', message: 'RTDN authentication failed' });
          }
        }
        const body = await readJsonBody(req);
        let rtdnData = body;
        if (body?.message?.data) {
          try {
            const raw = Buffer.from(body.message.data, 'base64').toString('utf8');
            rtdnData = JSON.parse(raw);
          } catch {
            // keep as-is
          }
        }
        const activeLedger = await getLedger();
        let targetPurchaseToken = null;
        let voidReason = null;

        if (rtdnData.voidedPurchaseNotification?.purchaseToken) {
          targetPurchaseToken = rtdnData.voidedPurchaseNotification.purchaseToken;
          voidReason = `RTDN_VOIDED_REFUND_TYPE_${rtdnData.voidedPurchaseNotification.refundType || 1}`;
        } else if (rtdnData.oneTimeProductNotification) {
          const { notificationType, purchaseToken } = rtdnData.oneTimeProductNotification;
          // notificationType: 2 = ONE_TIME_PRODUCT_CANCELED, 12 = ONE_TIME_PRODUCT_REVOKED
          if ((notificationType === 2 || notificationType === 12) && purchaseToken) {
            targetPurchaseToken = purchaseToken;
            voidReason = notificationType === 2 ? 'RTDN_ONE_TIME_PRODUCT_CANCELED' : 'RTDN_ONE_TIME_PRODUCT_REVOKED';
          }
        }

        // Subscriptions: revoked (12) is a refund and takes the period's coins back; expired (13),
        // on hold (5) and paused (10) end access without taking coins (they were used in good
        // faith while the subscription was paid). Cancelled (3) keeps access until expiry.
        const subNote = rtdnData.subscriptionNotification;
        if (subNote?.purchaseToken) {
          const t = Number(subNote.notificationType);
          const ends = { 12: ['RTDN_SUBSCRIPTION_REVOKED', true], 13: ['RTDN_SUBSCRIPTION_EXPIRED', false], 5: ['RTDN_SUBSCRIPTION_ON_HOLD', false], 10: ['RTDN_SUBSCRIPTION_PAUSED', false] };
          if (ends[t]) {
            try {
              const out = await activeLedger.voidSubscription({ purchaseToken: subNote.purchaseToken, reason: ends[t][0], clawback: ends[t][1] });
              if (out?.uid) await syncEntitlementClaims(out.uid, { subscription: out.subscription });
              return sendJson(res, 200, { ok: true, subscriptionVoided: out });
            } catch (err) {
              if (err?.code === 'SUBSCRIPTION_NOT_FOUND') return sendJson(res, 200, { ok: true, ignored: true, reason: 'SUBSCRIPTION_NOT_GRANTED' });
              throw err;
            }
          }
          // A purchase that Play says is paid for, and every renewal after it, arrive here and
          // not from the app: a renewal happens while the app is closed, and a purchase can
          // outlive the app being killed at the payment sheet. Both grant the period through the
          // same idempotent call the app path uses, then acknowledge it to Google.
          const starts = { 4: 'RTDN_SUBSCRIPTION_PURCHASED', 2: 'RTDN_SUBSCRIPTION_RENEWED' };
          if (starts[t]) {
            const started = await applyRtdnSubscriptionStart({
              activeLedger,
              env,
              fetchImpl,
              packageName: env.ANDROID_PACKAGE_NAME || 'com.aistudio.ayer.live',
              purchaseToken: subNote.purchaseToken,
              subscriptionId: subNote.subscriptionId || null,
              syncClaims: syncEntitlementClaims,
              verify: (args) => verifyGooglePlaySubscription({ ...args, customVerifier: playBillingSubscriptionVerifier })
            });
            return sendJson(res, 200, { ok: true, ...started });
          }
          return sendJson(res, 200, { ok: true, received: true });
        }

        if (targetPurchaseToken) {
          try {
            const clawback = await activeLedger.processVoidedPurchase({
              purchaseToken: targetPurchaseToken,
              reason: voidReason
            });
            return sendJson(res, 200, { ok: true, clawback });
          } catch (err) {
            if (err?.code === 'IAP_NOT_FOUND') {
              // A voided purchase may be a subscription order rather than a coin pack.
              try {
                const out = await activeLedger.voidSubscription({ purchaseToken: targetPurchaseToken, reason: voidReason, clawback: true });
              if (out?.uid) await syncEntitlementClaims(out.uid, { subscription: out.subscription });
                return sendJson(res, 200, { ok: true, subscriptionVoided: out });
              } catch (subErr) {
                if (subErr?.code !== 'SUBSCRIPTION_NOT_FOUND') throw subErr;
              }
              return sendJson(res, 200, { ok: true, ignored: true, reason: 'PURCHASE_NOT_CREDITED' });
            }
            throw err;
          }
        }
        return sendJson(res, 200, { ok: true, received: true });
      }

      // Authenticate caller/admin
      // A key caller that names an operator the role map does not know is refused here and the
      // refusal is written to the audit log first, so the 403 is not the only trace of it.
      let user;
      try {
        user = await authenticateRequest(req, env, tokenVerifier);
      } catch (authErr) {
        if (authErr?.code === 'ADMIN_ACTOR_ROLE_UNMAPPED') {
          // The ledger is fetched here rather than from the binding further down the handler,
          // which is not initialised yet at this point. A failure to write the audit row is
          // logged and never turned into a different answer: the refusal is still a 403.
          try {
            const ledgerForAudit = await getLedger();
            await ledgerForAudit.recordAuthAudit({
              actorUid: String(req.headers['x-admin-actor-uid'] || '').trim(),
              action: 'ADMIN_ACTOR_ROLE_UNMAPPED',
              details: { path: pathname, method, clientIp: req.socket?.remoteAddress || null }
            });
          } catch (auditErr) {
            logger.error('admin_auth_refusal_audit_failed', { error: auditErr?.message });
          }
        }
        throw authErr;
      }
      if (!user) {
        return sendJson(res, 401, { error: 'UNAUTHORIZED', message: 'مطلوب تسجيل دخول صالح' });
      }
      if (user.claimStatus === 'BANNED' || user.claimStatus === 'SUSPENDED') {
        throw new CallEngineError(
          user.claimStatus === 'BANNED' ? 'ACCOUNT_BANNED' : 'ACCOUNT_SUSPENDED',
          user.claimStatus === 'BANNED'
            ? 'تم حظر هذا الحساب نهائياً لمخالفة سياسات المنصة.'
            : 'تم إيقاف هذا الحساب مؤقتاً من قِبل الإدارة.',
          403,
          { status: user.claimStatus }
        );
      }

      // Per-user budget for every authenticated request. This is the budget that protects the
      // backend now that the per-IP one is only a flood guard for signed-in traffic.
      const userVerdict = userLimiter.check(user.uid);
      if (!userVerdict.allowed) {
        metrics.inc('user_rate_limited_total');
        res.setHeader('Retry-After', String(userVerdict.retryAfterSec));
        return sendJson(res, 429, {
          error: 'RATE_LIMITED',
          message: 'طلبات كثيرة على حسابك. استنى دقيقة وحاول تاني.',
          retryAfterSec: userVerdict.retryAfterSec
        });
      }

      // Per-user budget on the endpoints that move coins, on top of the per-IP limiter.
      if (method === 'POST' && MONEY_ROUTES.has(pathname)) {
        const generalVerdict = moneyLimiter.check(`${user.uid}:${pathname}`);
        const strictVerdict = strictMoneyLimiter.check(user.uid, pathname);
        const moneyVerdict = !generalVerdict.allowed ? generalVerdict : strictVerdict;
        if (!moneyVerdict.allowed) {
          metrics.inc('money_rate_limited_total', { route: pathname });
          res.setHeader('Retry-After', String(moneyVerdict.retryAfterSec));
          return sendJson(res, 429, {
            error: 'TOO_MANY_REQUESTS',
            message: 'محاولات كثيرة على عمليات الرصيد. استنى دقيقة وحاول تاني.',
            retryAfterSec: moneyVerdict.retryAfterSec
          });
        }
      }

      const activeLedger = await getLedger();
      // Money routes read the ledger directly. Everything else goes through the cached gate, which
      // reads the profile without writing it (see accountGate.js).
      // Money routes read the ledger directly, and admin routes always read fresh so an operator
      // never acts on a cached view of the account they are changing.
      const isAdminRequest = pathname.startsWith('/api/admin/');
      if (isAdminRequest && method !== 'GET') {
        // An admin write can ban, suspend, re-role or verify anyone, and several of those paths go
        // through moderation rather than the status route. Clearing the gate here means no target
        // keeps acting on a cached state, whatever route the operator used.
        accountGate.clear();
      }
      // With revocation on, the mark has to be read fresh: a cached gate would keep serving the
      // state from before the sign-out until it expired, which is the replay this refuses.
      const freshGate = (method === 'POST' && MONEY_ROUTES.has(pathname)) || isAdminRequest;
      // With revocation on the check reads the row it needs instead of the write path:
      // getUserGateState upserts and locks the user row on every call in Postgres, which is too much to
      // pay on every authenticated request. A missing row falls back to the gate, which creates it.
      const revocationGate = tokenRevocationEnabled ? await activeLedger.getUserGateStateReadOnly(user.uid) : null;
      const gateState = revocationGate
        || (freshGate ? await activeLedger.getUserGateState(user.uid) : await accountGate.get(user.uid));
      // Two flags are retried here, both on the account's own next authenticated request, so the
      // Firestore mirror converges without a sweep and without waiting for a status change. Each
      // retry only ever runs when the ledger row says something is owed.
      // accessRevokePendingMs is set by a mark that failed to land and by a clear that failed to
      // land, so its retry runs for whatever the row says now: a re-activation owes a clear, a ban
      // owes a write. underageLockPendingMs is set only by a mirror write that failed, in either
      // direction, so its retry covers exactly those accounts and no others: a document that
      // predates the field was never marked pending and is repaired by the submit route instead,
      // which mirrors the ledger's answer before it responds.
      if (gateState.user.underageLockPendingMs) {
        const lastLockTry = underageLockRetryAt.get(gateState.user.uid) || 0;
        if (Date.now() - lastLockTry >= UNDERAGE_LOCK_RETRY_MIN_MS) {
          underageLockRetryAt.set(gateState.user.uid, Date.now());
          metrics.inc('underage_lock_mirror_retries_total');
          await mirrorUnderageLock(gateState.user.uid, gateState.user.underageLocked).catch(() => null);
        }
      }
      if (gateState.user.accessRevokePendingMs) {
        const lastTry = accessRevokeRetryAt.get(gateState.user.uid) || 0;
        if (Date.now() - lastTry >= ACCESS_REVOKE_RETRY_MIN_MS) {
          accessRevokeRetryAt.set(gateState.user.uid, Date.now());
          metrics.inc('access_revocation_retries_total');
          // The ledger's status column cannot hold DELETED, so a deleted account's row still says
          // ACTIVE. The retry has to carry the deletion's own word, or it repairs the document to
          // ACTIVE and a device whose login survived the deletion shows the shell as active again.
          const retryStatus = gateState.user.deletedAt ? 'DELETED' : gateState.user.status;
          await markAccessRevoked(gateState.user.uid, retryStatus).catch(() => null);
        }
      }

      // A ban is a mark on the account and on the devices it has been seen on. The appeal route is
      // the one door that stays open for a banned account: an appeal a banned person cannot reach is
      // not an appeal. Nothing else is exempt, and the exemption applies only while the account is
      // actually BANNED, so a deleted or suspended account gets no new lane out of it.
      // Exact method and path, nothing wider: no prefix, no "anything under /api/moderation".
      const appealPath = method === 'POST' && pathname === '/api/moderation/appeal';
      const bannedAccount = String(gateState.user?.status || '').toUpperCase() === 'BANNED';
      const appealExempt = appealPath && bannedAccount;
      const requestDeviceId = req.headers['x-device-id'] || null;
      if (requestDeviceId) {
        // One row per device, refreshed at most hourly per process: this records which account last
        // used a device, it is not an event log, and a write per request would be a write per request.
        const seenKey = `${gateState.user.uid}:${requestDeviceId}`;
        if (Date.now() - (deviceSeenAt.get(seenKey) || 0) >= DEVICE_SEEN_REFRESH_MS) {
          deviceSeenAt.set(seenKey, Date.now());
          await activeLedger.recordDeviceForUser({ uid: gateState.user.uid, deviceId: requestDeviceId }).catch(() => null);
        }
        if (!appealExempt && (await activeLedger.isDeviceBanned({ uid: gateState.user.uid, deviceId: requestDeviceId }).catch(() => false))) {
          return sendJson(res, 403, {
            error: 'DEVICE_BANNED',
            message: 'هذا الحساب محظور على هذا الجهاز. يمكنك تقديم طلب مراجعة من صفحة الاستئناف.'
          });
        }
      }
      if (!appealExempt) assertAccountActive(gateState.user);

      // A token minted before the account signed out is refused once revocation is on. auth_time is
      // when the person actually authenticated, so a token captured before the sign-out carries an
      // older one and a fresh sign-in carries a newer one. A token with no auth_time is refused too:
      // fail closed, because the whole point is a token whose age cannot be trusted.
      if (tokenRevocationEnabled) {
        const revokedAfterMs = Number(gateState.user?.sessionsValidAfterMs || 0);
        const authenticatedAtMs = Number(user?.authenticatedAtMs || 0);
        if (revokedAfterMs > 0 && authenticatedAtMs < revokedAfterMs) {
          return sendJson(res, 401, {
            error: 'TOKEN_REVOKED',
            message: 'انتهت صلاحية الجلسة بعد تسجيل الخروج. سجّل الدخول من جديد.'
          });
        }
      }

      // The ledger is the authority on what an account may do, and the token's claim is a mirror of
      // it for the client's benefit. Reading the claim first let a claim outlive a revoked role, and
      // let a token minted before a demotion keep acting as an admin until it expired.
      //
      // The console key has no token to mirror, so its actor reads the same row: the configured map
      // says which uid the key may name, and the ledger says what that uid is today. Taking the
      // mapped role here instead let an operator demoted to NONE keep admin through the key for as
      // long as their uid stayed in ADMIN_ROLE_MAP.
      const resolvedAdminRole = gateState.user.adminRole;
      const effectiveUser = {
        ...user,
        adminRole: resolvedAdminRole,
        isAdmin: resolvedAdminRole !== 'NONE'
      };

      // Signed-in only: a public profile is not an open directory of names by uid.
      if (method === 'GET' && pathname.startsWith('/api/users/') && pathname.endsWith('/public')) {
        const targetUid = decodeURIComponent(pathname.slice('/api/users/'.length, -'/public'.length));
        if (!targetUid) {
          throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
        }
        // The rules refuse a PRIVATE_HIDDEN profile to everyone but its owner and staff, and this API
        // answered it to any signed-in account: the display name and the gift history of an account
        // that had asked to be hidden. Same question, same answer - the caller's identity and the
        // staff role go down to the store, which owns the profile row.
        return sendJson(res, 200, await activeLedger.getPublicProfile(targetUid, {
          viewerUid: user.uid,
          viewerIsStaff: isPlatformStaff(effectiveUser)
        }));
      }

      // Admin copy overrides (write and delete); the read route is public and handled
      // before authentication.
      const appCopyAdminHandler = appCopyRoutes[`${method} ${pathname}`];
      if (appCopyAdminHandler) {
        return await appCopyAdminHandler({ req, res, parsedUrl, user: effectiveUser });
      }

      // ==========================================================
      // Auth Sync, Authoritative Wallet & Google Play Billing
      // ==========================================================
      // Signing out ends the session on the server, not only in the client's memory. Without this a
      // token captured before sign-out kept working until it expired, because nothing bound a token
      // to a device and nothing was revoked on logout.
      if (method === 'POST' && pathname === '/api/auth/logout') {
        // A minute back, because the comparison is against the token's auth_time and two clocks are
        // never the same: a server running ahead of the signer would otherwise refuse a sign-in that
        // happened after the mark. The cost is that a token minted in the minute before a sign-out is
        // refused too, which is the safe direction for a revocation.
        const revokedAfterMs = Date.now() - 60_000;
        if (!tokenRevocationEnabled) {
          return sendJson(res, 200, { ok: true, revocationEnabled: false, revokedAfterMs: null });
        }
        const marked = await activeLedger.markSessionsValidAfter({ uid: user.uid, atMs: revokedAfterMs });
        accountGate.clear();
        if (marked.matched === false) {
          // The UPDATE matched no row, so nothing was revoked. Answering with a mark that was never
          // written would report a revocation that did not happen.
          logger.error('signout_revocation_no_row', { uid: user.uid });
          return sendJson(res, 200, { ok: true, revocationEnabled: true, revoked: false, revokedAfterMs: null });
        }
        try {
          await activeLedger.recordAuthAudit({
            actorUid: user.uid,
            action: 'SESSION_REVOKED_ON_SIGNOUT',
            details: { revokedAfterMs: marked.sessionsValidAfterMs, clientIp: req.socket?.remoteAddress || null }
          });
        } catch (auditErr) {
          logger.error('signout_revocation_audit_failed', { error: auditErr?.message });
        }
        return sendJson(res, 200, { ok: true, revocationEnabled: true, revoked: true, revokedAfterMs: marked.sessionsValidAfterMs });
      }

      if (method === 'POST' && pathname === '/api/auth/sync') {
        const body = await readJsonBody(req);
        // The token's verified claims win over anything the body posted, and a body value is stored
        // with its flag false: the phone and the email used to be whatever the client said, and a
        // super admin's badge list showed a typed number as if it were proved.
        const verifiedPhone = user.phoneVerified === true && user.phoneNumber ? user.phoneNumber : '';
        const verifiedEmail = user.emailVerified === true && user.email ? user.email : '';
        await activeLedger.ensureUser({
          uid: user.uid,
          displayName: body.displayName || user.name || '',
          email: verifiedEmail || body.email || user.email || '',
          emailVerified: Boolean(verifiedEmail),
          phoneNumber: verifiedPhone || body.phoneNumber || '',
          phoneVerified: Boolean(verifiedPhone)
        });
        const summary = await activeLedger.getWalletSummary(user.uid, 50);
        // Only the configured role can be adopted, once, for an account with no ledger role.
        // Decision (assistant, 13 December 2026, under Sam's product delegation; reversible by Sam):
        // adoption is a setup convenience, not a deliberate grant of Firestore staff access. Leave
        // both the Firebase claim and staff_authority stamp untouched. A stamp alone makes existing
        // staff claims stale. Reversing this requires an explicit grant decision and writing the
        // role claim and stamp with the same change time, as the deliberate admin role edit does.
        const configuredRole = parseConfiguredAdminRoleMap(env).get(user.uid);
        if (configuredRole && (!summary.user.isAdmin || String(summary.user.adminRole || 'NONE') === 'NONE')) {
          const adopted = await activeLedger.adoptConfiguredAdminRole({ uid: user.uid, adminRole: configuredRole });
          if (adopted?.user) summary.user = adopted.user;
        }
        // The app's own public profile link, built here from the configured origin. The client used
        // to assemble https://ayer.app/u/<id> itself, a domain this product does not run (H57).
        //
        // An invitee learns they were invited here, on the call every account makes when it signs in,
        // rather than by opening a screen they have no reason to know about yet. This is the same read
        // /api/agency/invites/mine answers; failing to make it is not a failed sign-in, because the
        // account has signed in either way and the screen that lists invites asks for itself.
        let pendingAgencyInvites = [];
        if (featureFlags.agenciesEnabled) {
          try {
            const mine = await activeLedger.listMySubAgentInvites({ uid: user.uid });
            pendingAgencyInvites = Array.isArray(mine?.invites) ? mine.invites : [];
          } catch (err) {
            logger.error('sync_pending_invites_failed', {
              uid: user.uid,
              reason: String(err?.message || err).slice(0, 200)
            });
          }
        }
        return sendJson(res, 200, {
          ...summary,
          featureFlags,
          profileShareUrl: realtimeEngine.profileShareUrl(user.uid),
          pendingAgencyInvites
        });
      }

      // Broadcast badges: public level config + own progress
      if (method === 'GET' && pathname === '/api/badges/config') {
        return sendJson(res, 200, { levels: await activeLedger.getBadgeLevels() });
      }

      if (method === 'GET' && pathname === '/api/badges/me') {
        return sendJson(res, 200, await activeLedger.getMyBadgeStatus(user.uid));
      }

      // The account's own rank, with the tier table so the app can show progress.
      if (method === 'GET' && pathname === '/api/ranks/me') {
        const rank = await activeLedger.getUserRank(user.uid);
        return sendJson(res, 200, { rank, tiers: await activeLedger.getRankTiers() });
      }

      // The creator leaderboard: real positions over the same rank score /api/ranks/me reports,
      // plus the caller's own position when it falls outside the page. The page size is clamped
      // by the ledger, so a caller cannot ask for the whole table.
      if (method === 'GET' && pathname === '/api/ranks/leaderboard') {
        const limit = Number(parsedUrl.searchParams.get('limit') || '20');
        return sendJson(res, 200, await activeLedger.getCreatorLeaderboard({ limit, viewerUid: user.uid }));
      }

      // Wallet, gift and paid-media routes live in src/routes/wallet.js. The pipeline
      // above (auth, App Check, rate limit, gate state) is shared with every route, so
      // only the handler bodies moved.
      const walletHandler = walletRoutes[`${method} ${pathname}`];
      if (walletHandler) {
        // Awaited on purpose: a plain `return` would hand the rejection to the caller
        // and skip the error handler below, so a refused feature would crash the
        // request instead of answering 4xx.
        return await walletHandler({ req, res, parsedUrl, user, activeLedger, featureFlags });
      }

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

      // ==========================================================
      // +18 Age Verification Submission
      // ==========================================================
      if (method === 'POST' && pathname === '/api/age-verification/submit') {
        const body = await readJsonBody(req);
        const deviceId = req.headers['x-device-id'] || body.deviceId || null;
        let sub;
        try {
          sub = await activeLedger.submitAgeVerification({
            uid: user.uid,
            displayName: body.displayName || user.name || '',
            email: body.email || user.email || '',
            dob: body.dob,
            acceptedTermsAt: body.acceptedTermsAt,
            acceptedPrivacyAt: body.acceptedPrivacyAt,
            deviceId
          });
        } catch (err) {
          // The submission under 18 is what sets the lock, and the lock has to reach the document the
          // rules read before the answer goes back: the next thing this account does is try again,
          // and a rule that has not heard about the lock would let it through. A provider that throws
          // is the other way this path changes the lock: the clear in phase 1 has already landed, so
          // the ledger says unlocked while the document still says locked, and nothing else would ever
          // reconcile the two. So mirror the ledger's own answer, not a guess about the error code.
          // The mirror cannot change the answer: it is best-effort, and the rethrow is last.
          const gateAfterFailure = await activeLedger.getUserGateState(user.uid).catch(() => null);
          await mirrorUnderageLock(
            user.uid,
            gateAfterFailure?.user ? gateAfterFailure.user.underageLocked : err?.code === 'UNDERAGE_FORBIDDEN'
          ).catch(() => null);
          throw err;
        }
        // A document that predates the field is refused by the age rule, and nothing else would ever
        // give it one: the pending flag is only set by a failed mirror write, so the gate retry never
        // runs for an account that was never locked. This route has just read the ledger's answer, so
        // it writes that answer onto the document here, before the response. The app calls this route
        // first and Firestore second, so the mirror lands before the client's own write, and an
        // existing account is repaired by its first submission with no backfill.
        const gate = await activeLedger.getUserGateState(user.uid);
        await mirrorUnderageLock(user.uid, gate.user.underageLocked);
        if (sub.status === 'APPROVED') {
          await applyClaimsWrite(user.uid, { ageVerified: true });
        }
        return sendJson(res, 201, { submission: sub });
      }

      // ==========================================================
      // Agency Dashboard & Bank Payout Requests
      // ==========================================================
      if (method === 'GET' && pathname === '/api/agency/dashboard') {
        assertFeatureEnabled(featureFlags.agenciesEnabled, 'AGENCIES_ENABLED', 'لوحة الوكالات');
        return sendJson(res, 200, await activeLedger.getAgencyDashboard(user.uid));
      }

      if (method === 'POST' && pathname === '/api/host/apply') {
        assertFeatureEnabled(featureFlags.agenciesEnabled, 'AGENCIES_ENABLED', 'التقديم كمضيف');
        const body = await readJsonBody(req);
        return sendJson(res, 200, await activeLedger.applyForHost({
          uid: user.uid,
          agencyName: body.agencyName || '',
          // The recruiting sub-agent's code, when the host has one. It decides who earns on this
          // host from now on, so an unknown code attributes nobody rather than guessing.
          agentCode: body.agentCode || body.referralCode || ''
        }));
      }

      const hostAttributionMatch = pathname.match(/^\/api\/agency\/hosts\/([^/]+)\/attribution$/);
      if (method === 'POST' && hostAttributionMatch) {
        assertFeatureEnabled(featureFlags.agenciesEnabled, 'AGENCIES_ENABLED', 'إدارة الوكالات');
        const body = await readJsonBody(req);
        const result = await activeLedger.assignHostToSubAgent({
          actorUid: user.uid,
          hostUid: decodeURIComponent(hostAttributionMatch[1]),
          subAgentUid: body.subAgentUid || null,
          // SUPER_ADMIN or the agency owner. A platform role that manages host applications is not
          // thereby entitled to move commission between two agents, which is what reassignment does.
          isAdmin: effectiveUser.adminRole === 'SUPER_ADMIN'
        });
        return sendJson(res, 200, result);
      }

      const subAgentRateMatch = pathname.match(/^\/api\/agency\/sub-agents\/([^/]+)\/rate$/);
      if (method === 'POST' && subAgentRateMatch) {
        assertFeatureEnabled(featureFlags.agenciesEnabled, 'AGENCIES_ENABLED', 'إدارة الوكلاء');
        const body = await readJsonBody(req);
        const result = await activeLedger.setSubAgentCommission({
          actorUid: user.uid,
          subAgentUid: decodeURIComponent(subAgentRateMatch[1]),
          commissionPercent: body.commissionPercent,
          // A commission rate is a money term of another agency's contract, and the role matrix gives
          // AGENCY_MANAGER no money capability. Only the platform admin passes the owner check.
          isAdmin: effectiveUser.adminRole === 'SUPER_ADMIN'
        });
        return sendJson(res, 200, result);
      }

      if (method === 'POST' && pathname === '/api/agency/sub-agents') {
        assertFeatureEnabled(featureFlags.agenciesEnabled, 'AGENCIES_ENABLED', 'إدارة الوكلاء');
        const body = await readJsonBody(req);
        // This route used to mint a uid nobody could sign in as. It now creates an invite, which the
        // invitee accepts from their own account. The URL is kept as an alias so an app build that
        // still calls it cannot go back to minting; the canonical route is POST /api/agency/invites.
        const created = await activeLedger.createSubAgentInvite({
          agentUid: user.uid,
          inviteePhone: body.inviteePhone || '',
          inviteeEmail: body.inviteeEmail || '',
          commissionPercent: body.commissionPercent ?? null
        });
        // The offer stands whether or not this reaches anyone: delivery never decides that.
        await deliverAgencyInvite({ ledger: activeLedger, invite: created?.invite, inviterName: user.name || '' })
          .catch(() => {});
        return sendJson(res, 201, created);
      }

      // ----------------------------------------------------------------------------------------
      // Sub-agent invites (migration 051). An invite is an offer to a real account; the membership
      // is written when that account accepts, and nothing here mints a uid.
      // ----------------------------------------------------------------------------------------
      if (method === 'GET' && pathname === '/api/agency/invites') {
        assertFeatureEnabled(featureFlags.agenciesEnabled, 'AGENCIES_ENABLED', 'إدارة الوكلاء');
        return sendJson(res, 200, await activeLedger.listSubAgentInvites({ agentUid: user.uid }));
      }

      if (method === 'GET' && pathname === '/api/agency/invites/mine') {
        assertFeatureEnabled(featureFlags.agenciesEnabled, 'AGENCIES_ENABLED', 'إدارة الوكلاء');
        return sendJson(res, 200, await activeLedger.listMySubAgentInvites({ uid: user.uid }));
      }

      if (method === 'POST' && pathname === '/api/agency/invites') {
        assertFeatureEnabled(featureFlags.agenciesEnabled, 'AGENCIES_ENABLED', 'إدارة الوكلاء');
        const body = await readJsonBody(req);
        const created = await activeLedger.createSubAgentInvite({
          agentUid: user.uid,
          inviteePhone: body.inviteePhone || '',
          inviteeEmail: body.inviteeEmail || '',
          commissionPercent: body.commissionPercent ?? null
        });
        await deliverAgencyInvite({ ledger: activeLedger, invite: created?.invite, inviterName: user.name || '' })
          .catch(() => {});
        return sendJson(res, 201, created);
      }

      const inviteAcceptMatch = pathname.match(/^\/api\/agency\/invites\/([^/]+)\/accept$/);
      if (method === 'POST' && inviteAcceptMatch) {
        assertFeatureEnabled(featureFlags.agenciesEnabled, 'AGENCIES_ENABLED', 'إدارة الوكلاء');
        return sendJson(res, 200, await activeLedger.acceptSubAgentInvite({
          inviteId: decodeURIComponent(inviteAcceptMatch[1]),
          uid: user.uid
        }));
      }

      const inviteDeclineMatch = pathname.match(/^\/api\/agency\/invites\/([^/]+)\/decline$/);
      if (method === 'POST' && inviteDeclineMatch) {
        assertFeatureEnabled(featureFlags.agenciesEnabled, 'AGENCIES_ENABLED', 'إدارة الوكلاء');
        return sendJson(res, 200, await activeLedger.declineSubAgentInvite({
          inviteId: decodeURIComponent(inviteDeclineMatch[1]),
          uid: user.uid
        }));
      }

      const inviteCancelMatch = pathname.match(/^\/api\/agency\/invites\/([^/]+)\/cancel$/);
      if (method === 'POST' && inviteCancelMatch) {
        assertFeatureEnabled(featureFlags.agenciesEnabled, 'AGENCIES_ENABLED', 'إدارة الوكلاء');
        return sendJson(res, 200, await activeLedger.cancelSubAgentInvite({
          inviteId: decodeURIComponent(inviteCancelMatch[1]),
          actorUid: user.uid,
          // A platform admin may withdraw an offer an agency left standing. Nothing else about the
          // agency's book moves with it.
          isAdmin: effectiveUser.adminRole === 'SUPER_ADMIN'
        }));
      }

      if (method === 'POST' && pathname === '/api/payouts/request') {
        assertFeatureEnabled(featureFlags.payoutsEnabled, 'PAYOUTS_ENABLED', 'سحب الأرباح');
        const body = await readJsonBody(req);
        // The key identifies one attempt. Bounded and character-restricted at the edge: the memory
        // store compares it against every request on the account, and a key that reaches a log or a
        // header should not be able to carry anything but the alphabet it needs.
        let idempotencyKey = null;
        if (body.idempotencyKey !== undefined && body.idempotencyKey !== null && String(body.idempotencyKey).length > 0) {
          const raw = String(body.idempotencyKey);
          if (raw.length > 128 || !/^[A-Za-z0-9_-]+$/.test(raw)) {
            throw new CallEngineError('IDEMPOTENCY_KEY_INVALID', 'مفتاح الطلب غير صالح', 400);
          }
          idempotencyKey = raw;
        }
        // One route to this money per account. The coin transfer replaces the bank payout for an
        // account whose switch is on, and an account holding both would have two ways to the same
        // earnings. The check reads the ledger's own record of the switch; nothing the request
        // carries can open this door. An account the switch has not reached keeps this route, which
        // is why the close is per account and not a flag: the migration retires it, nothing else.
        if (await activeLedger.isCoinTransferEnabled({ uid: user.uid })) {
          throw new CallEngineError(
            'PAYOUT_MOVED_TO_COIN_TRANSFER',
            'سحب الأرباح لهذا الحساب صار عبر تحويل العملات داخل التطبيق. استخدم خيار تحويل العملات.',
            409
          );
        }
        const created = await activeLedger.createPayoutRequest({
          uid: user.uid,
          amountCoins: body.amountCoins,
          payoutMethod: body.payoutMethod || 'BANK_TRANSFER',
          bankAccountHolder: body.bankAccountHolder,
          bankName: body.bankName,
          ibanOrAccount: body.ibanOrAccount,
          idempotencyKey
        });
        // A resend of an attempt the server already recorded answers with that request - 200 and
        // `duplicate: true` - instead of a second request or a 409 for one that is in review. The
        // first answer stays 201, and a caller that sends no key gets the old behaviour unchanged.
        return sendJson(res, created.duplicate ? 200 : 201, created);
      }

      if (method === 'POST' && pathname === '/api/coin-transfer') {
        const body = await readJsonBody(req);
        // The key is what makes a retried request answer with the first transfer instead of moving
        // the coins twice. Same alphabet and bound as the payout key, for the same reason.
        const rawKey = String(req.headers['idempotency-key'] || body.idempotencyKey || '').trim();
        if (!rawKey || rawKey.length > 128 || !/^[A-Za-z0-9_-]+$/.test(rawKey)) {
          throw new CallEngineError('IDEMPOTENCY_KEY_INVALID', 'مفتاح التحويل مطلوب وغير صالح', 400);
        }
        const sent = await activeLedger.createCoinTransfer({
          uid: user.uid,
          coins: body.coins,
          // The rate the app displayed. The ledger compares it with the rate in force and refuses a
          // mismatch, so nobody accepts terms the server will not honour.
          clientRateCoinsPerUsd: body.rateCoinsPerUsd,
          idempotencyKey: rawKey
        });
        return sendJson(res, sent.duplicate ? 200 : 201, sent);
      }

      // An agent passing coins to another account. Not a sale: no price is read here and nothing is
      // offered for one. The account is read from the ledger - a normal user is refused with its own
      // code, because a user's coins stay inside their own account.
      if (method === 'POST' && pathname === '/api/agent/transfer') {
        assertFeatureEnabled(featureFlags.agentRewardsEnabled, 'AGENT_REWARDS_ENABLED', 'تحويل الوكلاء');
        const body = await readJsonBody(req);
        const rawKey = String(req.headers['idempotency-key'] || body.idempotencyKey || '').trim();
        if (!rawKey || rawKey.length > 128 || !/^[A-Za-z0-9_-]+$/.test(rawKey)) {
          throw new CallEngineError('IDEMPOTENCY_KEY_INVALID', 'مفتاح التحويل مطلوب وغير صالح', 400);
        }
        const sent = await activeLedger.transferAgentCoins({
          uid: user.uid,
          recipientUid: body.recipientUid,
          coins: body.coins,
          note: body.note,
          idempotencyKey: rawKey
        });
        return sendJson(res, sent.duplicate ? 200 : 201, sent);
      }

      // An agent passing on a gift the platform gave it. Same account rule as the coins above.
      if (method === 'POST' && pathname === '/api/agent/gift-transfer') {
        assertFeatureEnabled(featureFlags.agentRewardsEnabled, 'AGENT_REWARDS_ENABLED', 'تحويل الوكلاء');
        const body = await readJsonBody(req);
        const rawKey = String(req.headers['idempotency-key'] || body.idempotencyKey || '').trim();
        if (!rawKey || rawKey.length > 128 || !/^[A-Za-z0-9_-]+$/.test(rawKey)) {
          throw new CallEngineError('IDEMPOTENCY_KEY_INVALID', 'مفتاح التحويل مطلوب وغير صالح', 400);
        }
        const sent = await activeLedger.transferAgentGift({
          uid: user.uid,
          grantId: body.grantId,
          recipientUid: body.recipientUid,
          idempotencyKey: rawKey
        });
        return sendJson(res, sent.duplicate ? 200 : 201, sent);
      }

      if (method === 'POST' && pathname === '/api/payouts/cancel') {
        assertFeatureEnabled(featureFlags.payoutsEnabled, 'PAYOUTS_ENABLED', 'سحب الأرباح');
        const body = await readJsonBody(req);
        if (!body.requestId) {
          throw new CallEngineError('MISSING_REQUEST_ID', 'معرّف طلب السحب مطلوب', 400);
        }
        // The host's own escape hatch. Only their own request, and only while it is still waiting or
        // approved but unpaid; the ledger restores the reservation it holds.
        const cancelled = await activeLedger.cancelPayoutRequest({ uid: user.uid, requestId: String(body.requestId) });
        return sendJson(res, 200, cancelled);
      }

      if (method === 'GET' && pathname === '/api/payouts') {
        assertFeatureEnabled(featureFlags.payoutsEnabled, 'PAYOUTS_ENABLED', 'سحب الأرباح');
        const status = parsedUrl.searchParams.get('status') || null;
        const items = await activeLedger.listPayoutRequests({ uid: user.uid, isAdmin: false, status });
        return sendJson(res, 200, { payouts: items });
      }

      // ==========================================================
      // Moderation Reports, User Blocking & Account Deletion
      // ==========================================================
      // The appeal a banned account can reach. It is exempt from the account gate above for exactly
      // one case - the account is BANNED - and it is the only route that is.
      if (method === 'POST' && pathname === '/api/moderation/appeal') {
        const body = await readJsonBody(req);
        // The appeal's own field and nothing else. A status, a role or a device id in this body is
        // ignored rather than honoured: this is the one door open to a banned account, and it opens
        // onto a review request, not onto anything that could change the decision.
        const appeal = await activeLedger.fileBanAppeal({
          uid: user.uid,
          statement: typeof body.statement === 'string' ? body.statement : ''
        });
        return sendJson(res, 200, { appeal });
      }

      if (method === 'GET' && pathname === '/api/admin/moderation/appeals') {
        assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.REPORTS_MODERATION);
        const appeals = await activeLedger.listBanAppeals({ status: parsedUrl.searchParams.get('status') || 'PENDING' });
        return sendJson(res, 200, { appeals });
      }

      const appealDecideMatch = pathname.match(/^\/api\/admin\/moderation\/appeals\/([^/]+)\/decide$/);
      if (method === 'POST' && appealDecideMatch) {
        assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.REPORTS_MODERATION);
        const body = await readJsonBody(req);
        // No default: granting an appeal lifts a ban, so the decision has to be named, not inferred
        // from a missing field.
        if (body.grant !== true && body.grant !== false) {
          return sendJson(res, 400, { error: 'INVALID_REQUEST', message: 'حدّد القرار: grant صحيح أو خطأ' });
        }
        const decided = await activeLedger.decideBanAppeal({
          appealId: decodeURIComponent(appealDecideMatch[1]),
          reviewerUid: user.uid,
          grant: body.grant === true,
          note: body.note || ''
        });
        return sendJson(res, 200, { appeal: decided });
      }

      if (method === 'POST' && pathname === '/api/reports') {
        const body = await readJsonBody(req);
        // The spam cap lives here and only here. In the store it also refused the emergency stream
        // stop and the automated moderation block: a viewer who had filed twenty reports could not
        // stop a broadcast, and a system report stopped being recorded. Urgent reports have no cap
        // at all, because the sixth child-safety report is the one that must still be heard; they
        // keep their own priority and triage, and the dedupe below still collapses a double tap.
        // Flood control first: a small per-minute limit on reports of any type from one account. A
        // person filing real reports never comes near it, and a flood cannot get past it. It is not
        // the volume cap and it never refuses the sixth report of the day.
        const reportVerdict = reportsLimiter.check(user.uid);
        if (!reportVerdict.allowed) {
          res.setHeader('Retry-After', String(reportVerdict.retryAfterSec));
          throw new CallEngineError(
            'REPORT_RATE_LIMITED',
            'بلاغات كتير في وقت قصير. استنى شوية وحاول تاني.',
            429,
            { retryAfterSec: reportVerdict.retryAfterSec }
          );
        }
        // Every report counts toward the daily allowance, urgent ones included, so a client cannot
        // buy itself an uncounted lane by sending CHILD_SAFETY. Urgent is read from the type and the
        // reason separately, because the client writes both: if they disagree the report is still
        // urgent for filing and marked low-trust for ordering, never the other way round.
        const reportType = body.reportType || 'USER_PROFILE';
        const typeSaysUrgent = isChildSafetyReport({ reportType });
        const reasonSaysUrgent = isChildSafetyReport({ reportType: 'USER_PROFILE', reason: body.reason });
        const urgentReport = typeSaysUrgent || reasonSaysUrgent;
        // A report that points at a message must point at one that exists and that this reporter is
        // part of. Otherwise ids can be invented freely, and every invented pair makes a distinct row
        // the dedupe cannot collapse.
        if (body.messageId || body.chatId) {
          const targetUid = String(body.targetUserId || '').trim();
          const expectedChatId = [String(user.uid), targetUid].sort().join('_');
          if (!body.chatId || !body.messageId || String(body.chatId) !== expectedChatId) {
            throw new CallEngineError(
              'REPORT_REFERENCE_INVALID',
              'البلاغ يشير إلى محادثة لا تخصّك أو إلى مرجع ناقص',
              400
            );
          }
          const referenced = await adminBridge.getDocument({
            path: `private_chats/${body.chatId}/messages/${body.messageId}`
          });
          if (!referenced || referenced.exists === false) {
            throw new CallEngineError('REPORT_MESSAGE_NOT_FOUND', 'الرسالة المشار إليها غير موجودة', 404);
          }
        }
        const counts = await activeLedger.countReporterReportsToday({ reporterUid: user.uid });
        const spentAllowance = counts.normal >= MODERATION_REPORTS_PER_DAY;
        if (!urgentReport && spentAllowance) {
          throw new CallEngineError(
            'REPORT_DAILY_CAP',
            'تم بلوغ الحد الأقصى للبلاغات اليومية.',
            429,
            { nextAvailableAtMs: counts.dayStartMs + 24 * 60 * 60 * 1000 }
          );
        }
        // The urgent lane is never refused, but a flood of safety reports about many different people
        // in one hour is queued behind a moderator rather than left to look like a first report. It is
        // still filed, still urgent, and the caller is told it is queued.
        let urgentQueued = false;
        if (urgentReport) {
          const sinceMs = Date.now() - 60 * 60 * 1000;
          const distinctTargets = await activeLedger.countUrgentTargetsSince({ reporterUid: user.uid, sinceMs });
          urgentQueued = distinctTargets >= URGENT_TARGETS_PER_HOUR;
        }
        const report = await activeLedger.createModerationReport({
          reportType: body.reportType || 'USER_PROFILE',
          targetUserId: body.targetUserId || null,
          streamId: body.streamId || null,
          // A report about a specific chat message (e.g. a paid image) carries its
          // reference, so the moderator sees exactly what was reported.
          chatId: body.chatId || null,
          messageId: body.messageId || null,
          reporterUid: user.uid,
          reason: body.reason,
          details: body.details || '',
          // Ordering for the queue, never a reason to refuse: the account had spent its ordinary
          // allowance, or the report's type and reason disagree about whether it is a safety report.
          lowTrust: spentAllowance || urgentQueued || (typeSaysUrgent !== reasonSaysUrgent)
        });
        if (report.priority === 'URGENT') {
          // Child-safety report: make it loud. Ids only, never the report text.
          metrics.inc('safety_cases_opened_total', { kind: 'child_safety' });
          logger.error('safety_case_opened', { reportId: report.id, reportType: report.reportType, hasChatRef: Boolean(report.chatId) });
        }
        if (urgentQueued) {
          return sendJson(res, 202, { report, queued: true, reason: 'URGENT_REPORT_QUEUED' });
        }
        return sendJson(res, 201, { report });
      }

      if (method === 'GET' && pathname === '/api/blocks') {
        const blockedUsers = await activeLedger.getBlockedUsers(user.uid);
        return sendJson(res, 200, { blockedUsers });
      }

      if (method === 'POST' && pathname === '/api/blocks') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await activeLedger.blockUser({
          blockerUid: user.uid,
          blockedUid: body.blockedUid
        }));
      }

      const unblockMatch = pathname.match(/^\/api\/blocks\/([^/]+)$/);
      if (method === 'DELETE' && unblockMatch) {
        return sendJson(res, 200, await activeLedger.unblockUser({
          blockerUid: user.uid,
          blockedUid: decodeURIComponent(unblockMatch[1])
        }));
      }

      if (method === 'DELETE' && pathname === '/api/account') {
        // What the account is holding, read while it still exists. The deletion is not blocked by
        // any of it: the person asked to leave, and refusing to let them because they have coins
        // would trap them. They are told, in their own numbers, what goes with the account.
        const moneyLeftBehind = await Promise.resolve(activeLedger.getAccountDeletionMoneySummary({ uid: user.uid })).catch(() => null);
        await terminateAllUserRealtimeSessions({ uid: user.uid, activeLedger, reason: 'ACCOUNT_DELETED' });
        const deletedRes = await activeLedger.deleteUserAccount({ uid: user.uid });
        // The gate caches a user object, so without this the deleted account kept passing
        // `assertAccountActive` on every route until its entry expired: /api/auth/sync answered 200
        // with a live-looking summary, and the app had nothing true to act on until the first money
        // call threw ACCOUNT_DELETED. `invalidate` is the same lever the ban and suspend paths pull
        // (server.js:3035, :3062) and it drops this one account: `clear()` would empty every other
        // user's entry too, so one person leaving would send the whole cache cold on their next
        // request - the stampede this cache exists to prevent at its 50,000-entry ceiling.
        accountGate.invalidate(user.uid);
        // The Auth record itself is deleted, not just disabled: a disabled record keeps the address
        // and the phone number, so signing up again collides with an account the person left, and a
        // token minted before the disable keeps working until it expires. A failure here falls back
        // to that disable-and-revoke and never fails the request, and every cleanup below runs
        // whether or not it worked.
        const authDeletion = await deleteAuthUserForDeletedAccount({ adminBridge, uid: user.uid }).catch(() => null);
        // Their paid-media inventory leaves Storage with the account; copies already
        // delivered to paying buyers stay (they are the buyers' purchases). Cleanup
        // must never fail the deletion itself.
        const mediaCleanup = await cleanupPaidMediaForDeletedUser({ adminBridge, fetchImpl, uid: user.uid }).catch(() => null);
        // A friendship is two documents, and one of them lives in someone else's account. The app
        // used to sweep its own copy, but the rules refuse client writes now, so the server deletes
        // both or the account is reported gone with its friend list intact.
        const friendCleanup = await deleteFriendsForDeletedUser({ adminBridge, uid: user.uid }).catch(() => null);
        // The rest of what the app's own sweep covered: identity settings, blocks, badges, activity,
        // and the age-verification document. Same reason as friends - that sweep now runs from an
        // account that was just disabled, so its writes are refused and the refusals are silent.
        const accountDocuments = await deleteAccountScopedDocuments({ adminBridge, uid: user.uid }).catch(() => null);
        // The profile document stays as the referent every report, moderation record and payout row
        // points at, and the person leaves it: what names or shows a human goes, what records the
        // account's status, its role and the decisions taken about it stays.
        const profileAnonymization = await anonymizeProfileForDeletedUser({ adminBridge, uid: user.uid }).catch(() => null);
        // A deleted account is revoked the same way a banned one is: the mark stays on the profile
        // document that survives, so a token it still holds is refused by the rules on its next
        // snapshot rather than only when it expires.
        await markAccessRevoked(user.uid, 'DELETED');
        // What the user wrote goes with them: chat messages, the media those messages point
        // at, and their stream, call, report and unlock documents. A stream chat still under
        // review stays until the report is closed, and the count is written to the audit log.
        const contentCleanup = await cleanupContentForDeletedUser({ adminBridge, fetchImpl, uid: user.uid }).catch(() => null);
        // Whether the person can still sign in is the one thing this response must not leave
        // implied. A deployment with no Firebase Admin service account cannot delete the Auth
        // record, so the data is gone and the login is not; the response says that in words, and
        // the same state goes into the audit row so an admin sees it long after this call.
        const authState = authDeletionNotice(authDeletion);
        // The row is written whether or not the content sweep succeeded: the one durable record of
        // whether this account can still sign in must not depend on the sweep that ran beside it.
        if (typeof activeLedger.recordAccountDeletionCleanup === 'function') {
          await Promise.resolve(
            activeLedger.recordAccountDeletionCleanup({
              uid: user.uid,
              details: {
                ...(contentCleanup || {}),
                friends: friendCleanup,
                documents: accountDocuments,
                profile: profileAnonymization,
                auth: {
                  authRecordGone: authState.authRecordGone,
                  signInStillPossible: authState.signInStillPossible,
                  reason: (authDeletion && authDeletion.reason) || null,
                  configured: authDeletion && authDeletion.configured !== false
                }
              }
            })
          ).catch(() => {});
        }
        return sendJson(res, 200, {
          ...deletedRes,
          authDeletion,
          mediaCleanup,
          contentCleanup,
          friendCleanup,
          accountDocuments,
          profileAnonymization,
          moneyLeftBehind,
          moneyLeftBehindNotice: deletionMoneyNotice(moneyLeftBehind),
          ...authState
        });
      }

      // ==========================================================
      // Automated Moderation Sampling (Streams / Calls / Text)
      // ==========================================================
      if (method === 'POST' && pathname === '/api/moderation/samples') {
        const body = await readJsonBody(req, 262_144);
        // The sampler reports on a broadcast it is in. A caller that names any other stream could
        // have a sample filed against a host it is not watching, and a BLOCKED sample ends that
        // host's broadcast, so the stream has to be one the caller hosts or is a counted viewer of.
        const sampleStream = body.streamId ? realtimeEngine.getStream(String(body.streamId)) : null;
        if (body.streamId && !sampleStream) {
          return sendJson(res, 404, { error: 'STREAM_NOT_FOUND', message: 'البث المطلوب غير موجود' });
        }
        const requestedSampleType = callerSampleTypeFor(body.sampleType, sampleStream);
        if (requestedSampleType.refusal) return sendJson(res, 400, requestedSampleType.refusal);
        const callerIsHost = Boolean(sampleStream && sampleStream.hostUid === user.uid);
        const callerIsViewer = Boolean(
          sampleStream && sampleStream.viewerUids instanceof Set && sampleStream.viewerUids.has(user.uid)
        );
        if (sampleStream && !callerIsHost && !callerIsViewer) {
          return sendJson(res, 403, { error: 'NOT_IN_STREAM', message: 'لا يمكنك إرسال عينة لبث لا تشارك فيه' });
        }
        // The sampling interval is published to the client, so the only thing pacing a stream's
        // frames was the client's own timer. The server paces it too: a frame inside the interval
        // answers with the verdict from the last one and never reaches the provider.
        const intervalMs = Math.max(10, Number(modService.sampleIntervalSeconds) || 45) * 1000;
        const recentSample = sampleStream
          ? realtimeEngine.lastModerationSampleWithin(sampleStream.id, user.uid, intervalMs)
          : null;
        if (recentSample) {
          // The frame arrived even though nothing was scored, so the watch row says so (H163).
          if (sampleStream) realtimeEngine.noteModerationCachedFrame(sampleStream.id);
          return sendJson(res, 200, {
            cached: true,
            // This answer is this caller's own earlier verdict replayed, not a new sample: it did
            // not score anything and it does not make the room covered.
            countedAsCoverage: false,
            coverageReason: MODERATION_COVERAGE_REASON.INTERVAL_CACHED,
            sample: recentSample.sample,
            shouldTerminateStream: false,
            shouldQueueManualReview: false,
            streamEnded: false,
            sampleIntervalSeconds: modService.sampleIntervalSeconds
          });
        }
        const sampleResult = await modService.evaluateAndRecordSample({
          ledger: activeLedger,
          userUid: user.uid,
          streamId: sampleStream ? sampleStream.id : null,
          sampleType: requestedSampleType.value,
          imageBase64: body.imageBase64 || null,
          imageUrl: body.imageUrl || null,
          // The URL rule compares against the deployment's own bucket, not anything in the body.
          imageBucket: typeof adminBridge.getStorageBucket === 'function' ? adminBridge.getStorageBucket() : null,
          textContent: body.textContent || '',
          clientSignalHint: body.clientSignalHint || null,
          // Only the host's own sampler can end the broadcast on a verdict. A viewer's sample is
          // recorded and reviewed by a person, never acted on automatically.
          allowTermination: callerIsHost
        });
        // The server counts the frames that actually arrive, so a room whose host never publishes
        // one shows up here as unsampled instead of only on the device (H63).
        // Only a sample a provider actually scored is coverage: a budget fallback, an empty frame or
        // the local heuristic (no provider key) still produces a verdict-shaped row, and counting one
        // here would clear the unsampled flag on a room nothing is checking (H63, H163).
        if (sampleStream) {
          if (sampleResult.countedAsCoverage) {
            realtimeEngine.noteModerationSample(sampleStream.id, user.uid, sampleResult.sample);
          } else if (sampleResult.coverageReason) {
            realtimeEngine.noteModerationUnscored(sampleStream.id, sampleResult.coverageReason);
          }
        }
        let streamEnded = false;
        let streamEnd = null;
        if (sampleResult.shouldTerminateStream && sampleStream) {
          await activeLedger.createModerationReport({
            reportType: 'AUTO_MODERATION_BLOCK',
            targetUserId: sampleStream.hostUid || user.uid,
            streamId: sampleStream.id,
            reporterUid: 'system_moderation',
            reason: `رصد آلي لمخالفة (${(sampleResult.sample.labels || []).join(', ') || 'CONTENT_VIOLATION'})`,
            details: `sampleId=${sampleResult.sample.id}; provider=${sampleResult.sample.provider}`
          }).catch(() => {});
          // The block is only a block if the room actually went down, so the answer carries what
          // the close reported instead of the `true` this used to assume.
          streamEnd = await endStreamForModeration({
            streamId: sampleStream.id,
            actorUid: 'system_moderation',
            isAdmin: true,
            allowUntracked: true,
            reason: 'AUTOMATED_MODERATION_BLOCKED'
          });
          streamEnded = streamEnd.streamEnded;
        }
        return sendJson(res, 201, { ...sampleResult, streamEnded, ...(streamEnd ? { streamEnd } : {}) });
      }

      // ==========================================================
      // Real Matchmaking Queue (Hold -> Capture / Release) & LiveKit Broadcast Rooms
      // ==========================================================
      // Friend requests. The identity in the document is the profile's, never the sender's
      // typing: the recipient's card shows that name as the person's real profile, so a request
      // that carried a name the sender invented would be an impersonation path (H51). The only
      // field this route reads from the body is the target.
      // Both identities in a friendship come from the profile documents, which only their owners
      // may write. Shared by the request route and the accept/block/remove routes below.
      const friendProfileIdentity = async (uid) => {
        let fields = {};
        try {
          const doc = await adminBridge.getDocument({ path: `users/${uid}` });
          if (doc?.exists) fields = doc.fields || {};
        } catch {
          fields = {};
        }
        return {
          exists: Boolean(fields && Object.keys(fields).length > 0),
          name: String(fields.displayName || '').trim().slice(0, 80),
          country: String(fields.country || fields.countryCode || '').trim().slice(0, 80)
        };
      };

      if (method === 'POST' && pathname === '/api/friends/requests') {
        const body = await readJsonBody(req);
        await activeLedger.assertUserCanOperate(user.uid, { requireAgeVerified: true });
        const targetUid = String(body.targetUid || '').trim();
        if (!targetUid) {
          throw new CallEngineError('MISSING_TARGET', 'معرّف المستخدم مطلوب', 400);
        }
        // The Admin SDK does not escape a path segment, so the target must be a plain uid before
        // it decides where the second write lands.
        if (!isPlainUid(targetUid)) {
          throw new CallEngineError('INVALID_FRIEND_TARGET', 'معرّف المستخدم غير صالح', 400);
        }
        if (targetUid === user.uid) {
          throw new CallEngineError('INVALID_FRIEND_TARGET', 'لا يمكن إرسال طلب صداقة لنفسك', 400);
        }
        const [myBlocks, theirBlocks] = await Promise.all([
          activeLedger.getBlockedUsers(user.uid),
          activeLedger.getBlockedUsers(targetUid)
        ]);
        if (myBlocks.includes(targetUid) || theirBlocks.includes(user.uid)) {
          throw new CallEngineError('FRIEND_REQUEST_BLOCKED', 'لا يمكن إرسال طلب صداقة لهذا المستخدم', 403);
        }
        const existingOutgoing = await adminBridge.getDocument({ path: `users/${user.uid}/friends/${targetUid}` });
        const existingStatus = existingOutgoing?.exists ? String(existingOutgoing.fields?.status || '') : '';
        const [mine, theirs] = await Promise.all([friendProfileIdentity(user.uid), friendProfileIdentity(targetUid)]);
        // A repeat request must not walk an accepted friendship back to pending: the write below
        // merges status, so without this the second tap would undo the acceptance.
        if (existingStatus === 'ACCEPTED') {
          const myCountryAccepted = mine.country || 'العالم';
          return sendJson(res, 200, {
            ok: true,
            targetUid,
            duplicate: true,
            status: 'ACCEPTED',
            sender: { name: mine.name || String(user.name || '').trim().slice(0, 80) || 'مستخدم HUH', country: myCountryAccepted }
          });
        }
        // A modest ceiling on unanswered requests. Without it one account can put a request in
        // front of every user it can name, and the recipient has no way to tell that apart from a
        // person who is simply sociable. A repeat request to the same person is the same request,
        // so it is not counted again.
        if (existingStatus !== 'PENDING_OUTGOING') {
          // A count that cannot be made refuses the request. Folding the failure into null - which is
          // what the old .catch(() => null) did - meant a Firestore FAILED_PRECONDITION from a missing
          // collection-group index turned the ceiling off for every caller, silently, on every request.
          // Refusing a request when the count breaks is a small annoyance; allowing unlimited requests
          // is the hole.
          let pendingOutgoing;
          try {
            pendingOutgoing = await countPendingOutgoing({ adminBridge, uid: user.uid });
          } catch (err) {
            logger.error('friend_request_count_failed', {
              uid: user.uid,
              reason: String(err?.message || err).slice(0, 300)
            });
            throw new CallEngineError(
              'FRIEND_REQUEST_CHECK_UNAVAILABLE',
              'تعذر التحقق من طلبات الصداقة الآن، حاول مرة أخرى',
              503
            );
          }
          if (pendingOutgoing >= PENDING_FRIEND_REQUEST_LIMIT) {
            throw new CallEngineError(
              'FRIEND_REQUEST_LIMIT',
              'لديك عدد كبير من طلبات الصداقة المعلّقة. انتظر ردًا على أحدها أولًا.',
              429,
              { pendingLimit: PENDING_FRIEND_REQUEST_LIMIT, pendingOutgoing }
            );
          }
        }
        if (!theirs.exists) {
          throw new CallEngineError('FRIEND_TARGET_NOT_FOUND', 'هذا المستخدم غير موجود', 404);
        }
        // Same shape and defaults the app wrote before this endpoint existed, so switching the
        // client over changes only where the identity comes from.
        const myName = mine.name || String(user.name || '').trim().slice(0, 80) || 'مستخدم HUH';
        const myCountry = mine.country || 'العالم';
        const theirName = theirs.name || 'مستخدم HUH';
        const theirCountry = theirs.country || 'العالم';
        const now = new Date();
        await adminBridge.setDocument({
          path: `users/${user.uid}/friends/${targetUid}`,
          fields: {
            name: theirName,
            country: theirCountry,
            status: 'PENDING_OUTGOING',
            lastMessage: 'تم إرسال طلب الصداقة',
            isOnline: true,
            updatedAt: now
          }
        });
        await adminBridge.setDocument({
          path: `users/${targetUid}/friends/${user.uid}`,
          fields: {
            name: myName,
            country: myCountry,
            status: 'PENDING_INCOMING',
            lastMessage: 'يرغب في إضافتك كصديق',
            isOnline: true,
            updatedAt: now
          }
        });
        return sendJson(res, 200, {
          ok: true,
          targetUid,
          // What the request now says about the sender, so the app can show the truth rather
          // than the dialog's guess.
          sender: { name: myName, country: myCountry }
        });
      }

      // The rules no longer let a client write a friends document in either direction, so accept,
      // block and remove live here: the actor is the token, the target is the body, and both copies
      // are written from the profile documents. Declining a pending request and unfriending are the
      // same action on both copies, which is why they share one route.
      if (method === 'POST' && (
        pathname === '/api/friends/accept' ||
        pathname === '/api/friends/block' ||
        pathname === '/api/friends/remove'
      )) {
        const body = await readJsonBody(req);
        const targetUid = String(body.targetUid || '').trim();
        if (!isPlainUid(targetUid)) {
          throw new CallEngineError('INVALID_FRIEND_TARGET', 'معرّف المستخدم غير صالح', 400);
        }
        if (targetUid === user.uid) {
          throw new CallEngineError('INVALID_FRIEND_TARGET', 'لا يمكن تنفيذ هذا الإجراء على حسابك', 400);
        }
        await activeLedger.assertUserCanOperate(user.uid, { requireAgeVerified: true });
        const [myBlocks, theirBlocks] = await Promise.all([
          activeLedger.getBlockedUsers(user.uid),
          activeLedger.getBlockedUsers(targetUid)
        ]);
        const blocked = myBlocks.includes(targetUid) || theirBlocks.includes(user.uid);
        const now = new Date();
        const myDoc = await adminBridge.getDocument({ path: `users/${user.uid}/friends/${targetUid}` });
        const theirDoc = await adminBridge.getDocument({ path: `users/${targetUid}/friends/${user.uid}` });
        const myStatus = myDoc?.exists ? String(myDoc.fields?.status || '') : null;
        const theirStatus = theirDoc?.exists ? String(theirDoc.fields?.status || '') : null;

        if (pathname === '/api/friends/accept') {
          // Checked again here, not only when the request was sent: a block placed while the
          // request was pending has to stop the acceptance.
          if (blocked) {
            throw new CallEngineError('FRIEND_REQUEST_BLOCKED', 'لا يمكن قبول طلب صداقة لهذا المستخدم', 403);
          }
          // A repeat of an accept that already landed answers with the state instead of a refusal:
          // the acceptance happened, and a client whose connection dropped after the server
          // committed would otherwise read the repeat as "there is no request" - the false failure
          // the sibling request route avoids by answering 200 {duplicate: true} for the same state.
          if (myStatus === 'ACCEPTED' && theirStatus === 'ACCEPTED') {
            return sendJson(res, 200, { ok: true, targetUid, duplicate: true, status: 'ACCEPTED' });
          }
          if (myStatus !== 'PENDING_INCOMING' || theirStatus !== 'PENDING_OUTGOING') {
            throw new CallEngineError('FRIEND_REQUEST_NOT_FOUND', 'لا يوجد طلب صداقة معلّق من هذا المستخدم', 409);
          }
          const mine = await friendProfileIdentity(user.uid);
          await adminBridge.setDocument({
            path: `users/${user.uid}/friends/${targetUid}`,
            fields: { status: 'ACCEPTED', lastMessage: 'تم قبول الصداقة الآن', updatedAt: now }
          });
          await adminBridge.setDocument({
            path: `users/${targetUid}/friends/${user.uid}`,
            fields: {
              name: mine.name || String(user.name || '').trim().slice(0, 80) || 'مستخدم HUH',
              country: mine.country || 'العالم',
              status: 'ACCEPTED',
              lastMessage: 'تم قبول الصداقة الآن',
              updatedAt: now
            }
          });
          return sendJson(res, 200, { ok: true, targetUid, status: 'ACCEPTED' });
        }

        if (pathname === '/api/friends/block') {
          await adminBridge.setDocument({
            path: `users/${user.uid}/blocks/${targetUid}`,
            fields: { blockedAt: now }
          });
          const writes = [];
          if (myStatus) {
            writes.push(adminBridge.setDocument({
              path: `users/${user.uid}/friends/${targetUid}`,
              fields: { status: 'BLOCKED', lastMessage: 'تم حظر المستخدم', updatedAt: now }
            }));
          }
          if (theirStatus) {
            writes.push(adminBridge.setDocument({
              path: `users/${targetUid}/friends/${user.uid}`,
              fields: { status: 'BLOCKED', lastMessage: 'تم حظر المستخدم', updatedAt: now }
            }));
          }
          await Promise.all(writes);
          return sendJson(res, 200, { ok: true, targetUid, status: 'BLOCKED' });
        }

        await Promise.all([
          myStatus ? adminBridge.deleteDocument({ path: `users/${user.uid}/friends/${targetUid}` }) : Promise.resolve(),
          theirStatus ? adminBridge.deleteDocument({ path: `users/${targetUid}/friends/${user.uid}` }) : Promise.resolve()
        ]);
        return sendJson(res, 200, { ok: true, targetUid, removed: true });
      }

      if (method === 'POST' && pathname === '/api/match/join') {
        const body = await readJsonBody(req);
        await activeLedger.assertUserCanOperate(user.uid, { requireAgeVerified: true });
        const activeExisting = realtimeEngine.getActiveMatch(user.uid);
        if (activeExisting) {
          if (pendingMatchSettlements.has(activeExisting.matchId)) return sendJson(res, 200, { status: 'WAITING' });
          const summary = await activeLedger.getWalletSummary(user.uid, 5);
          return sendJson(res, 200, { ...activeExisting, wallet: summary.wallet });
        }

        const prevHoldId = realtimeEngine.takeWaitingHoldId(user.uid);
        if (prevHoldId) {
          await releaseHoldSafely(activeLedger, prevHoldId, 'MATCH_QUEUE_REJOIN');
        }

        const summary = await activeLedger.getWalletSummary(user.uid, 5);
        const requiredCost = calculateMatchCost({
          chatType: body.chatType || 'VIDEO',
          genderFilter: body.genderFilter || 'ANY',
          countryFilter: body.countryFilter || 'ANY'
        });

        const holdRes = await activeLedger.holdCoins({
          uid: user.uid,
          amount: requiredCost,
          purpose: 'MATCH_HOLD',
          idempotencyKey: body.idempotencyKey ? `c:${user.uid}:${String(body.idempotencyKey).trim()}` : `match_hold_${user.uid}_${crypto.randomUUID()}`
        });

        const blockedUids = await activeLedger.getBlockedUsers(user.uid);
        let matchResult;
        try {
          matchResult = realtimeEngine.joinMatchQueue({
            uid: user.uid,
            displayName: body.displayName || summary.user.displayName || user.name || '',
            country: body.country || '',
            countryCode: body.countryCode || 'SA',
            userGender: body.userGender || 'ANY',
            age: summary.user.ageYears,
            allowUnverifiedAdmin: resolveAdminRoleSync(summary.user.adminRole) !== 'NONE' || resolveAdminRoleSync(effectiveUser.adminRole) !== 'NONE',
            bio: body.bio || '',
            chatType: body.chatType || 'VIDEO',
            genderFilter: body.genderFilter || 'ANY',
            countryFilter: body.countryFilter || 'ANY',
            blockedUids,
            // Server-owned: the queue pairs boosted accounts first, and the client never sends this.
            boostedUntilMs: await activeLedger.getActiveBoostUntil(user.uid),
            holdId: holdRes.hold.holdId
          });
        } catch (err) {
          await releaseHoldSafely(activeLedger, holdRes.hold.holdId, 'MATCH_JOIN_FAILED');
          throw err;
        }

        if (matchResult.status === 'MATCHED' && matchResult.newlyMatched) {
          const { matchId, partnerUid, partnerHoldId, callerHoldId, chatType } = matchResult;
          pendingMatchSettlements.add(matchId);
          const capture = (uid, holdId, captureAmount) => ({
            holdId, captureAmount, entryType: 'MATCH_SPEND', description: `مطابقة عشوائية (${chatType})`,
            creditPlatformRevenue: true, idempotencyKey: `match_${matchId}_${uid}`
          });
          const captures = [
            ...(partnerHoldId ? [capture(partnerUid, partnerHoldId, matchResult.partnerCostCoins)] : []),
            capture(user.uid, callerHoldId, matchResult.costCoins)
          ];
          // The current engine cannot skip a requested gender filter. If it supplies a difference,
          // however, the refund must commit with the captures, never be owed after a partial write.
          const refunds = [[user.uid, matchResult.filterRefundCoins], [partnerUid, matchResult.partnerFilterRefundCoins]]
            .filter(([uid, amount]) => uid && Number.isInteger(amount) && amount > 0)
            .map(([uid, amount]) => ({ uid, amount, matchId, reason: 'GENDER_FILTER_UNAVAILABLE',
              description: `استرداد فرق فلتر الجنس لأن الطرف الآخر لم يعلن جنسه (+${amount} نقطة)` }));
          try {
            await releaseExpiredQueueHolds(activeLedger, matchResult.expiredEntries);
            const { callerCapture, filterRefunds } = await activeLedger.settleMatchHolds({ captures, refunds });
            matchResult.wallet = callerCapture.wallet;
            if (filterRefunds.length) {
              matchResult.filterRefunds = filterRefunds.map((result, i) => ({
                uid: refunds[i].uid, coins: refunds[i].amount, duplicate: Boolean(result.duplicate)
              }));
              const callerRefund = filterRefunds[refunds.findIndex(({ uid }) => uid === user.uid)];
              if (callerRefund?.wallet) matchResult.wallet = callerRefund.wallet;
            }
          } catch (err) {
            realtimeEngine.abortMatch(matchId);
            const releases = await Promise.allSettled([callerHoldId, partnerHoldId].map((holdId) =>
              releaseHoldSafely(activeLedger, holdId, 'MATCH_SETTLEMENT_FAILED')));
            for (const [index, result] of releases.entries()) {
              if (result.status === 'rejected') {
                logger.error('match_hold_release_failed', { matchId, holdId: [callerHoldId, partnerHoldId][index], code: result.reason?.code || 'UNKNOWN' });
              }
            }
            throw err;
          } finally {
            pendingMatchSettlements.delete(matchId);
          }

          // The app's in-match chat lives in Firestore matches/{matchId}/messages and
          // firestore.rules resolves participants from the parent doc. Only the server
          // creates it, so both sides get a working chat (a client-created doc could
          // claim any participant).
          try {
            await adminBridge.setDocument({
              path: `matches/${matchResult.matchId}`,
              fields: {
                matchId: matchResult.matchId,
                participantIds: [String(user.uid), String(matchResult.partnerUid || '')].filter(Boolean),
                chatType: matchResult.chatType || 'VIDEO',
                createdAt: new Date(),
                createdBy: 'server'
              }
            });
          } catch (matchDocErr) {
            console.error(JSON.stringify({
              level: 'warn',
              msg: 'match_doc_write_failed',
              matchId: matchResult.matchId,
              error: matchDocErr && matchDocErr.message ? matchDocErr.message : String(matchDocErr)
            }));
          }

          await activeLedger.recordServerActivity({ uid: user.uid, activityType: 'MATCH_COMPLETED', count: 1 });
          if (matchResult.partnerUid) {
            await activeLedger.recordServerActivity({ uid: matchResult.partnerUid, activityType: 'MATCH_COMPLETED', count: 1 });
          }
        } else {
          await releaseExpiredQueueHolds(activeLedger, matchResult.expiredEntries);
          if (matchResult.status === 'WAITING') matchResult.wallet = holdRes.wallet;
        }
        return sendJson(res, 200, matchResult);
      }

      if (method === 'GET' && pathname === '/api/match/poll') {
        const pollRes = realtimeEngine.pollMatchQueue(user.uid);
        await releaseExpiredQueueHolds(activeLedger, pollRes.expiredEntries);
        if (pollRes.status === 'MATCHED') {
          if (pendingMatchSettlements.has(pollRes.matchId)) return sendJson(res, 200, { status: 'WAITING' });
          const summary = await activeLedger.getWalletSummary(user.uid, 5);
          pollRes.wallet = summary.wallet;
        }
        return sendJson(res, 200, pollRes);
      }

      if (method === 'POST' && pathname === '/api/match/leave') {
        const body = await readJsonBody(req);
        const leaveRes = await realtimeEngine.leaveMatchQueueOrSession({
          uid: user.uid,
          matchId: body.matchId || null
        });
        if (leaveRes.releasedHoldId) {
          const rel = await releaseHoldSafely(activeLedger, leaveRes.releasedHoldId, 'MATCH_QUEUE_LEFT');
          if (rel?.wallet) {
            leaveRes.wallet = rel.wallet;
          }
        }
        return sendJson(res, 200, leaveRes);
      }

      if (method === 'GET' && pathname === '/api/streams') {
        const blockedUids = await activeLedger.getBlockedUsers(user.uid);
        const category = parsedUrl.searchParams.get('category') || null;
        return sendJson(res, 200, { streams: realtimeEngine.listLiveStreams({ category, blockedUids }) });
      }

      if (method === 'POST' && pathname === '/api/streams') {
        const body = await readJsonBody(req);
        const { user: activeUser } = await activeLedger.assertUserCanOperate(user.uid, { requireAgeVerified: true });
        // Over the cap the host waits a few seconds for a slot, then gets a clear busy answer.
        await realtimeEngine.admitBroadcastSlot();
        const created = realtimeEngine.startBroadcast({
          hostUid: user.uid,
          hostName: body.hostName || activeUser.displayName || user.name || '',
          hostCountry: body.hostCountry || '',
          hostCountryCode: body.hostCountryCode || 'SA',
          title: body.title || 'بث مباشر على HUH',
          category: body.category || 'تعارف وسوالف',
          agencyName: activeUser.agencyName || null,
          isVip: Boolean(activeUser.isHost || activeUser.isAgent)
        });
        // The chat rules read this row for the two facts a Firestore rule cannot learn anywhere
        // else: who hosts the stream, and which viewers the host has blocked. Written before the
        // token is returned, so the host never starts commenting into a room whose row is not there.
        await publishStreamChatRow(created.stream?.id).catch((rowErr) => {
          logger.error('stream_chat_row_write_failed', {
            streamId: created.stream?.id,
            error: rowErr?.message || String(rowErr)
          });
        });
        return sendJson(res, 201, created);
      }

      // The host's block. It lives on the server because a block has two jobs, and only one of them
      // is a Firestore write: the row the chat rules read, and the room's own token mint, which
      // refuses a blocked viewer a new token. The app used to write the field straight into a
      // Firestore row that nothing ever created, so the update failed and every comment in the room
      // was refused with it.
      const streamBlockMatch = pathname.match(/^\/api\/streams\/([^/]+)\/block$/);
      if (method === 'POST' && streamBlockMatch) {
        const blockStreamId = decodeURIComponent(streamBlockMatch[1]);
        const blockBody = await readJsonBody(req);
        const blockResult = realtimeEngine.setStreamViewerBlocked({
          streamId: blockStreamId,
          hostUid: user.uid,
          viewerUid: blockBody.viewerUid,
          blocked: blockBody.blocked !== false
        });
        const rowWritten = await publishStreamChatRow(blockStreamId)
          .then((written) => written?.ok === true)
          .catch((rowErr) => {
            logger.error('stream_chat_row_write_failed', {
              streamId: blockStreamId,
              error: rowErr?.message || String(rowErr)
            });
            return false;
          });
        // The answer says whether the block is durable as well as applied: in memory it is already
        // in force for the token mint, and `chatRowWritten: false` is the host's signal that the
        // comment rule did not get it.
        return sendJson(res, 200, {
          ok: true,
          streamId: blockStreamId,
          blockedViewerUids: blockResult.blockedViewerUids || [],
          chatRowWritten: rowWritten
        });
      }

      const streamJoinMatch = pathname.match(/^\/api\/streams\/([^/]+)\/join$/);
      if (method === 'POST' && streamJoinMatch) {
        await activeLedger.assertUserCanOperate(user.uid, { requireAgeVerified: true });
        // Joining mints the same participant token the refresh route mints, so it draws on the same
        // per-user budget: a limit on one of two routes that mint the same thing is not a limit. A
        // viewer who joins, drops and rejoins a few times a minute never comes near six; a loop does.
        const joinVerdict = streamTokenLimiter.check(user.uid);
        if (!joinVerdict.allowed) {
          metrics.inc('stream_token_rate_limited_total');
          res.setHeader('Retry-After', String(joinVerdict.retryAfterSec));
          throw new CallEngineError(
            'STREAM_TOKEN_RATE_LIMITED',
            'طلبات كتير لتجديد توكن البث. استنى شوية وحاول تاني.',
            429,
            { retryAfterSec: joinVerdict.retryAfterSec }
          );
        }
        const blockedUids = await activeLedger.getBlockedUsers(user.uid);
        const joined = realtimeEngine.joinBroadcast({
          streamId: decodeURIComponent(streamJoinMatch[1]),
          viewerUid: user.uid,
          viewerName: user.name || '',
          blockedUids
        });
        if (joined.stream && joined.stream.hostUid !== user.uid) {
          await activeLedger.recordServerActivity({ uid: user.uid, activityType: 'STREAM_WATCHED', count: 1 });
        }
        return sendJson(res, 200, joined);
      }

      // What a broadcast's gifts came to, read off `gift_events.stream_id` rather than the realtime
      // engine's display counter. The counter is zeroed by a restart and gone with the room, so a
      // host's summary after the broadcast, or anyone looking at a stream that has ended, had no
      // number at all.
      const streamGiftTotalsMatch = pathname.match(/^\/api\/streams\/([^/]+)\/gift-totals$/);
      if (method === 'GET' && streamGiftTotalsMatch) {
        const totalsStreamId = decodeURIComponent(streamGiftTotalsMatch[1]);
        const totals = await activeLedger.getStreamGiftTotals({ streamId: totalsStreamId });
        // The host, so the caller can tell the coins the host earned from coins other people in the
        // room earned: the wallet route counts only the host's into the room's diamond counter.
        const liveStream = realtimeEngine.getStream(totalsStreamId);
        const hostUid = liveStream?.hostUid
          || (await activeLedger.getBroadcastSessionHost({ streamId: totalsStreamId }))
          || null;
        const hostRow = hostUid ? totals.recipients.find((r) => r.uid === hostUid) || null : null;
        return sendJson(res, 200, {
          ...totals,
          hostUid,
          hostCoinsTotal: hostRow ? hostRow.coins : 0,
          hostGiftCount: hostRow ? hostRow.gifts : 0
        });
      }

      // A fresh token for someone already in the room. A broadcast has no maximum duration and a
      // participant token lasts an hour, so without this a dropped connection after that hour is
      // final. Only the host and viewers the stream already counts get one. Off by default, and
      // with the flag off the path does not exist at all, which is what it was before.
      const streamTokenMatch = pathname.match(/^\/api\/streams\/([^/]+)\/token$/);
      if (method === 'POST' && streamTokenMatch) {
        if (!callReliabilityConfig.flags.streamTokenRefresh) {
          return sendJson(res, 404, { error: 'NOT_FOUND', message: 'Not found' });
        }
        await activeLedger.assertUserCanOperate(user.uid, { requireAgeVerified: true });
        const tokenVerdict = streamTokenLimiter.check(user.uid);
        if (!tokenVerdict.allowed) {
          metrics.inc('stream_token_rate_limited_total');
          res.setHeader('Retry-After', String(tokenVerdict.retryAfterSec));
          throw new CallEngineError(
            'STREAM_TOKEN_RATE_LIMITED',
            'طلبات كتير لتجديد توكن البث. استنى شوية وحاول تاني.',
            429,
            { retryAfterSec: tokenVerdict.retryAfterSec }
          );
        }
        const tokenStreamId = decodeURIComponent(streamTokenMatch[1]);
        const refreshed = realtimeEngine.refreshStreamToken({
          streamId: tokenStreamId,
          uid: user.uid
        });
        if (!refreshed) {
          throw new CallEngineError('NOT_IN_STREAM', 'مش متسجل إنك في البث ده', 403);
        }
        // The mint is the one durable trace of this route. It is written after the token exists, so a
        // viewer whose hour is up is never refused a reconnection because the audit write failed; a
        // failed write is logged instead, and the limiter above is what bounds a loop.
        await Promise.resolve(activeLedger.recordAuthAudit({
          actorUid: user.uid,
          action: 'STREAM_TOKEN_MINTED',
          targetId: tokenStreamId,
          details: { streamId: tokenStreamId, role: refreshed.role, expiresAtMs: refreshed.expiresAtMs }
        })).catch((auditErr) => {
          logger.error('stream_token_audit_failed', { error: auditErr?.message });
        });
        return sendJson(res, 200, refreshed);
      }

      // The host's app saying it is still publishing. A room that looks live while the host
      // publishes nothing is the failure this exists for. Off by default: the path does not exist,
      // and with it off the app never sends a beat.
      const streamHeartbeatMatch = pathname.match(/^\/api\/streams\/([^/]+)\/heartbeat$/);
      if (method === 'POST' && streamHeartbeatMatch) {
        if (!callReliabilityConfig.flags.streamHeartbeat) {
          return sendJson(res, 404, { error: 'NOT_FOUND', message: 'Not found' });
        }
        const noted = realtimeEngine.noteStreamHeartbeat({
          streamId: decodeURIComponent(streamHeartbeatMatch[1]),
          uid: user.uid
        });
        if (noted.status === 'not_found') {
          throw new CallEngineError('STREAM_NOT_FOUND', 'البث غير موجود', 404);
        }
        if (noted.status === 'not_host') {
          throw new CallEngineError('NOT_HOSTING', 'مش إنت اللي بتبث في الغرفة دي', 403);
        }
        if (noted.status === 'ended') {
          // The host's own screen is the one place a dead broadcast stays invisible: it still shows
          // the room. Answer with the reason so the app can say the publish stopped and why.
          return sendJson(res, 410, { error: 'STREAM_ENDED', reason: noted.reason });
        }
        return sendJson(res, 200, { ok: true });
      }

      const streamLeaveMatch = pathname.match(/^\/api\/streams\/([^/]+)\/leave$/);
      if (method === 'POST' && streamLeaveMatch) {
        const left = await realtimeEngine.leaveBroadcast({
          streamId: decodeURIComponent(streamLeaveMatch[1]),
          viewerUid: user.uid
        });
        // A host leaving is an ending: the engine closes the broadcast from inside `leaveBroadcast`,
        // so the row is written here, and the actor is the host's own uid because that is who ended
        // it. A viewer leaving returns a live stream and writes nothing.
        if (left?.stream?.status === 'ENDED' && left.stream.endedByRole === 'HOST') {
          await auditEngineStreamEnd({
            stream: left.stream,
            actorUid: user.uid,
            endedRole: 'HOST',
            path: 'LEAVE_BROADCAST'
          });
        }
        return sendJson(res, 200, left);
      }

      const streamEmergencyStopMatch = pathname.match(/^\/api\/streams\/([^/]+)\/emergency-stop$/);
      if (method === 'POST' && streamEmergencyStopMatch) {
        const streamId = decodeURIComponent(streamEmergencyStopMatch[1]);
        const body = await readJsonBody(req);
        const targetStream = realtimeEngine.getStream(streamId);
        if (!targetStream) {
          throw new CallEngineError('STREAM_NOT_FOUND', 'البث غير موجود أو انتهى بالفعل', 404);
        }
        const isHost = targetStream.hostUid === user.uid;
        const isViewer = Boolean(targetStream.viewerUids && targetStream.viewerUids.has(user.uid));
        // The admin branch is the permission, not the flag: STREAM_TERMINATE is what a role needs to
        // end someone else's stream, and an admin role without it (finance) must not get it here.
        const canTerminate = hasAdminPermission(effectiveUser, ADMIN_PERMISSIONS.STREAM_TERMINATE);
        // An emergency stop ends someone's live stream. Only the people actually
        // watching it (and admins) may pull that lever, and the host ends their own
        // stream with the normal end call instead.
        if (!canTerminate) {
          if (isHost) {
            throw new CallEngineError('HOST_CANNOT_EMERGENCY_STOP', 'أنهِ بثك من زر الإنهاء بدلاً من الإيقاف الطارئ', 400);
          }
          if (!isViewer) {
            throw new CallEngineError('NOT_A_VIEWER', 'الإيقاف الطارئ متاح للمشاهدين داخل البث فقط', 403);
          }
          if (!consumeEmergencyStopBudget(user.uid)) {
            throw new CallEngineError('EMERGENCY_STOP_RATE_LIMITED', 'تم تجاوز عدد مرات الإيقاف الطارئ المسموح بها، حاول لاحقاً', 429);
          }
        }
        const reasonText = String(body.reason || 'إيقاف طارئ لحماية السلامة (+18)').trim().slice(0, 300);
        // The room first, the record second. A queue row that says the stream was stopped while the
        // room is still live is worse than an honest failure: the moderator reads "stopped" and the
        // stream keeps broadcasting. The sample and the report now carry what actually happened.
        // The authorization for this one already happened above: a viewer in the room under the
        // per-user budget, or a role holding STREAM_TERMINATE. It is not the host's own end, so the
        // engine's host check must not be what decides it - `allowNonHost` says that - and the role
        // on the record says who actually pulled the lever, not the strongest person who could have.
        const streamEnd = await endStreamForModeration({
          streamId,
          actorUid: user.uid,
          isAdmin: canTerminate,
          allowNonHost: true,
          allowUntracked: true,
          endedByRole: canTerminate ? 'ADMIN' : 'VIEWER_EMERGENCY_STOP',
          reason: 'EMERGENCY_STOP'
        });
        const report = await activeLedger.createModerationReport({
          reportType: 'EMERGENCY_STREAM_STOP',
          targetUserId: targetStream.hostUid,
          streamId,
          reporterUid: user.uid,
          reason: reasonText,
          details: streamEnd.streamEnded
            ? 'EMERGENCY_STOP_TRIGGERED'
            : `EMERGENCY_STOP_ROOM_STILL_LIVE:${streamEnd.roomCloseError || 'unknown'}`
        });
        const sample = await activeLedger.createModerationSample({
          streamId,
          userUid: targetStream.hostUid,
          sampleType: 'EMERGENCY_STOP',
          provider: 'user_emergency_stop',
          status: MODERATION_STATUS.BLOCKED,
          riskScore: 1,
          labels: ['EMERGENCY_STOP'],
          estimatedCostUsd: 0,
          actionTaken: streamEnd.streamEnded ? 'STREAM_EMERGENCY_STOPPED' : 'STREAM_EMERGENCY_STOP_FAILED',
          details: `triggeredBy=${user.uid}; reportId=${report.id}; reason=${reasonText}; streamEnded=${streamEnd.streamEnded}`,
          incrementUsage: false
        });
        return sendJson(res, 200, {
          ok: streamEnd.streamEnded,
          streamEnded: streamEnd.streamEnded,
          action: streamEnd.streamEnded ? 'STREAM_EMERGENCY_STOPPED' : 'STREAM_EMERGENCY_STOP_FAILED',
          ...(streamEnd.stream ? { stream: streamEnd.stream } : {}),
          streamEnd,
          report,
          sample
        });
      }

      const streamEndMatch = pathname.match(/^\/api\/streams\/([^/]+)\/end$/);
      if (method === 'POST' && streamEndMatch) {
        // The host's own end, and it has to reach the room. `allowUntracked` is only for a caller that
        // may end any stream: with no record there is nothing to check the host against, and closing a
        // room on anyone's word would let any caller end someone else's stream by id.
        //
        // "May end any stream" is STREAM_TERMINATE, not `isAdmin`. `isAdmin` is `adminRole !== NONE`
        // (the gate above), which FINANCE_ADMIN and AGENCY_MANAGER both satisfy - and this route used
        // to hand either of them the admin path, so a finance admin or an agency manager could end
        // any host's broadcast and close an untracked room. The emergency-stop sibling reads the
        // permission, and this route now reads the same one.
        //
        // Ownership identifies whose normal end button this is, even when the host is also staff.
        const canTerminate = hasAdminPermission(effectiveUser, ADMIN_PERMISSIONS.STREAM_TERMINATE);
        const streamId = decodeURIComponent(streamEndMatch[1]);
        const isAdminEnd = canTerminate && realtimeEngine.streams.get(streamId)?.hostUid !== user.uid;
        const ended = await endStreamForModeration({
          streamId,
          actorUid: user.uid,
          isAdmin: canTerminate,
          allowUntracked: canTerminate,
          endedByRole: isAdminEnd ? 'ADMIN' : 'HOST',
          reason: isAdminEnd ? 'ADMIN_TERMINATED' : 'HOST_ENDED'
        });
        return sendJson(res, 200, {
          ...(ended.stream ? { stream: ended.stream } : {}),
          streamEnd: ended
        });
      }

      // ==========================================================
      // 1-on-1 LiveKit Call Lifecycle
      // ==========================================================
      if (pathname.startsWith('/api/calls/')) {
        await getCallStoreAndHydrate();
      }

      if (method === 'POST' && pathname === '/api/calls/prewarm') {
        if (!callPrewarm.enabled) {
          return sendJson(res, 200, { enabled: false });
        }
        if (!apiKey || !apiSecret) {
          return sendJson(res, 503, { error: 'LIVEKIT_NOT_CONFIGURED', message: 'خادم المكالمات غير مهيأ' });
        }
        const body = await readJsonBody(req).catch(() => ({}));
        const callId = String(body?.callId || '').trim();
        const call = callId ? callEngine.calls.get(callId) : null;
        if (!call) {
          return sendJson(res, 404, { error: 'CALL_NOT_FOUND', message: 'المكالمة غير موجودة' });
        }
        if (String(user.uid) !== call.callerId && String(user.uid) !== call.calleeId) {
          return sendJson(res, 403, { error: 'FORBIDDEN_PARTICIPANT', message: 'مشارك غير مصرح له' });
        }
        const entry = callPrewarm.issue({
          uid: user.uid,
          callId,
          roomName: call.roomName,
          apiKey,
          apiSecret,
          livekitUrl
        });
        return sendJson(res, 200, {
          enabled: true,
          token: entry?.token || null,
          livekitUrl: entry?.livekitUrl || null,
          expiresAtMs: entry?.expiresAtMs || null
        });
      }

      if (method === 'POST' && pathname === '/api/calls/initiate') {
        const body = await readJsonBody(req);
        await activeLedger.assertUserCanOperate(user.uid, { requireAgeVerified: true });
        const calleeUid = String(body.calleeId || '').trim();
        if (!calleeUid) {
          throw new CallEngineError('MISSING_CALLEE', 'معرّف المتصل به مطلوب', 400);
        }
        // Matchmaking and streams already honour blocks; direct calls did not, so a
        // blocked person could still ring the person who blocked them. One message
        // for both directions so neither side learns who blocked whom.
        const [myBlocks, theirBlocks] = await Promise.all([
          activeLedger.getBlockedUsers(user.uid),
          activeLedger.getBlockedUsers(calleeUid)
        ]);
        if (myBlocks.includes(calleeUid) || theirBlocks.includes(user.uid)) {
          throw new CallEngineError('CALL_BLOCKED', 'لا يمكن إتمام هذه المكالمة', 403);
        }
        const result = callEngine.initiateCall({
          callerId: user.uid, // strictly derived from verified auth token
          // The callee's incoming-call screen and the push both render this name, so it comes from
          // the caller's own record and never from the request body: no rule can police a push.
          callerName: user.name || user.displayName || user.uid,
          calleeId: calleeUid,
          calleeName: body.calleeName || body.calleeId,
          callType: body.callType || 'AUDIO'
        });
        if (result.duplicate) {
          // A repeat of an initiate that landed is the call that is already ringing, and a 200 here
          // is a promise about the callee: the call exists and it is ringing, so the repeat finishes
          // what the first request may not have. The row is an upsert on callId; the telemetry record
          // is a separate fact and gets its own guard - a request that died between the two writes
          // leaves a row with no record, and one guard over both would skip the record on every repeat
          // after it. `startCall` replaces the whole record, so it runs only where none exists. The
          // collapse key collapses a first push that is still undelivered; once it has landed, the
          // second push is a second message. Not on a repeat: charge, prewarm, ring retry.
          const repeatCallId = String(result.call.callId);
          if (!persistedCallIds.has(repeatCallId)) await persistCallMutation({ calls: [result.call] });
          if (!callTelemetry.hasRecord(repeatCallId)) {
            callTelemetry.startCall({
              callId: result.call.callId,
              callerId: result.call.callerId,
              calleeId: result.call.calleeId,
              callType: result.call.callType
            });
          }
          await push.notifyIncomingCall({ call: result.call }).catch(() => {});
          // A no-op when the first request already marked it: markEvent refuses to overwrite a
          // timeline entry, so a repeat cannot restamp the ring.
          callTelemetry.markEvent(result.call.callId, 'ring_sent');
          return sendJson(res, 200, result);
        }
        await persistCallMutation({ calls: [result.call] });
        // Best effort: a failed notification must never fail the call itself.
        await push.notifyIncomingCall({ call: result.call }).catch(() => {});
        // The caller's pre-warmed token has done its job once the call exists.
        callPrewarm.consume(user.uid);
        ringRetry.start(result.call.callId);
        callTelemetry.startCall({
          callId: result.call.callId,
          callerId: result.call.callerId,
          calleeId: result.call.calleeId,
          callType: result.call.callType
        });
        callTelemetry.markEvent(result.call.callId, 'ring_sent');
        return sendJson(res, 201, result);
      }

      const ringAckMatch = pathname.match(/^\/api\/calls\/([^/]+)\/ring-ack$/);
      if (method === 'POST' && ringAckMatch) {
        const callId = ringAckMatch[1];
        const acked = callEngine.ackRing({ callId, actorId: user.uid });
        ringRetry.stop(callId);
        callTelemetry.markEvent(callId, 'ring_acked');
        if (acked) await persistCallMutation({ calls: [acked] });
        return sendJson(res, 200, { acked: Boolean(acked), callId });
      }

      const telemetryMatch = pathname.match(/^\/api\/calls\/([^/]+)\/telemetry$/);
      if (method === 'POST' && telemetryMatch) {
        const callId = telemetryMatch[1];
        const body = await readJsonBody(req);
        if (!callTelemetry.enabled) {
          // The flag is off: accept and drop, so an app that was updated first never errors.
          return sendJson(res, 200, { accepted: false, enabled: false, callId });
        }
        const call = callEngine.calls.get(callId);
        if (!call) {
          throw new CallEngineError('CALL_NOT_FOUND', 'المكالمة غير موجودة', 404);
        }
        if (String(user.uid) !== call.callerId && String(user.uid) !== call.calleeId) {
          throw new CallEngineError('FORBIDDEN_PARTICIPANT', 'مشارك غير مصرح له', 403);
        }
        const samples = Array.isArray(body.samples) ? body.samples.slice(0, 60) : [];
        let last = null;
        for (const sample of samples) {
          last = callTelemetry.addSample(callId, sample) || last;
        }
        for (const event of Array.isArray(body.events) ? body.events.slice(0, 8) : []) {
          const name = typeof event === 'string' ? event : event?.name;
          const atMs = typeof event === 'object' && event ? event.atMs : undefined;
          callTelemetry.markEvent(callId, name, atMs);
        }
        return sendJson(res, 200, {
          accepted: true,
          enabled: true,
          callId,
          snapshot: callTelemetry.snapshot(callId),
          quality: last
        });
      }

      const acceptMatch = pathname.match(/^\/api\/calls\/([^/]+)\/accept$/);
      if (method === 'POST' && acceptMatch) {
        const result = callEngine.acceptCall({
          callId: acceptMatch[1],
          calleeId: user.uid
        });
        await persistCallMutation({ calls: [result.call] });
        callTelemetry.markEvent(acceptMatch[1], 'accepted');
        billingScheduler.sync();
        return sendJson(res, 200, result);
      }

      const rejectMatch = pathname.match(/^\/api\/calls\/([^/]+)\/reject$/);
      if (method === 'POST' && rejectMatch) {
        const body = await readJsonBody(req);
        ringRetry.stop(rejectMatch[1]);
        const result = await callEngine.rejectCall({
          callId: rejectMatch[1],
          actorId: user.uid,
          reason: body.reason || 'DECLINED'
        });
        await persistCallMutation({ calls: [result.call] });
        callTelemetry.finishCall(rejectMatch[1], {
          status: result.call?.status,
          reason: result.call?.failureReason || 'CALLEE_DECLINED',
          endedAtMs: result.call?.endedAt
        });
        await push.notifyCallEnded({ call: result.call, actorId: user.uid, reason: body.reason || 'DECLINED' }).catch(() => {});
        return sendJson(res, 200, result);
      }

      const connMatch = pathname.match(/^\/api\/calls\/([^/]+)\/connection-state$/);
      if (method === 'POST' && connMatch) {
        const body = await readJsonBody(req);
        const result = callEngine.reportConnectionState({
          callId: connMatch[1],
          actorId: user.uid,
          state: body.state
        });
        await persistCallMutation({ calls: [result] });
        if (String(body.state || '').toUpperCase() === 'CONNECTED') {
          callTelemetry.markEvent(connMatch[1], 'joined');
        }
        return sendJson(res, 200, { call: result });
      }

      const heartbeatMatch = pathname.match(/^\/api\/calls\/([^/]+)\/heartbeat$/);
      if (method === 'POST' && heartbeatMatch) {
        const callId = heartbeatMatch[1];
        const call = callEngine.calls.get(callId);
        if (!call) {
          throw new CallEngineError('CALL_NOT_FOUND', 'المكالمة غير موجودة', 404);
        }
        if (String(user.uid) !== call.callerId && String(user.uid) !== call.calleeId) {
          throw new CallEngineError('FORBIDDEN_PARTICIPANT', 'مشارك غير مصرح له', 403);
        }
        // The heartbeat is the server's own evidence that this participant is still there: the
        // route is authenticated and the uid is checked against the call above. Recording it here
        // is what lets a reconnect be billed up to the last thing the server saw instead of up to
        // whatever the client claims.
        callEngine.noteServerObservation({ callId, uid: user.uid, source: 'heartbeat' });
        callStateSweeper.heartbeat(callId, {
          uid: user.uid,
          lastFailure: req.headers['x-huh-heartbeat-last-failure'],
          failures: req.headers['x-huh-heartbeat-failures']
        });
        return sendJson(res, 200, { ok: true, callId });
      }

      // Chat media. The message document keeps the object path; the bytes come straight from
      // Storage through a short-lived URL minted here, after the same membership check the
      // storage rules make. A download URL in the document was a bearer token that outlived
      // the chat and could not be taken back.
      if (method === 'POST' && pathname === '/api/chat/media-url') {
        const body = await readJsonBody(req);
        const resolved = await resolveChatMediaUrl({
          adminBridge,
          uid: user.uid,
          chatId: body.chatId,
          messageId: body.messageId,
          ttlSeconds: CHAT_MEDIA_TTL_SECONDS,
          // The block relationship is the app's own, read from the ledger the block routes write.
          isBlocked: (a, b) => activeLedger.hasBlockBetween({ a, b })
        });
        if (!resolved.ok) {
          // Loud on purpose: every refusal here is either an attack or a broken client, and
          // neither is diagnosable from a bare status code.
          logger.warn('chat_media_url_refused', {
            uid: String(user.uid),
            chatId: String(body.chatId || '').slice(0, 128),
            messageId: String(body.messageId || '').slice(0, 128),
            code: resolved.code,
            detail: resolved.detail || null
          });
          return sendJson(res, resolved.status, { error: resolved.code });
        }
        return sendJson(res, 200, {
          url: resolved.url,
          expiresAt: new Date(resolved.expiresAtMs).toISOString(),
          expiresInSeconds: resolved.ttlSeconds
        });
      }

      // A seller's paid upload is scored before it can be sold. The clearance document this writes
      // is what POST /api/paid-media/unlock requires while chat media moderation is on; with the
      // flag off nothing reads it, and the unlock path is exactly what it was before.
      if (method === 'POST' && pathname === '/api/chat/media-verify') {
        assertFeatureEnabled(featureFlags.chatMediaModerationEnabled, 'CHAT_MEDIA_MODERATION_ENABLED', 'فحص صور المحادثة');
        const body = await readJsonBody(req);
        const chatId = String(body.chatId || '').trim();
        const messageId = String(body.messageId || '').trim();
        if (!chatId || !messageId || chatId.includes('/') || messageId.includes('/')) {
          return sendJson(res, 400, { error: 'INVALID_REQUEST', message: 'معرّف المحادثة والرسالة مطلوبان' });
        }
        const protectedRes = await adminBridge.getDocument({ path: `private_chats/${chatId}/protected/${messageId}` });
        if (!protectedRes || !protectedRes.exists) {
          return sendJson(res, 404, { error: 'MEDIA_NOT_FOUND', message: 'المحتوى المدفوع غير موجود' });
        }
        const protectedFields = protectedRes.fields || {};
        const sellerUid = String(protectedFields.senderId || '');
        // Only the seller may ask for their own upload to be scored, and only in their own chat.
        const expectedChatId = [String(user.uid), String(protectedFields.recipientId || '')].sort().join('_');
        if (!sellerUid || sellerUid !== String(user.uid) || chatId !== expectedChatId) {
          return sendJson(res, 403, { error: 'NOT_THE_SELLER', message: 'هذا المحتوى ليس لك' });
        }
        const bucket = typeof adminBridge.getStorageBucket === 'function' ? adminBridge.getStorageBucket() : '';
        const signer = typeof adminBridge.getStorageSigner === 'function' ? adminBridge.getStorageSigner() : null;
        const verdict = await verifyChatMediaUpload({
          modService,
          ledger: activeLedger,
          adminBridge,
          fetchImpl,
          chatId,
          messageId,
          fields: protectedFields,
          bucket,
          signer,
          sellerUid
        });
        if (!verdict.cleared) {
          logger.warn('chat_media_upload_refused', {
            uid: String(user.uid),
            chatId,
            messageId,
            code: verdict.code || null,
            verdict: verdict.verdict || null
          });
          const code = verdict.code || 'CHAT_MEDIA_MODERATION_BLOCKED';
          return sendJson(res, verdict.status || 403, {
            error: code,
            message: CHAT_MEDIA_REFUSAL_MESSAGES[code] || null,
            verdict: verdict.verdict || null
          });
        }
        return sendJson(res, 200, { cleared: true, verdict: verdict.verdict });
      }

      const reconnMatch = pathname.match(/^\/api\/calls\/([^/]+)\/reconnect-token$/);
      if (method === 'POST' && reconnMatch) {
        const result = callEngine.issueReconnectToken({
          callId: reconnMatch[1],
          requesterId: user.uid
        });
        return sendJson(res, 200, result);
      }

      const endMatch = pathname.match(/^\/api\/calls\/([^/]+)\/end$/);
      if (method === 'POST' && endMatch) {
        const body = await readJsonBody(req);
        // The status the caller names is what the call log and the telemetry record as the outcome,
        // so an unknown one is refused before anything moves - the ring retry is stopped below.
        const requestedFinalStatus = body.finalStatus ? String(body.finalStatus) : null;
        if (requestedFinalStatus !== null && !CLIENT_END_STATUSES.has(requestedFinalStatus)) {
          return sendJson(res, 400, { error: 'INVALID_FINAL_STATUS', message: 'حالة الإنهاء غير معروفة' });
        }
        ringRetry.stop(endMatch[1]);
        const result = await callEngine.endCall({
          callId: endMatch[1],
          actorId: user.uid,
          finalStatus: requestedFinalStatus,
          reason: body.reason || null
        });
        await persistCallMutation({ calls: [result.call] });
        callTelemetry.finishCall(endMatch[1], {
          status: result.call?.status,
          reason: result.call?.failureReason || null,
          endedAtMs: result.call?.endedAt
        });
        await push.notifyCallEnded({
          call: result.call,
          actorId: user.uid,
          reason: body.reason || result.call?.failureReason || 'ENDED'
        }).catch(() => {});
        return sendJson(res, 200, result);
      }

      // ==========================================================
      // Push notification fan-out for private chat messages
      // (the client writes the message to Firestore, then asks the server
      // to notify the recipient so the app can stay closed).
      // ==========================================================
      if (method === 'POST' && pathname === '/api/push/chat-notify') {
        const body = await readJsonBody(req);
        const recipientUid = String(body.recipientUid || '').trim();
        if (!recipientUid || recipientUid === user.uid) {
          return sendJson(res, 400, {
            error: 'INVALID_RECIPIENT',
            message: 'معرّف المستقبل غير صالح'
          });
        }
        // The chat id is the two uids sorted, exactly as the client derives it,
        // so one user cannot ask the server to notify an unrelated account.
        const expectedChatId = [String(user.uid), recipientUid].sort().join('_');
        const chatId = String(body.chatId || expectedChatId).trim();
        if (chatId !== expectedChatId) {
          return sendJson(res, 400, {
            error: 'CHAT_ID_MISMATCH',
            message: 'معرّف المحادثة لا يطابق طرفي المحادثة'
          });
        }
        // A push must not reach someone who blocked you. The call path already reads the block list
        // in both directions and refuses with CALL_BLOCKED, and matchmaking and streams honour blocks
        // the same way; this was the one path that skipped it, so a blocked person could still put
        // text on the blocker's phone. One answer for both directions, so neither side learns who
        // blocked whom.
        const [myBlocks, theirBlocks] = await Promise.all([
          activeLedger.getBlockedUsers(user.uid),
          activeLedger.getBlockedUsers(recipientUid)
        ]);
        if (myBlocks.includes(recipientUid) || theirBlocks.includes(user.uid)) {
          return sendJson(res, 403, {
            error: 'CHAT_BLOCKED',
            message: 'لا يمكن إرسال إشعار لهذا الحساب'
          });
        }
        // The notification is about a message that exists and that this sender wrote, and its text
        // comes from the stored document rather than from this request. Otherwise any signed-in
        // account can put words of its choosing on any other account's phone without ever writing to
        // a chat - "your account is suspended, tap here" is exactly that.
        //
        // The shipping client sends recipientUid, chatId and text and no message id, so requiring one
        // turned every chat notification in the field into a silent 400. A missing id is therefore
        // resolved to the sender's own newest message in this chat, which keeps the same guarantee:
        // the text still comes from a stored document the sender wrote. Two limits keep that from
        // becoming a replay: the sender must have a message in this chat at all, and that message
        // must be recent, so an old one cannot be re-pushed as a stream of notifications.
        // One recency window for both branches. It used to guard only the id-less fallback, so a
        // client that always sends a message id skipped it and could re-push an old message.
        const CHAT_NOTIFY_RECENCY_WINDOW_MS = 2 * 60 * 1000;
        // How far a sender's clock may run ahead before its timestamp stops being credible. The client
        // stamps the message with its own device clock, and a single minute of tolerance refused every
        // notification from a phone a minute or two fast, which reads in the field as notifications
        // being broken. Five minutes covers ordinary skew; past that the timestamp is a replay being
        // staged, and it stays refused.
        const CHAT_NOTIFY_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;
        const nowMs = Date.now();
        const isStale = (sentAtMs) => !(sentAtMs > 0) || nowMs - sentAtMs > CHAT_NOTIFY_RECENCY_WINDOW_MS || sentAtMs - nowMs > CHAT_NOTIFY_FUTURE_TOLERANCE_MS;
        const messageId = String(body.messageId || '').trim();
        let storedMessage = null;
        if (messageId) {
          storedMessage = await adminBridge.getDocument({
            path: `private_chats/${chatId}/messages/${messageId}`
          });
          if (!storedMessage || storedMessage.exists === false) {
            return sendJson(res, 404, {
              error: 'MESSAGE_NOT_FOUND',
              message: 'الرسالة غير موجودة'
            });
          }

        } else {
          // A failed lookup is not an empty chat. Firestore answers FAILED_PRECONDITION when the
          // composite index this query needs is missing, and folding that into "not found" made a
          // missing index look like "this sender has no message": every old build lost its
          // notifications silently and the log said nothing.
          let recent = null;
          try {
            recent = await adminBridge.queryRecentChatMessages({ chatId, senderUid: user.uid, limit: 1 });
          } catch (err) {
            logger.error('chat_notify_message_lookup_failed', {
              uid: user.uid,
              chatId,
              reason: String(err?.message || err).slice(0, 300)
            });
            return sendJson(res, 503, {
              error: 'CHAT_LOOKUP_UNAVAILABLE',
              message: 'تعذر التحقق من الرسالة الآن، حاول مرة أخرى'
            });
          }
          const candidate = recent && Array.isArray(recent.documents) ? recent.documents[0] : null;
          if (!candidate) {
            return sendJson(res, 404, {
              error: 'MESSAGE_NOT_FOUND',
              message: 'لا توجد رسالة حديثة لهذا المرسل في هذه المحادثة'
            });
          }
          if (isStale(Number(candidate.fields?.timestamp || 0))) {
            return sendJson(res, 409, {
              error: 'MESSAGE_TOO_OLD',
              message: 'آخر رسالة في هذه المحادثة ليست حديثة'
            });
          }
          storedMessage = candidate;
        }
        if (String(storedMessage.fields?.senderId || '') !== String(user.uid)) {
          return sendJson(res, 403, {
            error: 'NOT_MESSAGE_SENDER',
            message: 'لا يمكن إرسال إشعار عن رسالة ليست لك'
          });
        }
        // The same recency window the fallback branch enforces, now on both branches: an old stored
        // message cannot be re-pushed as a stream of notifications just because the client knows its
        // id. It runs after the sender check, so a message that is not yours is still a plain 403.
        if (isStale(Number(storedMessage.fields?.timestamp || 0))) {
          return sendJson(res, 409, {
            error: 'MESSAGE_TOO_OLD',
            message: 'الرسالة قديمة ولا يمكن إرسال إشعار عنها'
          });
        }
        // One notification per stored message, whatever the client sends at it. Idempotent on
        // purpose: a repeat is not an error, it just does not ring the phone again.
        const notifyKey = `chat_notify:${chatId}:${messageId || String(storedMessage.id || storedMessage.name || '') || String(storedMessage.fields?.timestamp || '')}`;
        if (!chatNotifyDedupe.check(notifyKey).allowed) {
          return sendJson(res, 200, { notified: false, reason: 'DUPLICATE_NOTIFICATION' });
        }
        const result = await push.notifyChatMessage({
          senderUid: user.uid,
          senderName: user.name || '',
          recipientUid,
          // The stored text, so the notification cannot say anything the chat does not say.
          text: storedMessage.fields?.text || '',
          chatId
        });
        return sendJson(res, 200, {
          notified: Boolean(result?.sent),
          reason: result?.reason || null
        });
      }

      // ==========================================================
      // Admin Governance, 4-Role RBAC, Reviews & Monitoring (/api/admin/*)
      // ==========================================================
      if (pathname.startsWith('/api/admin/')) {
        if (!effectiveUser.isAdmin || effectiveUser.adminRole === 'NONE') {
          return sendJson(res, 403, { error: 'FORBIDDEN_ADMIN', message: 'صلاحية الإدارة مطلوبة' });
        }
        if (await handleAdminPermissionRoutes({ req, res, method, pathname, effectiveUser, ledger: activeLedger, sendJson, readJsonBody, env })) return;
        if (method === 'GET' && pathname === '/api/admin/live-hosts') {
          // The picker shows who is live and how many are watching, so it takes the stream-action
          // permission rather than the bare admin gate: an agency manager is a customer-side
          // role and has no business reading platform-wide viewership.
          assertFeatureEnabled(featureFlags.adminLiveHostPickerEnabled, 'ADMIN_LIVE_HOST_PICKER_ENABLED', 'اختيار مضيف مباشر');
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.STREAM_TERMINATE);
          const limit = adminLiveHostsLimit(parsedUrl.searchParams.get('limit'));
          return sendJson(res, 200, listAdminLiveHosts(realtimeEngine, { limit }));
        }

        if (method === 'GET' && pathname === '/api/admin/call-telemetry/summary') {
          // The outer /api/admin/ gate only asks "is any kind of admin". Call quality is
          // operational data, so it takes the permission the rest of the call surface takes -
          // without it an agency manager, who is a customer-side role, could read platform-wide
          // telemetry that no other route gives them.
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.CALLS_READ);
          const url = new URL(req.url, 'http://localhost');
          const hours = Number(url.searchParams.get('hours') || 24);
          return sendJson(res, 200, callTelemetry.summary({ hours }));
        }

        if (method === 'GET' && pathname === '/api/admin/age-verifications') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.AGE_REVIEWS);
          const status = parsedUrl.searchParams.get('status') || 'PENDING_REVIEW';
          const page = parseAdminPage(parsedUrl.searchParams);
          const submissions = await activeLedger.listAgeVerifications(status, page);
          return sendJson(res, 200, {
            submissions,
            nextCursor: nextAdminCursor(submissions, { limit: page.limit, tsOf: (r) => r.submittedAtMs, idOf: (r) => r.uid })
          });
        }

        const ageReviewMatch = pathname.match(/^\/api\/admin\/age-verifications\/([^/]+)\/review$/);
        if (method === 'POST' && ageReviewMatch) {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.AGE_REVIEWS);
          const body = await readJsonBody(req);
          const targetUid = decodeURIComponent(ageReviewMatch[1]);
          const result = await activeLedger.reviewAgeVerification({
            reviewerUid: user.uid,
            targetUid,
            decision: body.decision,
            reason: body.reason || null
          });
          const claimsSync = await applyClaimsWrite(targetUid, {
            ageVerified: Boolean(result?.user?.ageVerified)
          });
          return sendJson(res, 200, { ...result, claimsSync });
        }

        if (method === 'GET' && pathname === '/api/admin/payouts') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.PAYOUTS_REVIEW);
          assertFeatureEnabled(featureFlags.payoutsEnabled, 'PAYOUTS_ENABLED', 'مراجعة السحوبات');
          const status = parsedUrl.searchParams.get('status') || null;
          const page = parseAdminPage(parsedUrl.searchParams);
          const payouts = await activeLedger.listPayoutRequests({ uid: user.uid, isAdmin: true, status, ...page });
          return sendJson(res, 200, {
            payouts,
            nextCursor: nextAdminCursor(payouts, { limit: page.limit, tsOf: (r) => r.createdAtMs, idOf: (r) => r.id })
          });
        }

        // The full bank account number on one payout request. Finance only (the super admin is
        // deliberately excluded by the permission matrix), and only after a fresh sign-in: the
        // session token is not enough, the operator has to prove it is them again for this request.
        const revealIbanMatch = pathname.match(/^\/api\/admin\/payouts\/([^/]+)\/reveal-iban$/);
        if (method === 'POST' && revealIbanMatch) {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.PAYOUTS_IBAN_REVEAL);
          assertFeatureEnabled(featureFlags.payoutsEnabled, 'PAYOUTS_ENABLED', 'مراجعة السحوبات');
          const requestId = decodeURIComponent(revealIbanMatch[1]);
          const reauthToken = String(req.headers['x-reauth-token'] || '').trim();
          const reauthMaxAgeMs = (Number(env.ADMIN_REAUTH_MAX_AGE_SECONDS) || 300) * 1000;
          let reauthUser = null;
          if (reauthToken) {
            try {
              reauthUser = await authenticateRequest({ headers: { authorization: `Bearer ${reauthToken}` } }, env, tokenVerifier);
            } catch {
              reauthUser = null;
            }
          }
          const authenticatedAtMs = Number(reauthUser?.authenticatedAtMs || 0);
          if (!reauthUser || reauthUser.uid !== user.uid || !authenticatedAtMs || Date.now() - authenticatedAtMs > reauthMaxAgeMs) {
            throw new CallEngineError(
              'REAUTH_REQUIRED',
              'لازم تعيد تسجيل الدخول بنفسك قبل كشف رقم الحساب الكامل.',
              403,
              { reauthMaxAgeSeconds: Math.floor(reauthMaxAgeMs / 1000) }
            );
          }
          const revealed = await activeLedger.revealPayoutIban({ reviewerUid: user.uid, requestId });
          metrics.inc('payout_iban_revealed_total');
          // Security trail without the value: the audit row and this line never carry the account
          // number, only who looked and which request.
          logger.warn('security_event', {
            event: 'PAYOUT_IBAN_REVEALED',
            actorUid: user.uid,
            requestId: revealed.requestId,
            targetUid: revealed.uid
          });
          res.setHeader('Cache-Control', 'no-store');
          return sendJson(res, 200, {
            requestId: revealed.requestId,
            uid: revealed.uid,
            iban: revealed.iban,
            ibanMasked: revealed.ibanMasked,
            revealedAtMs: revealed.revealedAtMs
          });
        }

        if (method === 'GET' && pathname === '/api/admin/payments-alerts') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.PAYOUTS_REVIEW);
          const cfg = resolveMonitorConfig(env);
          const entries = await activeLedger.listLedgerEntriesSince({
            sinceMs: Date.now() - cfg.windowHours * 3_600_000,
            entryTypes: MONITORED_ENTRY_TYPES
          });
          return sendJson(res, 200, analyzeLedgerForAbuse(entries, cfg));
        }

        const payoutReviewMatch = pathname.match(/^\/api\/admin\/payouts\/([^/]+)\/review$/);
        if (method === 'POST' && payoutReviewMatch) {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.PAYOUTS_REVIEW);
          assertFeatureEnabled(featureFlags.payoutsEnabled, 'PAYOUTS_ENABLED', 'مراجعة السحوبات');
          const body = await readJsonBody(req);
          const result = await activeLedger.reviewPayoutRequest({
            reviewerUid: user.uid,
            requestId: decodeURIComponent(payoutReviewMatch[1]),
            decision: body.decision,
            note: body.note || null,
            paymentReference: body.paymentReference || null
          });
          return sendJson(res, 200, result);
        }

        // Where a payout can be sent. A change is an admin action and not a request field: it needs
        // the payout-review permission, a reason that is stored, and it leaves a row naming the
        // actor, the account and both destinations in masked form. A payout request that names a
        // different destination is refused, so the only way to move the money elsewhere is here.
        const payoutDestinationMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/payout-destination$/);
        if (method === 'POST' && payoutDestinationMatch) {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.PAYOUTS_REVIEW);
          // The same switch every other payout route answers to. Without it a PAYOUTS_REVIEW
          // operator could store an account number for an account while withdrawals are off: a
          // bank detail held for a feature that cannot run, which is the one thing the privacy
          // policy now promises does not happen. The permission stays on top of the flag.
          assertFeatureEnabled(featureFlags.payoutsEnabled, 'PAYOUTS_ENABLED', 'مراجعة السحوبات');
          const body = await readJsonBody(req);
          const result = await activeLedger.setConfirmedPayoutDestination({
            actorUid: user.uid,
            uid: decodeURIComponent(payoutDestinationMatch[1]),
            bankAccountHolder: body.bankAccountHolder,
            bankName: body.bankName,
            ibanOrAccount: body.ibanOrAccount,
            reason: body.reason
          });
          logger.warn('security_event', {
            event: 'ADMIN_PAYOUT_DESTINATION_CHANGED',
            actorUid: user.uid,
            targetUid: result.uid
          });
          return sendJson(res, 200, result);
        }

        // The send-coins switch, per account. It is an authorisation control, so it is its own
        // permission and not a payout one: an operator who may review a withdrawal is not thereby
        // allowed to open a second way for an account to turn earnings into money.
        const coinTransferSwitchMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/coin-transfer$/);
        if (method === 'POST' && coinTransferSwitchMatch) {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.COIN_TRANSFER_ADMIN);
          const body = await readJsonBody(req);
          const result = await activeLedger.setCoinTransferSwitch({
            actorUid: user.uid,
            uid: decodeURIComponent(coinTransferSwitchMatch[1]),
            enabled: body.enabled === true,
            reason: body.reason || null
          });
          logger.warn('security_event', {
            event: result.enabled ? 'COIN_TRANSFER_ENABLED' : 'COIN_TRANSFER_DISABLED',
            actorUid: user.uid,
            targetUid: result.uid
          });
          return sendJson(res, 200, result);
        }

        // The platform paying an agent for work: streams, activities, invitations, other tasks.
        // A mint with a reason code, not a transfer between two accounts, so the coins have a
        // provenance and the reconcile's supply arithmetic expects exactly this many new ones.
        const agentRewardMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/rewards$/);
        if (method === 'POST' && agentRewardMatch) {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.AGENT_REWARDS_ADMIN);
          assertFeatureEnabled(featureFlags.agentRewardsEnabled, 'AGENT_REWARDS_ENABLED', 'مكافآت الوكلاء');
          const rewardTargetUid = decodeURIComponent(agentRewardMatch[1]);
          const body = await readJsonBody(req);
          const rawKey = String(req.headers['idempotency-key'] || body.idempotencyKey || '').trim();
          if (!rawKey || rawKey.length > 128 || !/^[A-Za-z0-9_-]+$/.test(rawKey)) {
            throw new CallEngineError('IDEMPOTENCY_KEY_INVALID', 'مفتاح المكافأة مطلوب وغير صالح', 400);
          }
          const result = await activeLedger.issueAgentReward({
            actorUid: user.uid,
            uid: rewardTargetUid,
            coins: body.coins,
            giftId: body.giftId,
            giftQuantity: body.giftQuantity,
            reasonCode: body.reasonCode,
            note: body.note,
            idempotencyKey: rawKey
          });
          logger.warn('security_event', {
            event: 'AGENT_REWARD_ISSUED',
            actorUid: user.uid,
            targetUid: rewardTargetUid,
            coins: result.issuance ? result.issuance.coins : 0,
            reasonCode: result.issuance ? result.issuance.reasonCode : null
          });
          return sendJson(res, result.duplicate ? 200 : 201, result);
        }

        // How one agent is paid, recorded per agent. The money still leaves through the manual
        // payout that already exists; this is the route an operator promised this agent.
        const agentPayoutMethodMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/payout-method$/);
        if (agentPayoutMethodMatch && (method === 'GET' || method === 'POST')) {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.AGENT_REWARDS_ADMIN);
          assertFeatureEnabled(featureFlags.agentRewardsEnabled, 'AGENT_REWARDS_ENABLED', 'مكافآت الوكلاء');
          const methodTargetUid = decodeURIComponent(agentPayoutMethodMatch[1]);
          if (method === 'GET') {
            return sendJson(res, 200, {
              uid: methodTargetUid,
              payoutMethod: await activeLedger.getAgentPayoutMethod(methodTargetUid)
            });
          }
          const body = await readJsonBody(req);
          const result = await activeLedger.setAgentPayoutMethod({
            actorUid: user.uid,
            uid: methodTargetUid,
            method: body.method,
            label: body.label,
            note: body.note,
            reason: body.reason
          });
          logger.warn('security_event', {
            event: 'AGENT_PAYOUT_METHOD_SET',
            actorUid: user.uid,
            targetUid: methodTargetUid,
            method: result.method
          });
          return sendJson(res, 200, result);
        }

        // The identity line under a ban (H48). An operator acts on a uid they typed, and a uid
        // alone identifies nobody: without this, a suspension aimed at the wrong account looks
        // exactly like the right one. Read-only, five fields, no email or phone.
        //
        // USER_STATUS and nothing wider. An agency manager holds AGENCY_ROLES_WRITE and would read
        // a display name for any uid on the platform with it - the same scoped-authority-reads-
        // everything shape #462 closed. A lookup for an agency's own agents is its own route, with
        // its own ownership assertion, if it is ever wanted.
        const adminAccountLookupMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
        if (method === 'GET' && adminAccountLookupMatch) {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.USER_STATUS);
          const lookupUid = decodeURIComponent(adminAccountLookupMatch[1]);
          const account = await activeLedger.getAdminAccountSummary(lookupUid);
          if (!account) {
            throw new CallEngineError('USER_NOT_FOUND', 'لا يوجد حساب بهذا المعرّف.', 404);
          }
          // The trail the IBAN reveal leaves: who looked at which account, ids only, never the
          // fields the lookup returned.
          logger.warn('security_event', {
            event: 'ADMIN_ACCOUNT_LOOKUP',
            actorUid: user.uid,
            targetUid: account.uid
          });
          res.setHeader('Cache-Control', 'no-store');
          return sendJson(res, 200, { account });
        }

        const roleMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/roles$/);
        if (method === 'POST' && roleMatch) {
          const body = await readJsonBody(req);
          // A host's rate is the platform's term with that host, and nobody re-prices their own
          // contract. An agent's rate is the agency's bookkeeping - the role matrix gives
          // AGENCY_MANAGER that much, and an agency has to be able to price its own agents - so
          // only the host rate and a self-edit take the higher permission.
          const isEditingCommission = body.hostCommissionPercent !== undefined || body.agentCommissionPercent !== undefined
            || body.primaryCutPercent !== undefined;
          const editingOwnRate = isEditingCommission && String(roleMatch[1]) === String(effectiveUser.uid);
          const isEditingAdminPrivilege = body.isAdmin !== undefined || body.adminRole !== undefined
            || body.hostCommissionPercent !== undefined || editingOwnRate;
          // A role edit is the only edit that can change what the token's role claim says, so it is
          // the only one that has to invalidate a token already minted. A commission edit rewrites
          // the same claim with the same value and stamps nothing.
          const isEditingRole = body.isAdmin !== undefined || body.adminRole !== undefined;
          assertAdminPermission(
            effectiveUser,
            isEditingAdminPrivilege ? ADMIN_PERMISSIONS.ADMIN_ROLES_WRITE : ADMIN_PERMISSIONS.AGENCY_ROLES_WRITE
          );
          const targetUid = decodeURIComponent(roleMatch[1]);
          const updatedUser = await activeLedger.adminSetUserRolesAndCommission({
            reviewerUid: user.uid,
            reviewerAdminRole: effectiveUser.adminRole,
            targetUid,
            isAgent: body.isAgent,
            isHost: body.isHost,
            isAdmin: body.isAdmin,
            adminRole: body.adminRole,
            agentCommissionPercent: body.agentCommissionPercent,
            hostCommissionPercent: body.hostCommissionPercent,
            primaryCutPercent: body.primaryCutPercent,
            agencyName: body.agencyName
          });
          // A role change must not wait out the gate cache: the new role applies on the next request.
          accountGate.invalidate(targetUid);
          let claimsSync = null;
          let staffAuthorityStamp = null;
          if (isEditingAdminPrivilege) {
            // One instant for both halves: the claim carries it on the next token, the stamp is the
            // current answer the rules compare that claim against.
            const roleChangedAtMs = Date.now();
            claimsSync = await applyClaimsWrite(targetUid, {
              adminRole: updatedUser.adminRole,
              ...(isEditingRole ? { adminRoleChangedAtMs: roleChangedAtMs } : {})
            });
            // The claim above fixes the next token; this stamp fixes the one already in the caller's
            // pocket, whose copy of the change time is older than the stamp.
            staffAuthorityStamp = isEditingRole ? await stampStaffRoleChange(targetUid, updatedUser.adminRole, roleChangedAtMs) : null;
            await adminBridge.disableAndRevokeUser({
              uid: targetUid,
              disabled: updatedUser.status !== 'ACTIVE',
              revokeTokens: true
            }).catch(() => {});
          }
          return sendJson(res, 200, { user: updatedUser, claimsSync, staffAuthorityStamp });
        }

        const userStatusMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/status$/);
        if (method === 'POST' && userStatusMatch) {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.USER_STATUS);
          const body = await readJsonBody(req);
          const targetUid = decodeURIComponent(userStatusMatch[1]);
          const result = await activeLedger.setUserStatus({
            reviewerUid: user.uid,
            targetUid,
            status: body.status,
            reason: body.reason || ''
          });
          // The ban has to bite on the target's next request: drop the cached gate state.
          accountGate.invalidate(targetUid);
          let terminatedSessions = null;
          if (result.user.status !== 'ACTIVE') {
            terminatedSessions = await terminateAllUserRealtimeSessions({
              uid: targetUid,
              activeLedger,
              reason: `ADMIN_STATUS_${result.user.status}`,
              // The admin whose request suspended the account: the row says a person did this.
              actorUid: user.uid
            });
          }
          const claimsSync = await applyClaimsWrite(targetUid, {
            status: result.user.status,
            banned: result.user.status === 'BANNED'
          });
          await adminBridge.disableAndRevokeUser({
            uid: targetUid,
            disabled: result.user.status !== 'ACTIVE',
            revokeTokens: true
          }).catch(() => {});
          return sendJson(res, 200, { ...result, terminatedSessions, claimsSync });
        }

        if (method === 'GET' && pathname === '/api/admin/host-applications') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.HOST_APPLICATIONS);
          const status = parsedUrl.searchParams.get('status') || 'PENDING';
          const page = parseAdminPage(parsedUrl.searchParams);
          const applications = await activeLedger.listHostApplications(status, page);
          return sendJson(res, 200, {
            applications,
            nextCursor: nextAdminCursor(applications, { limit: page.limit, tsOf: (r) => r.updatedAtMs || 0, idOf: (r) => r.uid })
          });
        }

        const hostAppReviewMatch = pathname.match(/^\/api\/admin\/host-applications\/([^/]+)\/review$/);
        if (method === 'POST' && hostAppReviewMatch) {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.HOST_APPLICATIONS);
          const body = await readJsonBody(req);
          const result = await activeLedger.reviewHostApplication({
            reviewerUid: user.uid,
            targetUid: decodeURIComponent(hostAppReviewMatch[1]),
            decision: body.decision,
            hostCommissionPercent: body.hostCommissionPercent ?? null,
            reason: body.reason || null
          });
          return sendJson(res, 200, result);
        }

        // H141: the ledger's own conservation verifier, on demand. It was a library called only
        // from tests, so drift in production was invisible until a user complained.
        if (method === 'GET' && pathname === '/api/admin/ledger/reconcile') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.AUDIT_LOGS_READ);
          // P5-05: streamed, and an incomplete pass is not a pass. A statement timeout or a lost
          // connection used to leave a 200 with no discrepancies on screen, which reads exactly like
          // a clean ledger. It answers 503 with the reason instead.
          const report = await reconcileLedgerFrom(activeLedger, {
            batchSize: Number(env.LEDGER_RECONCILE_BATCH_SIZE || 500)
          });
          if (!report.complete) {
            metrics.inc('ledger_reconciliation_incomplete_total');
            logger.error('ledger_reconciliation_incomplete', { error: report.error || 'UNKNOWN' });
            return sendJson(res, 503, {
              error: 'LEDGER_RECONCILE_INCOMPLETE',
              message: 'تعذر إكمال مطابقة السجل المالي. هذه ليست نتيجة نظيفة، أعد المحاولة.',
              detail: report.error || null
            });
          }
          if (!report.ok) {
            metrics.inc('ledger_reconciliation_drift_total');
            logger.error('ledger_reconciliation_drift', {
              discrepancyCount: report.discrepancyCount,
              first: report.discrepancies[0] || null
            });
          }
          return sendJson(res, 200, report);
        }

        if (method === 'GET' && pathname === '/api/admin/content-purge/needs-human') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.CONTENT_PURGE_READ);
          if (typeof adminBridge?.listDocuments !== 'function') {
            throw new CallEngineError('PURGE_QUEUE_UNAVAILABLE', 'قائمة المحتوى غير متاحة في هذه النسخة', 503);
          }
          const listed = await adminBridge.listDocuments({
            collectionId: 'content_purge_queue',
            fieldPaths: ['uid', 'kind', 'status', 'attempts', 'lastError', 'updatedAt', 'firstAttemptAt', 'lastAttemptAt'],
            pageSize: 300,
            // The page the previous answer's nextPageToken named. Without it a queue over one page
            // answered the first page and a token nobody could send back.
            pageToken: parsedUrl.searchParams.get('pageToken') || null
          });
          const toMs = (value) => {
            const parsed = Date.parse(String(value || ''));
            return Number.isFinite(parsed) ? parsed : null;
          };
          // Only the parked rows: a PENDING row is still being worked, and listing it here would make
          // the queue look longer than the work a person has to do.
          const rows = (Array.isArray(listed.documents) ? listed.documents : [])
            .filter((doc) => String(doc?.fields?.status || '') === 'NEEDS_HUMAN')
            .map((doc) => ({
              path: doc.path,
              uid: doc.fields.uid || null,
              kind: doc.fields.kind || null,
              attempts: Number(doc.fields.attempts || 0),
              // A row parked before this field existed falls back to when it was queued: a named
              // approximation beats a blank column, and new rows carry the real first attempt.
              firstAttemptAtMs: toMs(doc.fields.firstAttemptAt ?? doc.fields.updatedAt),
              lastAttemptAtMs: toMs(doc.fields.lastAttemptAt),
              lastError: doc.fields.lastError || null
            }));
          return sendJson(res, 200, { rows, count: rows.length, nextPageToken: listed.nextPageToken || null });
        }

        const purgeRequeueMatch = method === 'POST'
          ? pathname.match(/^\/api\/admin\/content-purge\/needs-human\/([^/]+)\/requeue$/)
          : null;
        if (purgeRequeueMatch) {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.CONTENT_PURGE_REQUEUE);
          if (typeof adminBridge?.getDocument !== 'function' || typeof adminBridge?.setDocument !== 'function') {
            throw new CallEngineError('PURGE_QUEUE_UNAVAILABLE', 'قائمة المحتوى غير متاحة في هذه النسخة', 503);
          }
          let rowId;
          try {
            rowId = decodeURIComponent(purgeRequeueMatch[1]);
          } catch {
            rowId = '';
          }
          // Checked before the id is a path: the id is a URL segment, and `../users/x` decodes into a
          // document in another collection. Only an id purgeQueueId can produce goes past here.
          if (!isPurgeQueueId(rowId)) {
            throw new CallEngineError('PURGE_ROW_ID_INVALID', 'معرّف الصف غير صالح', 400);
          }
          const rowPath = `content_purge_queue/${rowId}`;
          const current = await adminBridge.getDocument({ path: rowPath });
          if (!current?.exists) {
            throw new CallEngineError('PURGE_ROW_NOT_FOUND', 'هذا الصف غير موجود', 404);
          }
          const currentStatus = String(current.fields?.status || '');
          // Only a parked row goes back. Requeueing a PENDING row would reset an attempt budget that is
          // still being spent, and requeueing a finished one would resurrect work already done.
          if (currentStatus !== 'NEEDS_HUMAN') {
            throw new CallEngineError('PURGE_ROW_NOT_PARKED', 'هذا الصف ليس موقوفاً للمراجعة', 409);
          }
          // Without the version that was read there is no way to make the write conditional, and an
          // unconditional write is the race this route is being fixed for.
          if (!current.updateTime) {
            throw new CallEngineError('PURGE_QUEUE_UNAVAILABLE', 'قائمة المحتوى غير متاحة في هذه النسخة', 503);
          }
          const written = await adminBridge.setDocument({
            path: rowPath,
            merge: true,
            fields: { status: 'PENDING', attempts: 0, requeuedAt: new Date().toISOString() },
            precondition: { updateTime: current.updateTime }
          });
          // Two requeues of one park both pass the read above. Only the write that still matches the
          // version it read lands; the other is told so, instead of getting a second 200 and a second
          // audit row for one requeue.
          if (written?.conflict) {
            throw new CallEngineError('PURGE_ROW_CHANGED', 'تغيّر هذا الصف أثناء المعالجة ولم يُعاد وضعه في الطابور', 409);
          }
          try {
            await activeLedger.recordAuthAudit({
              actorUid: effectiveUser.uid,
              action: 'CONTENT_PURGE_ROW_REQUEUED',
              details: {
                path: rowPath,
                previousAttempts: Number(current.fields?.attempts || 0),
                lastError: String(current.fields?.lastError || '').slice(0, 200) || null,
                clientIp: req.socket?.remoteAddress || null
              }
            });
          } catch (auditError) {
            // The audit store is not the row store, so the two cannot share a transaction. A requeue
            // nobody is on record for is the thing to avoid, so the row is put back parked. The
            // put-back names the version the requeue write produced: the row is PENDING by now and the
            // purge worker may already have taken it, and an unconditional put-back would overwrite
            // whatever it did, including a row it finished.
            let restored = false;
            let restoreConflict = false;
            if (written?.updateTime) {
              try {
                const back = await adminBridge.setDocument({
                  path: rowPath,
                  merge: true,
                  fields: {
                    status: 'NEEDS_HUMAN',
                    attempts: Number(current.fields?.attempts || 0),
                    // The requeue stamped this; leaving it would say the row was requeued when it was not.
                    requeuedAt: current.fields?.requeuedAt ?? null
                  },
                  precondition: { updateTime: written.updateTime }
                });
                restoreConflict = Boolean(back?.conflict);
                restored = !restoreConflict;
              } catch (restoreError) {
                console.error('[content-purge] requeue audit failed and the row could not be put back', rowPath, restoreError?.message);
              }
            } else {
              console.error('[content-purge] requeue audit failed and the write returned no version to put the row back against', rowPath);
            }
            if (restoreConflict) {
              console.error('[content-purge] requeue audit failed and the row changed before it could be put back: the purge worker got there first', rowPath, auditError?.message);
              throw new CallEngineError('PURGE_REQUEUE_ROLLBACK_CONFLICT', 'تعذّر تسجيل إعادة الطابور وتغيّر الصف قبل التراجع عنها', 500);
            }
            if (restored) {
              throw new CallEngineError('PURGE_REQUEUE_AUDIT_FAILED', 'تعذّر تسجيل إعادة الطابور', 500);
            }
            // The put-back did not land either, so this requeue is real and nothing records it: the row
            // is PENDING, the operator got a 500, and a retry answers 409 because there is nothing left
            // to requeue. The row itself is the only place that truth can be read, so it is read back
            // and carried to the operator in the error. Both steps below are best-effort and neither may
            // change the answer: a failed read answers with no rowStatus, a failed write is one log line,
            // and the two writes above are not reordered to make this tidier.
            let rowStatus = null;
            try {
              const after = await adminBridge.getDocument({ path: rowPath });
              rowStatus = after?.exists ? String(after.fields?.status || '') || null : null;
            } catch (rereadError) {
              console.error('[content-purge] requeue left unrecorded and the row could not be read back', rowPath, rereadError?.message);
            }
            try {
              await activeLedger.recordAuthAudit({
                actorUid: effectiveUser.uid,
                action: 'CONTENT_PURGE_ROW_REQUEUE_UNRECORDED',
                details: { path: rowPath, rowStatus, clientIp: req.socket?.remoteAddress || null }
              });
            } catch (unrecordedAuditError) {
              console.error('[content-purge] requeue left unrecorded and the unrecorded mark could not be written', rowPath, unrecordedAuditError?.message);
            }
            throw new CallEngineError(
              'PURGE_REQUEUE_AUDIT_FAILED_NOT_RESTORED',
              'تعذّر تسجيل إعادة الطابور',
              500,
              rowStatus ? { rowStatus, requeueLanded: rowStatus === 'PENDING' } : {}
            );
          }
          return sendJson(res, 200, { ok: true, path: rowPath, status: 'PENDING', attempts: 0 });
        }

        if (method === 'GET' && pathname === '/api/admin/audit-logs') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.AUDIT_LOGS_READ);
          const logs = await activeLedger.getAuditLogs({
            actorUid: parsedUrl.searchParams.get('actorUid') || null,
            action: parsedUrl.searchParams.get('action') || null,
            targetId: parsedUrl.searchParams.get('targetId') || null,
            limit: parsedUrl.searchParams.get('limit') || 100
          });
          return sendJson(res, 200, { logs });
        }

        if (method === 'GET' && pathname === '/api/admin/economy/config') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.ECONOMY_CONFIG_READ);
          return sendJson(res, 200, await activeLedger.getEconomyConfig());
        }

        if (method === 'PUT' && pathname === '/api/admin/economy/config') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.ECONOMY_CONFIG_WRITE);
          const body = await readJsonBody(req);
          const updatedConfig = await activeLedger.updateEconomyConfig({
            reviewerUid: user.uid,
            hostCommissionPercent: body.hostCommissionPercent,
            agentCommissionPercent: body.agentCommissionPercent,
            // The settlement hold: the number this route publishes is the one the payout path
            // applies, so an operator can change it without a redeploy (H138).
            payoutHoldHours: body.payoutHoldHours,
            // The coin-transfer rate is its own setting and never the payout rate: `coinsPerUsd`
            // reads a non-positive value as unset and answers a default, so a rate that has to be
            // nullable cannot live there. `null` clears it, which closes the option until reset.
            coinTransferCoinsPerUsd: body.coinTransferCoinsPerUsd
          });
          return sendJson(res, 200, updatedConfig);
        }

        if (method === 'GET' && pathname === '/api/admin/badges/levels') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.BADGES_READ);
          return sendJson(res, 200, { levels: await activeLedger.getBadgeLevels() });
        }

        if (method === 'PUT' && pathname === '/api/admin/badges/levels') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.BADGES_WRITE);
          const body = await readJsonBody(req);
          const levels = await activeLedger.updateBadgeLevels({
            reviewerUid: user.uid,
            levels: body.levels
          });
          // Rewriting the table can demote anyone who was on it, and the level is a token claim.
          // Every affected account is rewritten now instead of keeping its old rank until its next
          // session. The list is the admin badge list, so it is capped like that list is; the
          // backfill pass covers everyone else.
          const affected = await activeLedger.listBadgeUsers({ phoneOnly: false });
          for (const badgeUser of affected) {
            await syncEntitlementClaims(badgeUser.uid, {
              badgeLevel: Number.isInteger(badgeUser.currentLevel) ? badgeUser.currentLevel : null
            });
          }
          return sendJson(res, 200, { levels });
        }

        // Gift catalog: the admin prices the gifts, the server enforces those prices.
        if (method === 'GET' && pathname === '/api/admin/gifts') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.ECONOMY_CONFIG_READ);
          return sendJson(res, 200, { gifts: await activeLedger.getGiftCatalog({ includeInactive: true }) });
        }

        if (method === 'PUT' && pathname === '/api/admin/gifts') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.ECONOMY_CONFIG_WRITE);
          const body = await readJsonBody(req);
          try {
            const gifts = await activeLedger.replaceGiftCatalog(body.gifts, { actorUid: user.uid });
            return sendJson(res, 200, { gifts });
          } catch (err) {
            // A bad catalog is the admin's input, not a server fault.
            throw new CallEngineError('INVALID_GIFT_CATALOG', `كتالوج الهدايا غير صالح: ${err?.message || 'UNKNOWN'}`, 400);
          }
        }

        if (method === 'GET' && pathname === '/api/admin/ranks/tiers') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.BADGES_READ);
          return sendJson(res, 200, { tiers: await activeLedger.getRankTiers() });
        }

        if (method === 'PUT' && pathname === '/api/admin/ranks/tiers') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.BADGES_WRITE);
          const body = await readJsonBody(req);
          try {
            const tiers = await activeLedger.setRankTiers(body.tiers, { actorUid: user.uid });
            return sendJson(res, 200, { tiers });
          } catch (err) {
            throw new CallEngineError('INVALID_RANK_TIERS', `جدول الرتب غير صالح: ${err?.message || 'UNKNOWN'}`, 400);
          }
        }

        if (method === 'GET' && pathname === '/api/admin/badges/users') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.BADGES_READ);
          const phoneOnly = (parsedUrl.searchParams.get('phoneOnly') || 'true') !== 'false';
          return sendJson(res, 200, { users: await activeLedger.listBadgeUsers({ phoneOnly }) });
        }

        if (method === 'POST' && pathname === '/api/admin/billing/process-voided-purchase') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.BILLING_VOID);
          const body = await readJsonBody(req);
          if (!body.purchaseToken) {
            throw new CallEngineError('MISSING_PURCHASE_TOKEN', 'رمز الشراء مطلوب', 400);
          }
          const result = await activeLedger.processVoidedPurchase({
            purchaseToken: body.purchaseToken,
            reason: body.reason || 'ADMIN_MANUAL_VOID',
            // The audit row names the operator, not the buyer. This is the only caller with a
            // person behind it: the Play webhook and the reconcile sweep pass nothing and stay
            // 'system'.
            actorUid: user.uid
          });
          logger.warn('security_event', {
            event: 'ADMIN_VOIDED_PURCHASE',
            actorUid: user.uid,
            targetUid: result?.uid || null,
            reason: body.reason || 'ADMIN_MANUAL_VOID'
          });
          return sendJson(res, 200, result);
        }

        if (method === 'GET' && pathname === '/api/admin/reports') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.REPORTS_MODERATION);
          const status = parsedUrl.searchParams.get('status') || 'PENDING_REVIEW';
          const page = parseAdminPage(parsedUrl.searchParams);
          const reports = await activeLedger.listModerationReports(status, page);
          return sendJson(res, 200, {
            reports,
            nextCursor: nextAdminCursor(reports, {
              limit: page.limit,
              tsOf: (r) => r.createdAtMs,
              idOf: (r) => r.id,
              tierOf: (r) => (r.lowTrust ? 0 : 1)
            })
          });
        }

        if (method === 'GET' && pathname === '/api/admin/safety-cases') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.REPORTS_MODERATION);
          const page = parseAdminPage(parsedUrl.searchParams);
          const cases = await activeLedger.listSafetyCases(page);
          return sendJson(res, 200, {
            cases,
            nextCursor: nextAdminCursor(cases, { limit: page.limit, tsOf: (r) => r.createdAtMs, idOf: (r) => r.id })
          });
        }

        const safetyStepMatch = pathname.match(/^\/api\/admin\/safety-cases\/([^/]+)\/step$/);
        if (method === 'POST' && safetyStepMatch) {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.REPORTS_MODERATION);
          const body = await readJsonBody(req);
          const updated = await activeLedger.recordSafetyCaseStep({
            reviewerUid: user.uid,
            reportId: decodeURIComponent(safetyStepMatch[1]),
            step: String(body.step || ''),
            reference: body.reference || null
          });
          return sendJson(res, 200, { case: updated });
        }

        const repResolveMatch = pathname.match(/^\/api\/admin\/reports\/([^/]+)\/resolve$/);
        if (method === 'POST' && repResolveMatch) {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.REPORTS_MODERATION);
          const body = await readJsonBody(req);
          const resolved = await activeLedger.resolveModerationReport({
            reviewerUid: user.uid,
            reportId: decodeURIComponent(repResolveMatch[1]),
            // No default: a decision the admin did not send is refused by the closed set in
            // normalizeModerationResolution rather than resolved as RESOLVED with a WARNING.
            status: body.status,
            actionTaken: body.actionTaken
          });
          // Every side effect below branches on the decision the store recorded, never on the string
          // the request sent. The store normalises the action, so a client's "ban_user" is BAN_USER
          // by the time it comes back here; branching on the body's spelling meant the ledger banned
          // the account while the token was never revoked and no claims were written.
          const actionTaken = resolved.actionTaken;
          if (resolved.chatId && resolved.messageId && actionTaken === 'REMOVE_MEDIA') {
            const removed = await takedownPaidMedia({
              adminBridge,
              fetchImpl,
              chatId: resolved.chatId,
              messageId: resolved.messageId,
              ledger: activeLedger,
              actorUid: user.uid,
              source: 'REPORT_RESOLVED_REMOVE_MEDIA',
              extraDetails: { reportId: resolved.id || null }
            });
            if (featureFlags.takedownRefundEnabled && hasAdminPermission(effectiveUser, ADMIN_PERMISSIONS.PAYOUTS_REVIEW)) {
              try {
                resolved.refund = await activeLedger.refundTakenDownPaidMedia({ messageId: resolved.messageId, sellerUid: removed.sellerUid || null, actorUid: user.uid });
              } catch (err) {
                console.error('[ayer-calls-backend] takedown refund failed', err?.code || err?.message);
                resolved.refundError = err?.code || 'REFUND_FAILED';
              }
            }
          }
          // A resolution that ends the stream has to end the room, including one this process no
          // longer tracks after a restart, and the answer says whether it did.
          const streamEnd = resolved.streamId && (actionTaken === 'END_STREAM' || actionTaken === 'SUSPEND_USER' || actionTaken === 'BAN_USER')
            ? await endStreamForModeration({
              streamId: resolved.streamId,
              actorUid: user.uid,
              isAdmin: true,
              allowUntracked: true,
              reason: 'ADMIN_MODERATION'
            })
            : null;
          let claimsSync = null;
          if (resolved.targetUserId && (actionTaken === 'SUSPEND_USER' || actionTaken === 'BAN_USER')) {
            const newStatus = actionTaken === 'BAN_USER' ? 'BANNED' : 'SUSPENDED';
            await terminateAllUserRealtimeSessions({
              uid: resolved.targetUserId,
              activeLedger,
              reason: `MODERATION_${newStatus}`,
              actorUid: user.uid
            });
            claimsSync = await applyClaimsWrite(resolved.targetUserId, {
              status: newStatus,
              banned: newStatus === 'BANNED'
            });
            await adminBridge.disableAndRevokeUser({
              uid: resolved.targetUserId,
              disabled: true,
              revokeTokens: true
            }).catch(() => {});
          }
          return sendJson(res, 200, { report: resolved, claimsSync, ...(streamEnd ? { streamEnd } : {}) });
        }

        // The buyer refund queue: what buyers asked for, and the decision on each one. Approving
        // pays exactly what the buyer paid, seller first and the platform covering the shortfall,
        // through the same ledger path a moderation takedown uses.
        if (method === 'GET' && pathname === '/api/admin/paid-media/refunds') {
          // The refund queue is money, not moderation: what a buyer gets back and whether the
          // platform absorbs it is a finance decision.
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.PAYOUTS_REVIEW);
          const status = parsedUrl.searchParams.get('status') || 'PENDING';
          const result = await activeLedger.listPaidMediaRefundRequests(status, { limit: 100 });
          return sendJson(res, 200, result);
        }

        if (method === 'POST' && pathname === '/api/admin/paid-media/refunds/decide') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.PAYOUTS_REVIEW);
          const body = await readJsonBody(req);
          const requestId = String(body.requestId || '').trim();
          if (!requestId) {
            return sendJson(res, 400, { error: 'INVALID_REQUEST', message: 'معرّف الطلب مطلوب' });
          }
          // Why the refund is paid decides whether the content goes too, so the admin has to say
          // which one it is: no default, because a default eventually lands on the wrong one at the
          // worst moment. A policy violation always removes; a goodwill refund never does.
          const refundType = String(body.refundType || '').trim().toUpperCase();
          const approve = body.approve === true;
          if (refundType !== 'GOODWILL' && refundType !== 'POLICY_VIOLATION') {
            return sendJson(res, 400, {
              error: 'INVALID_REQUEST',
              message: 'حدّد نوع الاسترداد: GOODWILL أو POLICY_VIOLATION'
            });
          }
          if (refundType === 'POLICY_VIOLATION' && !approve) {
            return sendJson(res, 400, {
              error: 'INVALID_REQUEST',
              message: 'المخالفة تُزال: لا يمكن رفض الاسترداد وإبقاء المحتوى'
            });
          }
          let removal = null;
          let sweep = null;
          if (refundType === 'POLICY_VIOLATION') {
            const pending = await activeLedger.getPaidMediaRefundRequest({ requestId });
            if (!pending) {
              return sendJson(res, 404, { error: 'REFUND_REQUEST_NOT_FOUND', message: 'طلب الاسترداد غير موجود' });
            }
            // Remove first, and fail closed. A refund that paid out while the seller's copy stayed
            // live is the exact state this branch exists to prevent, so a failed removal leaves both
            // the money and the content where they were and the admin retries.
            removal = await takedownPaidMedia({
              adminBridge,
              fetchImpl,
              chatId: privateChatIdFor(pending.buyerUid, pending.sellerUid),
              messageId: pending.messageId,
              ledger: activeLedger,
              actorUid: user.uid,
              source: 'REFUND_DECISION_POLICY_VIOLATION',
              extraDetails: { refundRequestId: requestId }
            }).catch((err) => {
              if (err && err.code === 'MEDIA_NOT_FOUND') return { alreadyRemoved: true };
              throw err;
            });
            // Everyone who paid for this image loses access with the takedown, so everyone is paid
            // back here instead of from a lever someone has to remember. This is the same ledger
            // call the refund-buyers endpoint makes, idempotent per buyer, so a retried decision
            // cannot pay anyone twice.
            try {
              const swept = await activeLedger.refundTakenDownPaidMedia({
                messageId: pending.messageId,
                sellerUid: pending.sellerUid || null,
                actorUid: user.uid
              });
              sweep = {
                refundedBuyers: swept.refunds.length,
                refundedCoins: swept.refunds.reduce((total, row) => total + (Number(row.refundedCoins) || 0), 0),
                remainingBuyers: swept.skipped.length,
                // Buyers the sweep could not pay are money still owed, not a footnote: the decision
                // response says so with the coins and the reason.
                owedBuyers: swept.owed.length,
                owedCoins: swept.owedCoins,
                owed: swept.owed,
                skipped: swept.skipped
              };
            } catch (err) {
              // The content is gone and the sweep did not finish. Fail closed and say so: the
              // takedown and the sweep are both idempotent, so the retry finishes the job.
              console.error('[ayer-calls-backend] refund sweep failed after takedown', err?.code || err?.message);
              return sendJson(res, 502, {
                error: 'REFUND_SWEEP_FAILED',
                message: 'أُزيل المحتوى ولم يكتمل استرداد المشترين. أعد المحاولة.',
                removal,
                remainingBuyers: null
              });
            }
          }
          const result = await activeLedger.decidePaidMediaRefund({
            requestId,
            reviewerUid: user.uid,
            approve,
            note: String(body.note || ''),
            auditDetails: {
              refundType,
              removed: Boolean(removal && !removal.alreadyRemoved),
              alreadyRemoved: Boolean(removal && removal.alreadyRemoved),
              sweptBuyers: sweep ? sweep.refundedBuyers : 0,
              sweptCoins: sweep ? sweep.refundedCoins : 0,
              remainingBuyers: sweep ? sweep.remainingBuyers : 0
            }
          });
          if (removal) result.removal = removal;
          if (sweep) result.sweep = sweep;
          if (result && result.refund && result.request && result.request.messageId) {
            // An approved refund pays the buyer back; the delivered copies go with it. This path is
            // a refund decision, not a removal: content taken down for a policy reason goes through
            // POST /api/admin/paid-media/takedown, which deletes everything.
            result.revocation = await revokeRefundedPaidMedia({
              adminBridge,
              fetchImpl,
              messageId: result.request.messageId,
              buyerUid: result.request.buyerUid || null,
              sellerUid: result.request.sellerUid || result.refund.sellerUid || null
            }).catch((err) => ({ revoked: false, complete: false, error: String((err && err.message) || err) }));
          }
          return sendJson(res, 200, result);
        }

        // Takedown lever for one specific paid image: removes the content from
        // Storage, deletes the protected payload and tombstones the chat message.
        if (method === 'POST' && pathname === '/api/admin/paid-media/takedown') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.REPORTS_MODERATION);
          const body = await readJsonBody(req);
          const chatId = String(body.chatId || '').trim();
          const messageId = String(body.messageId || '').trim();
          if (!chatId || !messageId || chatId.includes('/') || messageId.includes('/')) {
            return sendJson(res, 400, { error: 'INVALID_REQUEST', message: 'معرّف المحادثة والرسالة مطلوبان' });
          }
          const result = await takedownPaidMedia({
            adminBridge,
            fetchImpl,
            chatId,
            messageId,
            ledger: activeLedger,
            actorUid: user.uid,
            source: 'ADMIN_PAID_MEDIA_TAKEDOWN'
          });
          // Removing the content is moderation's call; moving the money is not. A moderator takes
          // the image down and the refund waits for someone who holds PAYOUTS_REVIEW.
          if (featureFlags.takedownRefundEnabled && !hasAdminPermission(effectiveUser, ADMIN_PERMISSIONS.PAYOUTS_REVIEW)) {
            result.refundSkipped = 'PAYOUTS_REVIEW_REQUIRED';
          }
          if (featureFlags.takedownRefundEnabled && hasAdminPermission(effectiveUser, ADMIN_PERMISSIONS.PAYOUTS_REVIEW)) {
            try {
              result.refund = await activeLedger.refundTakenDownPaidMedia({ messageId, sellerUid: result.sellerUid || null, actorUid: user.uid });
            } catch (err) {
              console.error('[ayer-calls-backend] takedown refund failed', err?.code || err?.message);
              result.refundError = err?.code || 'REFUND_FAILED';
            }
          }
          return sendJson(res, 200, result);
        }

        // Retry / manual trigger for the buyer refunds of a removed paid image. Idempotent per buyer.
        if (method === 'POST' && pathname === '/api/admin/paid-media/refund-buyers') {
          // Sweeping every buyer of a removed image pays money out, so it is the same permission the
          // refund queue takes. Removing the content stays moderation's, one route up.
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.PAYOUTS_REVIEW);
          assertFeatureEnabled(featureFlags.takedownRefundEnabled, 'PAID_MEDIA_TAKEDOWN_REFUND_ENABLED', 'استرداد مشتري المحتوى المزال');
          const body = await readJsonBody(req);
          const messageId = String(body.messageId || '').trim();
          if (!messageId || messageId.includes('/')) {
            return sendJson(res, 400, { error: 'INVALID_REQUEST', message: 'معرّف الرسالة مطلوب' });
          }
          const result = await activeLedger.refundTakenDownPaidMedia({
            messageId,
            sellerUid: String(body.sellerUid || '').trim() || null,
            actorUid: user.uid
          });
          return sendJson(res, 200, result);
        }

        // What confirming a violation on this image would refund, before any money moves. Read-only
        // in both stores - no ledger entry, no idempotency key - so asking twice is safe and the
        // answer can be shown to the person who has to approve the refund.
        if (method === 'GET' && pathname === '/api/admin/paid-media/refund-preview') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.PAYOUTS_REVIEW);
          const messageId = String(parsedUrl.searchParams.get('messageId') || '').trim();
          if (!messageId || messageId.includes('/')) {
            return sendJson(res, 400, { error: 'INVALID_REQUEST', message: 'معرّف الرسالة مطلوب' });
          }
          const preview = await activeLedger.previewTakenDownPaidMedia({
            messageId,
            sellerUid: String(parsedUrl.searchParams.get('sellerUid') || '').trim() || null
          });
          return sendJson(res, 200, preview);
        }

        if (method === 'GET' && pathname === '/api/admin/moderation/samples') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.MODERATION_SAMPLES);
          const status = parsedUrl.searchParams.get('status') || 'QUEUE';
          const page = parseAdminPage(parsedUrl.searchParams);
          const samples = await activeLedger.listModerationSamples(status, page);
          return sendJson(res, 200, {
            samples,
            nextCursor: nextAdminCursor(samples, { limit: page.limit, tsOf: (r) => r.createdAtMs, idOf: (r) => r.id })
          });
        }

        const sampleReviewMatch = pathname.match(/^\/api\/admin\/moderation\/samples\/([^/]+)\/review$/);
        if (method === 'POST' && sampleReviewMatch) {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.MODERATION_SAMPLES);
          const body = await readJsonBody(req);
          const updatedSample = await activeLedger.reviewModerationSample({
            reviewerUid: user.uid,
            sampleId: decodeURIComponent(sampleReviewMatch[1]),
            decision: body.decision,
            note: body.note || null
          });
          // Same rule as the report resolution: a confirmation the moderator reads as done has to
          // have closed the room, and this process may no longer hold the record.
          const streamEnd = String(body.decision || '').toUpperCase() === 'CONFIRMED' && updatedSample.streamId
            ? await endStreamForModeration({
              streamId: updatedSample.streamId,
              actorUid: user.uid,
              isAdmin: true,
              allowUntracked: true,
              reason: 'ADMIN_CONFIRMED_MODERATION_VIOLATION'
            })
            : null;
          // A queued chat image is the one sample whose review has to change what is for sale:
          // approving it writes the clearance document the unlock route requires, and confirming
          // it removes the object and any clearance it had. Without this the row could be cleared
          // and the seller would still never be able to sell it.
          let chatMediaReview = null;
          if (updatedSample && updatedSample.sampleType === 'CHAT_MEDIA') {
            chatMediaReview = await resolveChatMediaReview({
              adminBridge,
              fetchImpl,
              bucket: typeof adminBridge.getStorageBucket === 'function' ? adminBridge.getStorageBucket() : '',
              details: updatedSample.details || '',
              decision: body.decision,
              sellerUid: updatedSample.userUid || '',
              sampleId: updatedSample.id || '',
              // The confirmation is the whole event: takedown, tombstone and every buyer refunded -
              // but only for a caller who may move money. A moderator confirms the violation and the
              // image goes; the refund waits for someone who holds PAYOUTS_REVIEW, and the answer
              // says so and carries the amount rather than leaving it in a log.
              ledger: activeLedger,
              actorUid: user.uid,
              // Two separate reasons not to pay, and the answer says which one it is: the lever is
              // off for the whole deployment, or this caller may not move money. With the lever off
              // no takedown refund runs automatically anywhere. A delivery-failure refund still
              // runs: the lever is about taking content down, not about a purchase that never
              // arrived, and a switch that silently covered both would stop a refund nobody asked
              // to stop.
              refundAllowed: featureFlags.takedownRefundEnabled
                && hasAdminPermission(effectiveUser, ADMIN_PERMISSIONS.PAYOUTS_REVIEW),
              refundSkipReason: featureFlags.takedownRefundEnabled
                ? 'PAYOUTS_REVIEW_REQUIRED'
                : 'PAID_MEDIA_REFUND_DISABLED'
            }).catch((err) => {
              const message = String(err?.message || err);
              logger.warn('chat_media_review_resolve_failed', {
                sampleId: updatedSample.id || null,
                error: message
              });
              // The decision was recorded but the removal did not happen. Answering 200 with only a
              // warning in the log let an admin confirm a violation, see success, and leave the
              // image live; the body now says the review did not apply.
              return { applied: false, reason: 'RESOLVE_FAILED', error: message };
            });
          }
          return sendJson(res, 200, {
            sample: updatedSample,
            ...(streamEnd ? { streamEnd } : {}),
            // A skipped refund is a fact about the response, not a line in a log: the caller sees
            // the reason and the money that would have moved, so approving it is one decision later.
            ...(chatMediaReview?.cascade?.refundSkipped
              ? { refundSkipped: chatMediaReview.cascade.refundSkipped, refundPreview: chatMediaReview.cascade.refundPreview }
              : {}),
            ...(chatMediaReview?.cascade ? { cascade: chatMediaReview.cascade } : {}),
            ...(chatMediaReview ? { chatMediaReview } : {})
          });
        }

        if (method === 'GET' && pathname === '/api/admin/streams/moderation') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.STREAM_TERMINATE);
          return sendJson(res, 200, { streams: realtimeEngine.getModerationWatchSnapshot() });
        }

        const adminStreamEndMatch = pathname.match(/^\/api\/admin\/streams\/([^/]+)\/end$/);
        if (method === 'POST' && adminStreamEndMatch) {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.STREAM_TERMINATE);
          // This is the same lever as a moderation confirmation, so it closes the room the same way,
          // including after a restart, and a room that is still live is not reported as a success.
          const ended = await endStreamForModeration({
            streamId: decodeURIComponent(adminStreamEndMatch[1]),
            actorUid: user.uid,
            isAdmin: true,
            allowUntracked: true,
            reason: 'ADMIN_TERMINATED'
          });
          // 200 with `streamEnd.streamEnded` rather than a 502: the termination was carried out, and
          // the field is what says whether the room answered. A caller that ignores the body learns
          // nothing either way, and a non-2xx here would read as "the request failed" when the
          // stream record really did end.
          return sendJson(res, 200, {
            ...(ended.stream ? { stream: ended.stream } : {}),
            streamEnd: ended
          });
        }

        if (pathname.startsWith('/api/admin/calls/')) {
          await getCallStoreAndHydrate();
        }

        if (method === 'GET' && pathname === '/api/admin/calls/monitoring') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.CALLS_READ);
          return sendJson(res, 200, callEngine.getMonitoringSnapshot());
        }

        if (method === 'GET' && pathname === '/api/admin/calls/logs') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.CALLS_READ);
          const limit = parsedUrl.searchParams.get('limit') || '200';
          const status = parsedUrl.searchParams.get('status') || null;
          const callType = parsedUrl.searchParams.get('callType') || null;
          const userId = parsedUrl.searchParams.get('userId') || null;
          return sendJson(res, 200, callEngine.getCompletedCallLogs({ limit, status, callType, userId }));
        }

        if (method === 'GET' && pathname === '/api/admin/calls/config') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.CALLS_READ);
          return sendJson(res, 200, callEngine.getConfig());
        }

        if (method === 'PUT' && pathname === '/api/admin/calls/config') {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.CALLS_WRITE);
          const body = await readJsonBody(req);
          // Read before the update: the row has to say what the rate was, not only what it became.
          const previousConfig = callEngine.getConfig();
          const updated = callEngine.updateConfig(body);
          // The rates decide what a minute costs and the budget decides when calls stop, so a change
          // to them is an admin action with a name attached. Until now it left no record anywhere.
          // The row goes before the save. On Postgres the audit INSERT runs inside `_withTx`, so a
          // failure there rejects and the request fails while the new rates are still only in
          // memory, rather than leaving a persisted config with no row to say who set it. On the
          // memory store `_auditSync` is a synchronous `unshift` into an array and cannot fail, so
          // the ordering there is a habit rather than a guarantee - the guarantee is the Postgres
          // one, and it is the one that matters.
          const configAudit = await activeLedger.recordCallConfigChange({
            actorUid: user.uid,
            previous: previousConfig,
            next: updated
          });
          await persistCallMutation({ config: updated });
          logger.warn('security_event', {
            event: 'ADMIN_CALL_CONFIG_UPDATED',
            actorUid: user.uid,
            changed: configAudit?.changed || []
          });
          return sendJson(res, 200, updated);
        }

        const ackMatch = pathname.match(/^\/api\/admin\/calls\/alerts\/([^/]+)\/ack$/);
        if (method === 'POST' && ackMatch) {
          assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.CALLS_WRITE);
          const updated = callEngine.acknowledgeAlert(ackMatch[1]);
          if (!updated) {
            return sendJson(res, 404, { error: 'ALERT_NOT_FOUND', message: 'التنبيه غير موجود' });
          }
          await persistCallMutation({ alerts: [updated] });
          return sendJson(res, 200, updated);
        }
      }

      return sendJson(res, 404, { error: 'NOT_FOUND', message: 'Endpoint not found' });
    } catch (err) {
      if (err instanceof CallEngineError) {
        return sendJson(res, err.statusCode, {
          error: err.code,
          message: err.message,
          details: err.details
        });
      }
      // Never leak stack traces or API secrets in HTTP responses
      metrics.inc('http_unhandled_errors_total', { route: routeLabel(requestPath) });
      logger.error('unhandled_request_error', {
        requestId,
        method: req.method,
        path: requestPath,
        error: err?.message
      });
      return sendJson(res, 500, {
        error: 'INTERNAL_ERROR',
        message: 'حدث خطأ داخلي في الخادم'
      });
    }
  });

  /**
   * Ends a stream for a moderation or admin route and always answers the same shape.
   *
   * A throw here must not become a 500 after the decision was already recorded: the caller needs
   * `streamEnded: false` with the reason, in the same shape the engine returns, so it can say the
   * room may still be live instead of implying it went down.
   */
  /**
   * The Firestore row the stream-chat rules read.
   *
   * A rule can read Firestore and nothing else, so the two facts it needs about a live room have to
   * be there: `hostUid`, which the host-only rules compare against, and `blockedViewerUids`, which
   * the message rule checks. The engine keeps both in memory and Postgres keeps the broadcast
   * session, and a rule can read neither - which is why this row exists and why the backend is its
   * only writer. The rules refuse a client write to either field, so there is no second writer to
   * drift from this one.
   *
   * A failure here is logged by the caller and never fails the thing it was called for: the rules
   * treat a row that is not there as "nobody blocked, no host named", so a room without it still
   * accepts comments. What is lost is moderation, and that is visible to the host, not silent.
   */
  async function publishStreamChatRow(streamId) {
    const id = String(streamId || '').trim();
    if (!id) return { ok: false, skipped: true };
    if (!adminBridge || typeof adminBridge.setDocument !== 'function') return { ok: false, skipped: true };
    // The engine's own record, live or just ended: `getStream` answers only a LIVE room, and this
    // row also has to be able to say ENDED.
    const stream = realtimeEngine.streams.get(id);
    if (!stream) return { ok: false, missing: true };
    return adminBridge.setDocument({
      path: `streams/${id}`,
      fields: {
        hostUid: String(stream.hostUid || ''),
        hostName: String(stream.hostName || ''),
        title: String(stream.title || ''),
        roomName: String(stream.roomName || ''),
        status: String(stream.status || 'LIVE'),
        blockedViewerUids: Array.from(stream.blockedViewerUids || []).map(String),
        startedAtMs: Number(stream.startedAtMs || 0),
        updatedAtMs: Date.now()
      },
      merge: true
    });
  }

  async function endStreamForModeration(args) {
    let ended = null;
    try {
      ended = await realtimeEngine.endBroadcastForModeration(args);
    } catch (err) {
      // A refusal is an answer, not a failure to close: STREAM_NOT_FOUND and FORBIDDEN keep their
      // status so a caller is told why, and only an unexpected error becomes "the room may be live".
      if (err instanceof CallEngineError) throw err;
      return {
        tracked: false,
        roomName: `huh_live_${args.streamId}`,
        streamEnded: false,
        roomCloseError: err?.code || err?.message || 'STREAM_END_FAILED'
      };
    }
    // The room is down (or was already), so the trail gets the row here rather than in each of the
    // six routes that end a stream for a decision: one writer, and a route cannot forget it. A
    // failed write must not turn a closed room into an error the caller reads as "still live", so
    // it is reported on the answer as auditError instead.
    const closed = ended && (ended.streamEnded === true || ended.stream?.status === 'ENDED');
    if (closed) {
      // The chat row says the room is over. Nothing in the rules reads `status`, so this is for the
      // record and for whoever reads the row next, not a gate: a stale LIVE would be a sentence
      // about a room that no longer exists.
      await publishStreamChatRow(args.streamId).catch((rowErr) => {
        logger.warn('stream_chat_row_end_write_failed', {
          streamId: args.streamId,
          error: rowErr?.message || String(rowErr)
        });
      });
      const ledger = await getLedger();
      try {
        const row = await ledger.recordStreamEndedAudit({
          actorUid: args.actorUid,
          streamId: args.streamId,
          details: {
            reason: args.reason || null,
            // Named to stay out of the response-DTO namespace: dtoNullParity matches by field name
            // alone and cannot see that these live inside an audit details blob, so `role` and
            // `hostUid` read to it as StreamSessionResponseDto.role and LiveStreamDto.hostUid.
            endedRole: ended.stream?.endedByRole || null,
            endedHostUid: ended.stream?.hostUid || null,
            tracked: ended.tracked !== false,
            roomEnded: ended.streamEnded === true
          }
        });
        ended.streamEndAudit = row;
      } catch (err) {
        ended.streamEndAuditError = err?.code || err?.message || 'STREAM_END_AUDIT_FAILED';
        console.error('[ayer-calls-backend] stream end audit failed', ended.streamEndAuditError);
      }
    }
    return ended;
  }

  /**
   * The audit row for a stream the engine ended on its own: the host leaving, a sweep, or a
   * suspension. Those paths do not go through `endStreamForModeration`, so nothing wrote a row for
   * them and "who stopped this room" had no answer for the endings that happen most. The row is
   * written here from what the engine returned, with the same key, so one stream end stays one row
   * when an engine ending and a route ending race on the same stream.
   *
   * A failed write is logged, never thrown: the room is already closed by this point, and turning
   * that into an error would tell the caller the stream may still be live.
   */
  async function auditEngineStreamEnd({ stream, actorUid, endedRole, path }) {
    const id = String(stream?.id || '').trim();
    if (!id || stream?.status !== 'ENDED') return null;
    // Same reason as the route ends: the chat row is closed out wherever the engine ends a room.
    await publishStreamChatRow(id).catch((rowErr) => {
      logger.warn('stream_chat_row_end_write_failed', {
        streamId: id,
        error: rowErr?.message || String(rowErr)
      });
    });
    const ledger = await getLedger();
    try {
      return await ledger.recordStreamEndedAudit({
        actorUid: String(actorUid || '').trim() || 'system',
        streamId: id,
        details: {
          reason: stream.endReason || null,
          endedRole: endedRole || stream.endedByRole || 'SYSTEM',
          endedHostUid: stream.hostUid || null,
          tracked: true,
          roomEnded: true,
          path
        }
      });
    } catch (err) {
      console.error('[ayer-calls-backend] stream end audit failed', path, err?.code || err?.message);
      return null;
    }
  }

  /**
   * Charges due call minutes to the CALLER only, from the authoritative acceptedAt
   * clock. Runs from the runtime sweeper. A failed write is retried on the next
   * tick with the same idempotency key; an unaffordable minute ends the call.
   */
  async function billActiveCallMinutes({ callId = null, minOverdueMs = 0 } = {}) {
    const charges = callEngine.tickBilling({ callId, minOverdueMs });
    if (!charges || charges.length === 0) return { charged: 0, ended: [] };
    const ledger = await getLedger();
    const confirmed = [];
    const ended = [];
    for (const charge of charges) {
      try {
        await ledger.spendCoins({
          uid: charge.callerId,
          amount: charge.amount,
          entryType: 'CALL_MINUTE_CHARGE',
          description: `دقيقة ${charge.minuteIndex}`,
          idempotencyKey: `call_${charge.callId}_m${charge.minuteIndex}`,
          referenceId: charge.callId,
          metadata: { callId: charge.callId, minuteIndex: charge.minuteIndex },
          fromClient: false
        });
        callEngine.confirmBilled(charge.callId, charge.minuteIndex);
        confirmed.push(charge);
      } catch (err) {
        const code = err && err.code ? err.code : '';
        if (code === 'INSUFFICIENT_COINS' || code === 'ACCOUNT_HAS_DEBT') {
          try {
            const result = await callEngine.endCall({
              callId: charge.callId,
              actorId: 'system',
              finalStatus: 'ENDED',
              reason: code === 'INSUFFICIENT_COINS' ? 'OUT_OF_COINS' : 'ACCOUNT_HAS_DEBT',
              systemOverride: true
            });
            await persistCallMutation({ calls: [result.call] });
            ended.push(charge.callId);
            await push
              .notifyCallEnded({ call: result.call, actorId: 'system', reason: 'OUT_OF_COINS' })
              .catch(() => {});
          } catch {
            // The call was already ended by someone else; nothing left to close.
          }
        }
        // Any other failure is retried on the next sweep with the same key.
      }
    }
    if (confirmed.length > 0) {
      const calls = confirmed
        .map((charge) => callEngine.calls.get(charge.callId))
        .filter(Boolean);
      if (calls.length > 0) await persistCallMutation({ calls });
    }
    return { charged: confirmed.length, ended };
  }

  // One timer per live call for its next unbilled minute, staggered by callId so 1,000 calls
  // do not all charge in the same second. See docs/CALL_BILLING.md.
  const billingScheduler = createCallBillingScheduler({
    callEngine,
    billCallMinutes: (opts) => billActiveCallMinutes(opts),
    spreadMs: Math.max(0, Number(env.CALL_BILLING_SPREAD_MS || 20000)),
    maxInFlight: Math.max(1, Number(env.CALL_BILLING_MAX_IN_FLIGHT || 16))
  });

  // Recent endings use the existing backstop. Once a technical failure is observed, the call
  // remains eligible after that window and across restarts. Do not reopen historical calls that
  // never had a retry marker, or extend collection after a definitive wallet refusal.
  const endedBillingPersistence = new Set();
  let endedBillingInFlight = null;
  function billEndedCallMinutes(opts) {
    // The interval may tick again during an outage. One pass owns the retry marker and ledger work.
    if (!endedBillingInFlight) endedBillingInFlight = runEndedBilling(opts).finally(() => { endedBillingInFlight = null; });
    return endedBillingInFlight;
  }

  async function runEndedBilling({ lookbackMs = 10 * 60 * 1000 } = {}) {
    const nowMs = callEngine.now();
    const ended = [];
    for (const call of callEngine.calls.values()) {
      if (call.status === 'ACTIVE' || !call.finalized || call.endedBillingRetry === 'closed') continue;
      if (call.acceptedAt == null || call.endedAt == null) continue;
      if (endedBillingPersistence.has(call.callId)) {
        await persistEndedBilling(call);
      }
      if (!call.endedBillingRetry && nowMs - call.endedAt > lookbackMs) continue;
      const elapsedMinutes = Math.floor(callEngine._connectedMs(call, call.endedAt) / 60000);
      if (elapsedMinutes > Number(call.billedMinutes || 0)) ended.push({ call, elapsedMinutes });
    }
    if (ended.length === 0 || !(callEngine.coinsPerMinute > 0)) return { charged: 0 };
    let charged = 0;
    for (const { call, elapsedMinutes } of ended) {
      const billed = Number(call.billedMinutes || 0);
      for (let minuteIndex = billed + 1; minuteIndex <= elapsedMinutes; minuteIndex += 1) {
        try {
          const ledger = await getLedger();
          await ledger.spendCoins({
            uid: call.callerId,
            amount: callEngine.coinsPerMinute,
            entryType: 'CALL_MINUTE_CHARGE',
            description: `دقيقة ${minuteIndex}`,
            idempotencyKey: `call_${call.callId}_m${minuteIndex}`,
            referenceId: call.callId,
            metadata: { callId: call.callId, minuteIndex },
            fromClient: false
          });
          callEngine.confirmBilled(call.callId, minuteIndex);
          charged += 1;
        } catch (err) {
          const retryable = !(err instanceof CallEngineError && err.statusCode < 500);
          if (!call.endedBillingRetry || !retryable) {
            logger.warn('ended_call_billing_failed', { callId: call.callId, minuteIndex, code: err?.code || 'UNKNOWN', retryable });
          }
          metrics.inc('huh_ended_call_billing_failures_total', { retryable });
          // A definitive refusal (out of coins, debt, closed account) is not a delayed charge.
          call.endedBillingRetry = retryable ? true : 'closed';
          break;
        }
      }
      if (Number(call.billedMinutes || 0) >= elapsedMinutes) call.endedBillingRetry = false;
      await persistEndedBilling(call);
    }
    return { charged };
  }

  async function persistEndedBilling(call) {
    try {
      await persistCallMutation({ calls: [call] });
      endedBillingPersistence.delete(call.callId);
    } catch (err) {
      if (!endedBillingPersistence.has(call.callId)) {
        logger.warn('ended_call_billing_persist_failed', { callId: call.callId, code: err?.code || 'UNKNOWN' });
      }
      endedBillingPersistence.add(call.callId);
      metrics.inc('huh_ended_call_billing_persist_failures_total');
    }
  }

  /**
   * One maintenance pass: stale calls, server-authoritative state, and the billing catch-up.
   *
   * This lives inside the factory because it reads `callReliabilityConfig`, which only exists in
   * here. The module-level timer used to run this inline and referenced that name from outside this
   * scope, so every tick threw ReferenceError into an empty catch and none of it ever ran in
   * production. Returning the function means the timer calls something that cannot miss its inputs,
   * and a test can drive the same pass without waiting on a timer.
   */
  async function sweepCallState() {
    if (!callStateSweeper.enabled) return [];
    const actions = callStateSweeper.sweep({ calls: Array.from(callEngine.calls.values()) });
    const closed = [];
    for (const action of actions) {
      try {
        // A participant-silence ending is timestamped at the mark, so billing stops there
        // rather than at the sweep that noticed it.
        const ended = await callEngine.endCall({
          callId: action.callId,
          actorId: 'system',
          finalStatus: action.status,
          reason: action.reason,
          systemOverride: true,
          endedAtMs: action.silentSinceMs ?? null
        });
        if (action.reason === 'PARTICIPANT_SILENT') {
          logger.warn('call_participant_silent', {
            callId: action.callId,
            silentUid: action.silentUid,
            lastHeartbeatAt: new Date(action.lastBeatAtMs).toISOString(),
            silentSince: new Date(action.silentSinceMs).toISOString(),
            // The silent side's own last failure: no-token, base-url-not-https, http-401,
            // network. A dead device reports none of these because it never sent one.
            clientLastFailure: action.lastFailure || null,
            clientFailures: action.failures || 0
          });
        }
        callStateSweeper.forget(action.callId);
        callTelemetry.finishCall(action.callId, {
          status: ended.call?.status,
          reason: action.reason,
          endedAtMs: ended.call?.endedAt
        });
        closed.push(ended.call);
      } catch {
        // A call that vanished between the sweep and the end is already closed.
      }
    }
    if (closed.length > 0) await persistCallMutation({ calls: closed });
    return closed;
  }

  async function runSweeperTick() {
    await getCallStoreAndHydrate();
    const closed = await callEngine.sweepStaleCalls({
      peerLeaveGraceMs: callReliabilityConfig.flags.graceHangup
        ? callReliabilityConfig.grace.webhookLeaveGraceMs
        : 0
    });
    if (closed.length > 0) {
      await persistCallMutation({ calls: closed });
      // An abandoned call is money: it was charged until the last moment the server had evidence
      // anyone was present, and a reviewer answering a charge complaint needs to see why it stopped.
      for (const ended of closed) {
        if (ended?.failureReason !== 'ABANDONED_NO_PARTICIPANTS') continue;
        metrics.inc('huh_calls_ended_abandoned_total');
        logger.warn('call_ended_abandoned', {
          callId: ended.callId,
          callerId: ended.callerId,
          calleeId: ended.calleeId,
          billedMinutes: Number(ended.billedMinutes || 0),
          connectedDurationSeconds: Number(ended.connectedDurationSeconds || 0),
          endedAt: ended.endedAt ? new Date(ended.endedAt).toISOString() : null
        });
      }
    }
    // A broadcast whose host left and did not come back inside the grace window. Nothing to do
    // when `streamHostGrace` is off: the webhook already ended it as the leave arrived.
    const endedStreams = await realtimeEngine.sweepPendingHostLeave();
    // A host who stopped saying it is still publishing. Nothing to do when the flag is off, and
    // nothing is pushed here: the host is told on its next beat (410 with the reason), which is the
    // moment the app can show it, instead of adding a push type nothing sends yet.
    const silentHosts = await realtimeEngine.sweepSilentHosts();
    // Both sweeps end broadcasts inside the engine, so each ended stream gets its row here. The
    // actor is the engine's own named system actor for that path - `livekit_webhook` for a host who
    // left, `stream_heartbeat` for one that stopped publishing - never a person's uid.
    // The actor is read off the engine's own stream record, not restated here: the serializer nulls
    // `endedByUid` for a SYSTEM end, so a constant in this loop would be a second copy of a name the
    // engine owns and the copy is what would land.
    for (const ended of endedStreams || []) {
      const raw = realtimeEngine.streams.get(ended?.id);
      await auditEngineStreamEnd({
        stream: raw,
        actorUid: raw?.endedByUid,
        endedRole: 'SYSTEM',
        path: 'SWEEP_PENDING_HOST_LEAVE'
      });
    }
    for (const ended of silentHosts || []) {
      const raw = realtimeEngine.streams.get(ended?.id);
      await auditEngineStreamEnd({
        stream: raw,
        actorUid: raw?.endedByUid,
        endedRole: 'SYSTEM',
        path: 'SWEEP_SILENT_HOSTS'
      });
    }
    await sweepCallState();
    // Per-call timers charge each minute; the sweep only catches minutes a timer missed.
    billingScheduler.sync();
    const activeBilling = await billActiveCallMinutes({ minOverdueMs: 90_000 });
    const endedBilling = await billEndedCallMinutes();
    return {
      closedCalls: closed.map((c) => c.callId),
      closedStreams: [...endedStreams.map((s) => s.id), ...silentHosts.map((s) => s.id)],
      chargedMinutes: Number(activeBilling?.charged || 0) + Number(endedBilling?.charged || 0)
    };
  }

  const parkedRowsMonitor = createParkedRowsMonitor({ adminBridge });
  return {
    server,
    callEngine,
    realtimeEngine,
    // Use the same bridge and observability for the CLI jobs and the HTTP handlers.
    adminBridge,
    logger,
    metrics,
    // Exposed so a test can read the audit row a route writes instead of trusting the spread that
    // builds it.
    getLedger,
    billingScheduler,
    // Exposed so a test can drive heartbeats at chosen timestamps instead of waiting on one.
    callStateSweeper,
    runSweeperTick,
    // The durable half of account deletion: finishes what a deletion had to leave behind.
    runContentPurgeNow: async ({ limit, dryRun, nowMs } = {}) => {
      const summary = await runContentPurge({ adminBridge, fetchImpl, limit, dryRun });
      await parkedRowsMonitor.refresh({ nowMs }); // a row this pass parked is counted this pass
      return summary;
    },
    // Retention enforcement: money records past the window and soft-deleted rows past theirs.
    // Needs the Postgres ledger; with the in-memory store there is nothing to purge.
    runRetentionPurgeNow: async ({ now } = {}) => {
      const ledger = await getLedger();
      if (!ledger || ledger.mode !== 'postgres' || typeof ledger.pool?.query !== 'function') {
        return { skipped: 'no-postgres-ledger' };
      }
      const pool = ledger.pool;
      return runRetentionPurge({
        query: (sql, params) => pool.query(sql, params),
        withTransaction: async (fn) => {
          const client = await pool.connect();
          try {
            await client.query('BEGIN');
            const result = await fn({ query: (sql, params) => client.query(sql, params) });
            await client.query('COMMIT');
            return result;
          } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            throw err;
          } finally {
            client.release();
          }
        },
        config: resolveRetentionConfig(env),
        now
      });
    },
    pushService: push,
    getCallStore: getCallStoreAndHydrate,
    callPrewarm,
    ringRetry,
    callTelemetry,
    persistNow: save,
    persistCallMutation,
    billActiveCallMinutes: (opts) => billActiveCallMinutes(opts),
    billEndedCallMinutes: (opts) => billEndedCallMinutes(opts),
    sweepCallState
  };
}

// Start server when executed directly
if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || 8080);
  if (String(process.env.REDIS_URL || '').trim()) {
    console.warn('[ayer-calls-backend] REDIS_URL is set but this build has no Redis client; rate limits, the match queue and call state stay per process. Run a single instance.');
  }
  const pgSslWarning = postgresSslWarning(process.env);
  if (pgSslWarning) console.warn(`[ayer-calls-backend] ${pgSslWarning}`);
  if (process.env.NODE_ENV === 'production' && String(process.env.APP_CHECK_MONEY_MODE || '').toLowerCase() !== 'enforce') {
    console.warn('[ayer-calls-backend] APP_CHECK_MONEY_MODE is not "enforce": coin and payout routes do not require a genuine-app proof');
  }
  const envProblems = validateProductionEnv(process.env);
  if (envProblems.length > 0) {
    for (const problem of envProblems) console.error(`[ayer-calls-backend] CONFIG ERROR: ${problem}`);
    process.exit(1);
  }
  // The rest of this block reads `env`; without this it was a ReferenceError at boot.
  const env = process.env;
  const envWithDefaultStore = {
    ...env,
    DATA_FILE: env.DATABASE_URL ? '' : (env.DATA_FILE || './data/calls-store.json')
  };
  const {
    server, realtimeEngine, adminBridge, logger, metrics, getLedger, getCallStore,
    runSweeperTick, runContentPurgeNow, runRetentionPurgeNow
  } = createCallServer({ env: envWithDefaultStore });
  Promise.all([getLedger(), getCallStore()])
    .then(([store, callStore]) => console.log(`[ayer-calls-backend] Ready (ledger=${store.mode}, calls=${callStore.mode})`))
    .catch((err) => console.error('[ayer-calls-backend] Initialization failed:', err.message));

  // One pass every 15 seconds: stale calls, server-authoritative state, and the billing
  // catch-up. The pass itself lives in the factory, where the call settings it needs are in
  // scope. A failure here is logged rather than swallowed: this loop silently did nothing for
  // as long as it referenced a name it could not see.
  let sweeperFailures = 0;
  const sweepTimer = setInterval(async () => {
    try {
      await runSweeperTick();
      sweeperFailures = 0;
    } catch (err) {
      sweeperFailures += 1;
      // Log the first failure, then one every twenty ticks, so a persistent fault is visible
      // without flooding the log every 15 seconds.
      if (sweeperFailures === 1 || sweeperFailures % 20 === 0) {
        console.error(`[ayer-calls-backend] sweeper tick failed (${sweeperFailures} in a row): ${err?.message || err}`);
      }
    }
  }, 15_000);
  sweepTimer.unref();

  // A live room whose host device never publishes a frame is running with nothing checking it, and
  // only the server can see that, because the device simply goes quiet (H63). The sampler waits for
  // the camera and retries; this watches the silence from the side that owns the room, so an
  // unmoderated broadcast becomes a counter and an error line instead of an invisible state.
  const moderationWatchIntervalMs = Math.max(15_000, Number(env.STREAM_MODERATION_WATCH_INTERVAL_MS || 30_000));
  const moderationGraceMs = Math.max(30_000, Number(env.STREAM_MODERATION_GRACE_MS || 180_000));
  const moderationWatchTimer = setInterval(() => {
    try {
      for (const row of realtimeEngine.sweepUnsampledStreams({ graceMs: moderationGraceMs })) {
        metrics.inc('stream_moderation_unsampled_total');
        console.error(
          `[ayer-calls-backend] stream ${row.streamId} (host ${row.hostUid}) has been live `
          + `${Math.round(row.unsampledForMs / 1000)}s with no moderation sample and `
          + `${row.sampleCount} sample(s) so far: it is live and unchecked`
        );
      }
    } catch (err) {
      console.error(`[ayer-calls-backend] moderation watch failed: ${err?.message || err}`);
    }
  }, moderationWatchIntervalMs);
  moderationWatchTimer.unref();

  // Play refunds must not depend on an RTDN arriving: ask Google directly for purchases
  // voided in the last few days and apply the same clawback the webhook applies.
  let playReconcileTimer = null;
  const playReconcileIntervalMs = Math.max(60_000, Number(env.PLAY_RECONCILE_INTERVAL_MS || 6 * 60 * 60 * 1000));
  if (playReconciliationConfigured(env) && String(env.PLAY_RECONCILE_ENABLED || 'true').toLowerCase() !== 'false') {
    const runPlayReconcile = async () => {
      try {
        const ledgerForReconcile = await getLedger();
        const summary = await reconcileVoidedPurchases({ ledger: ledgerForReconcile, env });
        if (summary.voided > 0 || summary.failed > 0 || !summary.ok) {
          // A warning line nobody reads is not a report; the counter is what an alert can watch.
          if (!summary.ok || summary.failed > 0) metrics.inc('play_reconcile_failed_total');
          console.warn(`[ayer-calls-backend] play reconcile: ${JSON.stringify(summary)}`);
        }
      } catch (err) {
        metrics.inc('play_reconcile_failed_total');
        console.warn(`[ayer-calls-backend] play reconcile failed: ${err?.message || 'UNKNOWN'}`);
      }
    };
    playReconcileTimer = setInterval(runPlayReconcile, playReconcileIntervalMs);
    playReconcileTimer.unref();
    // One pass shortly after boot, so a restart also heals a missed notification.
    setTimeout(runPlayReconcile, 30_000).unref();
  }

  // Ledger conservation, daily. The verifier compares every wallet bucket against the holds, the
  // pending payouts, the per-user ledger replay and the global minted-minus-clawed-back supply. It
  // reports rather than refuses: a false positive that halted every payout would cost more than a
  // day of undetected drift, so the metric and the error log are the alarm and the admin route is
  // the way to look at it. Sam has no alerting wired yet - that is on the deploy list, and until it
  // is, this is a number in a dashboard nobody is watching.
  let ledgerReconcileTimer = null;
  if (String(env.LEDGER_RECONCILE_ENABLED || 'true').toLowerCase() !== 'false') {
    const ledgerReconcileIntervalMs = Math.max(60_000, Number(env.LEDGER_RECONCILE_INTERVAL_MS || 24 * 60 * 60 * 1000));
    const runLedgerReconcile = async () => {
      try {
        const ledgerForReconcile = await getLedger();
        // Streamed in batches, so a large ledger does not have to fit in memory (P5-05). An
        // incomplete pass is reported as incomplete and never as a clean ledger: it used to be
        // caught and logged while the drift metric stayed flat, so "no drift" and "the check did not
        // finish" looked identical from outside.
        const report = await reconcileLedgerFrom(ledgerForReconcile, {
          batchSize: Number(env.LEDGER_RECONCILE_BATCH_SIZE || 500)
        });
        if (!report.complete) {
          metrics.inc('ledger_reconciliation_incomplete_total');
          logger.error('ledger_reconciliation_incomplete', { error: report.error || 'UNKNOWN' });
          return;
        }
        if (!report.ok) {
          metrics.inc('ledger_reconciliation_drift_total');
          logger.error('ledger_reconciliation_drift', {
            discrepancyCount: report.discrepancyCount,
            first: report.discrepancies[0] || null
          });
        }
      } catch (err) {
        metrics.inc('ledger_reconciliation_failed_total');
        logger.error('ledger_reconciliation_failed', { error: err?.message || 'UNKNOWN' });
      }
    };
    ledgerReconcileTimer = setInterval(runLedgerReconcile, ledgerReconcileIntervalMs);
    ledgerReconcileTimer.unref();
    setTimeout(runLedgerReconcile, 5 * 60 * 1000).unref();
  }

  // Content a deleted account had to leave behind is not left behind for good: a chat kept for an
  // open report, a media object that would not delete, or a whole cleanup that stopped because the
  // report set was unreadable. The queue is the durable record; this timer drains it.
  let contentPurgeTimer = null;
  if (String(env.CONTENT_PURGE_ENABLED || 'true').toLowerCase() !== 'false') {
    const purgeIntervalMs = Math.max(60_000, Number(env.CONTENT_PURGE_INTERVAL_MS || 10 * 60 * 1000));
    const runPurge = async () => {
      try {
        const summary = await runContentPurgeNow({ limit: 50 });
        if (summary.purged > 0 || summary.failed > 0 || summary.deferred > 0 || summary.errors > 0) {
          console.warn(`[ayer-calls-backend] content purge: ${JSON.stringify(summary)}`);
        }
      } catch (err) {
        console.warn(`[ayer-calls-backend] content purge failed: ${err?.message || 'UNKNOWN'}`);
      }
    };
    contentPurgeTimer = setInterval(runPurge, purgeIntervalMs);
    contentPurgeTimer.unref();
    // One pass shortly after boot, so a restart also finishes what the last one left.
    setTimeout(runPurge, 45_000).unref();
  }

  // Retention enforcement. Off until Sam turns it on, and dry by default when it is on: a pass
  // logs what it would delete and removes nothing until RETENTION_PURGE_DRY_RUN=false.
  let retentionPurgeTimer = null;
  const retentionConfig = resolveRetentionConfig(env);
  if (retentionConfig.enabled) {
    const intervalMs = Math.max(60 * 60 * 1000, Number(env.RETENTION_PURGE_INTERVAL_MS || 24 * 60 * 60 * 1000));
    const runRetention = async () => {
      try {
        const summary = await runRetentionPurgeNow({});
        console.warn(`[ayer-calls-backend] retention purge: ${JSON.stringify(summary)}`);
        // An account that cannot be deleted is a question for a person: the financial record is kept
        // and the account is detached from it, or the row is parked. Either way it is not a number to
        // leave in a log line nobody reads, so it gets its own error line and a metric.
        if (Number(summary?.parked || 0) > 0) {
          metrics.inc('huh_retention_accounts_parked_total', {}, Number(summary.parked));
          logger.error('retention_accounts_parked', {
            parked: Number(summary.parked),
            accounts: summary.parkedAccounts || []
          });
        }
        if (Number(summary?.anonymisedPayouts || 0) > 0) {
          metrics.inc('huh_retention_payouts_detached_total', {}, Number(summary.anonymisedPayouts));
        }
      } catch (err) {
        console.warn(`[ayer-calls-backend] retention purge failed: ${err?.message || 'UNKNOWN'}`);
      }
    };
    retentionPurgeTimer = setInterval(runRetention, intervalMs);
    retentionPurgeTimer.unref();
    setTimeout(runRetention, 60_000).unref();
  }

  // Per-account media quota. storage.rules caps one object and nothing else, so this pass is what
  // stops one account filling the bucket: it counts objects and bytes per account from the bucket
  // listing, deletes the oldest objects of an account that is over, and files one moderation report
  // for it. Deletion is the control; a Storage budget alert only reports the bill afterwards.
  // MEDIA_QUOTA_ENABLED=false turns the pass off. Deletion is OFF unless MEDIA_QUOTA_DELETE=true:
  // flagging an account is reviewable, deleting a person's photos is not, and this sweep has never
  // run against a real bucket. The first production pass flags and logs; turning deletion on is a
  // deliberate one-variable decision made with those numbers in front of someone. The two limits
  // are environment numbers rather than a migration.
  let mediaQuotaTimer = null;
  if (String(env.MEDIA_QUOTA_ENABLED || 'true').toLowerCase() !== 'false') {
    const quotaIntervalMs = Math.max(60 * 60 * 1000, Number(env.MEDIA_QUOTA_INTERVAL_MS || 6 * 60 * 60 * 1000));
    const quotaObjects = Number(env.MEDIA_QUOTA_MAX_OBJECTS || '') || undefined;
    const quotaBytes = Number(env.MEDIA_QUOTA_MAX_BYTES || '') || undefined;
    const quotaDeliveredPaidObjects = Number(env.MEDIA_QUOTA_DELIVERED_PAID_OBJECTS || '') || undefined;
    const quotaDeliveredPaidBytes = Number(env.MEDIA_QUOTA_DELIVERED_PAID_BYTES || '') || undefined;
    const runMediaQuota = async () => {
      try {
        const summary = await runMediaQuotaSweep({
          adminBridge,
          ledger: await getLedger(),
          deleteEnabled: String(env.MEDIA_QUOTA_DELETE || 'false').toLowerCase() === 'true',
          maxObjects: quotaObjects,
          maxBytes: quotaBytes,
          deliveredPaidMaxObjects: quotaDeliveredPaidObjects,
          deliveredPaidMaxBytes: quotaDeliveredPaidBytes
        });
        if (summary.overQuota > 0 || summary.errors?.length || summary.ok === false) {
          console.warn(`[ayer-calls-backend] media quota: ${JSON.stringify(summary)}`);
        }
      } catch (err) {
        console.warn(`[ayer-calls-backend] media quota sweep failed: ${err?.message || 'UNKNOWN'}`);
      }
    };
    mediaQuotaTimer = setInterval(runMediaQuota, quotaIntervalMs);
    mediaQuotaTimer.unref();
    // One pass shortly after boot, so a restart also catches an account that grew while it was down.
    setTimeout(runMediaQuota, 10 * 60 * 1000).unref();
  }

  // A refund that could not delete a buyer's delivered copies records them on the message and only
  // retries them on the next refund call for that message, which may never come. This pass finishes
  // those revocations on its own schedule. It moves no money: the refund already paid out, and this
  // only takes back the bytes it promised to take back. It runs whether or not paid media is switched
  // on now, because a message marked pending by an earlier refund is still pending after a flag flip.
  let unlockRevokeSweepTimer = null;
  if (String(env.UNLOCK_REVOKE_SWEEP_ENABLED || 'true').toLowerCase() !== 'false') {
    const unlockRevokeIntervalMs = Math.max(5 * 60 * 1000, Number(env.UNLOCK_REVOKE_SWEEP_INTERVAL_MS || 30 * 60 * 1000));
    const unlockRevokeBatch = Number(env.UNLOCK_REVOKE_SWEEP_BATCH || '') || 50;
    const runUnlockRevokeSweep = async () => {
      try {
        const summary = await sweepPendingPaidMediaRevocations({ adminBridge, batchSize: unlockRevokeBatch });
        if (summary.stillPending > 0 || summary.failed > 0 || summary.errors?.length || summary.ok === false) {
          console.warn(`[ayer-calls-backend] unlock revoke sweep: ${JSON.stringify(summary)}`);
        }
      } catch (err) {
        console.warn(`[ayer-calls-backend] unlock revoke sweep failed: ${err?.message || 'UNKNOWN'}`);
      }
    };
    unlockRevokeSweepTimer = setInterval(runUnlockRevokeSweep, unlockRevokeIntervalMs);
    unlockRevokeSweepTimer.unref();
    // One pass shortly after boot, so a restart finishes what the last process could not.
    setTimeout(runUnlockRevokeSweep, 2 * 60 * 1000).unref();
  }

  // H152: the paid-video listing rule cannot read an environment variable, so the resolved price
  // band is published where the rule can read it. Startup only, and skipped when the document
  // already says the same thing, so a redeploy with the same environment does not churn it. A band
  // outside 50..600 is never published - the rule keeps its literals and the operator gets a log
  // line instead of a rule that trusts a number nobody bounded.
  const publishPaidVideoBounds = async () => {
    const bounds = paidVideoBoundsForPublish(env);
    if (!bounds) {
      console.warn(JSON.stringify({
        level: 'warn',
        msg: 'paid_video_bounds_not_published',
        reason: 'resolved band is outside the absolute band or inside out; the rule keeps its literals'
      }));
      return;
    }
    try {
      const existing = await adminBridge.getDocument({ path: PAID_VIDEO_BOUNDS_DOC_PATH });
      if (
        existing?.exists &&
        Number(existing.fields?.minPriceCoins) === bounds.minPriceCoins &&
        Number(existing.fields?.maxPriceCoins) === bounds.maxPriceCoins
      ) {
        return;
      }
      await adminBridge.setDocument({ path: PAID_VIDEO_BOUNDS_DOC_PATH, fields: bounds });
    } catch (err) {
      console.warn(JSON.stringify({
        level: 'warn',
        msg: 'paid_video_bounds_publish_failed',
        error: String(err?.message || err)
      }));
    }
  };
  publishPaidVideoBounds().catch(() => {});

  // Slow-loris and header-flood protection: explicit, env-tunable, clamped.
  const httpTimeouts = applyHttpTimeouts(server, env);

  server.listen(port, () => {
    // PORT=0 asks the OS for a free port. Log the port that was actually bound, not the one that was
    // asked for, so a caller that passed 0 can find the server.
    console.log(`[ayer-calls-backend] Listening on port ${server.address()?.port ?? port}`);
  });

  const shutdown = (signal) => {
    console.log(`[ayer-calls-backend] ${signal} received, shutting down`);
    clearInterval(sweepTimer);
    if (playReconcileTimer) clearInterval(playReconcileTimer);
    if (contentPurgeTimer) clearInterval(contentPurgeTimer);
    if (retentionPurgeTimer) clearInterval(retentionPurgeTimer);
    if (unlockRevokeSweepTimer) clearInterval(unlockRevokeSweepTimer);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('unhandledRejection', (reason) => {
    console.error(JSON.stringify({ level: 'error', msg: 'unhandled_rejection', error: String(reason?.message || reason) }));
  });
  process.on('uncaughtException', (err) => {
    console.error(JSON.stringify({ level: 'fatal', msg: 'uncaught_exception', error: err?.message }));
    shutdown('uncaughtException');
  });
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

