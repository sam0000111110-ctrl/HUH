import { createProductAnalytics } from './productAnalytics.js';
import crypto from 'node:crypto';
import http from 'node:http';
import { AuthoritativeCallEngine, CallEngineError } from './callEngine.js';
import { LiveKitRoomClient } from './livekitJwt.js';
import { PAID_VIDEO_BOUNDS_DOC_PATH, paidVideoBoundsForPublish } from './paidVideo.js';
import { resolveCallReliabilityConfig } from './callReliability.js';
import { CallTelemetryStore } from './callTelemetry.js';
import { CallStateSweeper } from './callStateMachine.js';
import { createCallBillingScheduler } from './callBillingScheduler.js';
import { CallPrewarmCache } from './callPrewarm.js';
import { RingRetryScheduler } from './ringRetry.js';
import { ADMIN_PERMISSIONS, assertAdminPermission, authenticateRequest, isPlatformStaff, parseConfiguredAdminRoleMap } from './authMiddleware.js'; import { createAdminRoutes } from './routes/adminRoutes.js'; import { acceptRequestId, enterRequestContext, observabilityExtrasEnabled } from './requestContext.js'; import { instrumentPool } from './pgInstrumentation.js'; // one line: this file is cited by line number in 224 addresses in docs/
import { assertAccountActive, createLedgerStore, MemoryLedgerStore, PostgresLedgerStore } from './ledgerStore.js';
import { MemoryCallStore, PostgresCallStore } from './callStore.js';
import { RealtimeBroadcastAndMatchEngine } from './realtimeEngine.js';
import { reconcileLedgerFrom } from './reconcileLedger.js';
import { FirebaseAdminBridge } from './firebaseAdminBridge.js';
import { entitlementClaimsFrom } from './entitlementClaims.js';
import { ModerationService } from './moderationService.js';
import { buildPostgresSsl, postgresSslWarning } from './postgresSsl.js';
import { buildPoolConfig } from './pgResilience.js';
import { createGracefulShutdown } from './gracefulShutdown.js';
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
import { createLogger, createMetrics, isMetricsAuthorized, routeLabel } from './observability.js'; import { publishCapFor, resolveLiveKitCostConfig } from './livekitCost.js'; import { createLiveKitCostMeter } from './livekitCostMeter.js';
import { createPubsubOidcVerifier } from './pubsubOidc.js';
import { createAppCheckVerifier, isAppCheckExemptPath, resolveAppCheckMode, appCheckBootWarning, APP_CHECK_MODES } from './appCheck.js';
import { installOutboundFetchGuard } from './outboundHttp.js';
import { createAppCopyRoutes } from './routes/appCopy.js';
import { MemoryAppCopyStore, PostgresAppCopyStore } from './appCopyStore.js';
import { createWalletRoutes } from './routes/wallet.js';
import { deliverPaidMediaToChat } from './paidMediaDelivery.js';
import { sweepPendingPaidMediaRevocations } from './paidMediaRefundRevoke.js';
import { runContentPurge, createParkedRowsMonitor } from './contentPurge.js';
import { runRetentionPurge, resolveRetentionConfig } from './retentionPurge.js';
import { runMediaQuotaSweep } from './mediaQuota.js';
import { createLeaderboardSnapshotScheduler } from './leaderboardSnapshot.js';
import { createCatalogRoutes } from './routes/catalog.js';
import { createWebhooksRoutes } from './routes/webhooks.js';
import { createAuthRoutes } from './routes/auth.js';
import { createRanksRoutes } from './routes/ranks.js';
import { createBillingRoutes } from './routes/billing.js';
import { createAgeVerificationRoutes } from './routes/ageVerification.js';
import { createAgencyRoutes } from './routes/agency.js';
import { createTransfersRoutes } from './routes/transfers.js';
import { createModerationRoutes } from './routes/moderation.js';
import { createBlocksRoutes } from './routes/blocks.js';
import { createAccountRoutes } from './routes/account.js';
import { createModerationSamplesRoutes } from './routes/moderationSamples.js';
import { createFriendsRoutes } from './routes/friends.js';
import { createMatchRoutes } from './routes/match.js';
import { createStreamsRoutes } from './routes/streams.js';
import { createCallsRoutes } from './routes/calls.js';
import { createPushRoutes } from './routes/push.js';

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
    // The agent program: the badge, platform rewards and an agent-only transfer. Off until Sam
    // turns it on, and off is today's behaviour - no badge, no mint, no transfer, and the routes
    // answer 503 rather than half-working.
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
    adminLiveHostPickerEnabled: parseBoolFlag(env.ADMIN_LIVE_HOST_PICKER_ENABLED, false), genderFieldEnabled: parseBoolFlag(env.GENDER_FIELD_ENABLED, false), matchPollBackoffEnabled: parseBoolFlag(env.MATCH_POLL_BACKOFF_ENABLED, false), matchQualityEnabled: parseBoolFlag(env.MATCH_QUALITY_ENABLED, false),
    // Product analytics (docs/PRODUCT_ANALYTICS.md). Off is the shipped state: with it off the app
    // collects nothing and the backend writes no product event, so the privacy policy and the Data
    // safety form as they stand today stay true. Turning it on is a disclosure change, not a
    // deploy setting, and the doc lists the two documents that have to change with it.
    productAnalyticsEnabled: parseBoolFlag(env.PRODUCT_ANALYTICS_ENABLED, false)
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
  paidMediaDeliverer = deliverPaidMediaToChat,
  // Where the drain sends its exit code. Null means the process, which is what production uses; a
  // test that drives the drain in-process has to observe the code instead of ending the runner.
  shutdownExit = null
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
        return instrumentPool(sharedPool, { metrics, logger, env });
      });
    }
    return poolPromise;
  };

  // How long /ready waits for the database before it calls the stack not ready. Short on purpose:
  // the probe is polled by the image healthcheck and by scripts/deploy.sh, and a socket that never
  // answers has to become a 503 rather than a probe that never returns.
  // An empty entry is an unset entry, not a zero: Number('') is 0, which would clamp to the 500 ms
  // floor and quietly make the probe stricter than the default it was supposed to fall back to.
  const rawReadyProbeMs = String(env.READY_PROBE_TIMEOUT_MS ?? '').trim();
  const configuredReadyProbeMs = rawReadyProbeMs === '' ? Number.NaN : Number(rawReadyProbeMs);
  const readyProbeTimeoutMs = Number.isFinite(configuredReadyProbeMs)
    ? Math.min(10_000, Math.max(500, Math.trunc(configuredReadyProbeMs)))
    : 3_000;

  /**
   * Ask the database a question, and fail the probe when it cannot answer.
   *
   * /ready used to await getLedger() and getCallStoreAndHydrate() and nothing else. Both memoise
   * their store on the first success, so after boot neither touches PostgreSQL again: a container
   * whose database had died kept answering 200 {"status":"ready"} while every money route answered
   * 500. That left the image HEALTHCHECK, the deploy script's success condition and the incident
   * runbook's first diagnostic blind to the one failure they exist to catch, so the probe now runs a
   * query of its own. Both stores share this pool, so one statement covers both.
   *
   * The in-memory deployment has no pool, and there the stores answering is the whole check.
   */
  const probeDatabase = async () => {
    const pgPool = await getPool();
    if (!pgPool) return;
    const query = pgPool.query('SELECT 1');
    // The race below can settle on the timeout while the query is still pending, and its later
    // rejection would then reach the process as an unhandled rejection. Attaching a handler here
    // does not stop the race from seeing the same rejection.
    query.catch(() => {});
    let timer = null;
    try {
      await Promise.race([
        query,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('ready probe timed out')), readyProbeTimeoutMs);
          timer.unref?.();
        })
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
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
  // LiveKit cost control: the publish caps the tokens carry, and the meter that prices the rooms.
  // Off unless LIVEKIT_COST_CAPS_ENABLED is on, and off means every token below is minted exactly
  // as it was before this existed. See docs/LIVEKIT_COST.md for what is measured and what is
  // arithmetic.
  const livekitCost = resolveLiveKitCostConfig(env);
  callEngine.setPublishCap?.(publishCapFor('call', livekitCost));
  realtimeEngine.setPublishCaps?.({
    call: publishCapFor('call', livekitCost),
    match: publishCapFor('match', livekitCost),
    stream: publishCapFor('stream', livekitCost)
  });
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
  }); realtimeEngine.setMatchQuality({ enabled: featureFlags.matchQualityEnabled, relaxAfterMs: Number(env.MATCH_AGING_RELAX_AFTER_MS) || undefined });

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
  const callPrewarm = new CallPrewarmCache({ config: callReliabilityConfig, publishCap: publishCapFor('call', livekitCost) });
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
  // A push that fails is a call the person never heard about. With PUSH_ASYNC_SEND_ENABLED on, the
  // push service counts every failure by notification kind and reason (push_notification_failed_total)
  // so the alert rules in deploy/alerts can see it. Optional: a service built without a registry
  // keeps its log line only.
  push.attachObservability?.({ metrics });
  // The LiveKit cost meter. It reads room state this process already holds once a minute and writes
  // counters, so it cannot fail a request and needs nothing from the provider. The gauges are the
  // live driver (people in rooms, rooms open); the counters are what the budget alert burns on
  // (deploy/alerts/huh-alerts.yml, docs/LIVEKIT_COST.md). Always on, because a cost nobody measures
  // is the thing this was added to fix; the caps it prices are the flag.
  const livekitCostMeter = createLiveKitCostMeter({ callEngine, realtimeEngine, metrics, config: livekitCost });
  const livekitCostTimer = setInterval(() => {
    try {
      livekitCostMeter.tick();
    } catch (err) {
      console.warn(`[ayer-calls-backend] livekit cost sample failed: ${err?.message || 'UNKNOWN'}`);
    }
  }, livekitCost.sampleIntervalMs);
  // Unref'd, so it never holds the process open, and not cleared in the shutdown handler: it writes
  // counters from maps that are read-only at that point, and a tick during draining costs nothing.
  livekitCostTimer.unref();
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
  /**
   * What the create call actually did about delivery, in the answer to it.
   *
   * The inviter is told one of two things, and which one is not a guess the app can make: a push
   * only goes out when the contact belongs to an account that has verified it, and there is no SMS
   * and no email anywhere in this backend. So the outcome is decided here, where the send happened,
   * and the answer carries it. The offer stands either way - this says what became of the
   * notification, not whether the invite exists.
   */
  const inviteDeliveryOutcome = (result) => (result?.sent === true
    ? { delivered: true, reasonCode: 'DELIVERED' }
    : { delivered: false, reasonCode: String(result?.reason || 'NOT_DELIVERED').slice(0, 40) });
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
  // One recorder for the whole process. Off writes nothing at all (backend/src/productAnalytics.js),
  // which is why the routes can call it unconditionally.
  const productAnalytics = createProductAnalytics({
    logger,
    enabled: featureFlags.productAnalyticsEnabled
  });
  const pubsubOidc = createPubsubOidcVerifier({ env, fetchImpl });
  const moneyAppCheckMode = resolveAppCheckMode({ APP_CHECK_MODE: env.APP_CHECK_MONEY_MODE });
  // The admin surface, built once per server like the wallet and copy routers above. It is built here
  // and not beside them because it takes `logger` and `metrics`, which are created further down.
  const handleAdminRoutes = createAdminRoutes({
    productAnalytics,
    sendJson,
    readJsonBody,
    assertFeatureEnabled,
    adminBridge,
    callEngine,
    realtimeEngine,
    callTelemetry,
    featureFlags,
    fetchImpl,
    env,
    logger,
    metrics,
    accountGate,
    applyClaimsWrite,
    syncEntitlementClaims,
    stampStaffRoleChange,
    terminateAllUserRealtimeSessions,
    getCallStoreAndHydrate,
    persistCallMutation,
    endStreamForModeration
  });

  const server = http.createServer(async (req, res) => {
    const startedAtNs = process.hrtime.bigint();
    const traceRequest = observabilityExtrasEnabled(env); const requestId = (traceRequest && acceptRequestId(req.headers['x-request-id'])) || crypto.randomUUID(); if (traceRequest) enterRequestContext(requestId);
    // sendJson needs the request for compression and conditional GET; route
    // tables receive only the response.
    res.request = req;
    res.setHeader('X-Request-Id', requestId);
    const requestPath = String(req.url || '/').split('?')[0];
    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - startedAtNs) / 1e6;
      const route = routeLabel(requestPath);
      metrics.inc('http_requests_total', { method: req.method || 'GET', route, status: String(res.statusCode) });
      metrics.observe('http_request_duration_ms', durationMs, { route }); if (observabilityExtrasEnabled(env) && res.statusCode >= 500 && req.method === 'POST' && MONEY_ROUTES.has(requestPath)) metrics.inc('money_operation_failed_total', { route });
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

      // A drain in progress: refuse new work and answer /ready, and let the two probes through. This
      // sits below the security headers and the request log on purpose, so a refused request is
      // still logged and still counted. See src/gracefulShutdown.js for why the listener stays open.
      if (shutdown.refuse(req, res)) return;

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
          // The stores answering is not the same as the database answering: they are resolved once
          // and cached, so this query is the only part of the probe that still sees an outage.
          await probeDatabase();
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

      // The startup catalog and configuration reads live in src/routes/catalog.js. They run before
            // authentication, so this call stays above the auth gate: the chain is first-match-wins and
            // moving it below the gate would turn five public routes into 401s.
      if (await catalogRoutes({ method, parsedUrl, pathname, req, res })) return;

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

      // Provider webhooks live in src/routes/webhooks.js. Both must stay above the auth gate: their
            // caller is LiveKit or Google, not a user, and each verifies its own signature inside the
            // handler.
      if (await webhooksRoutes({ method, pathname, req, res })) return;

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
      // Sign-in state lives in src/routes/auth.js. These are the first authenticated routes after the
            // app-copy admin table, and they must stay here: the chain is first-match-wins.
      if (await authRoutes({ activeLedger, method, pathname, req, res, user })) return;

      // Badges and ranks live in src/routes/ranks.js, in the position they held in server.js.
      if (await ranksRoutes({ activeLedger, method, parsedUrl, pathname, res, user })) return;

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

      // Google Play purchases live in src/routes/billing.js. The money guard that runs before them is
            // keyed on the path (MONEY_ROUTES) and stays in server.js, so this call must stay below it.
      if (await billingRoutes({ activeLedger, method, pathname, req, res, user })) return;

      // ==========================================================
      // +18 Age Verification Submission
      // ==========================================================
      // Age verification lives in src/routes/ageVerification.js, between the purchase routes and the
            // agency routes, where it sat in server.js.
      if (await ageVerificationRoutes({ activeLedger, method, pathname, req, res, user })) return;

      // ==========================================================
      // Agency Dashboard & Bank Payout Requests
      // ==========================================================
      // The agency surface lives in src/routes/agency.js, in the position it held in server.js.
      if (await agencyRoutes({ activeLedger, effectiveUser, method, pathname, req, res, user })) return;

      // Payouts and coin transfers live in src/routes/transfers.js. Every route here is in
            // MONEY_ROUTES, so the money guard above still covers them; keep this call below it.
      if (await transfersRoutes({ activeLedger, method, parsedUrl, pathname, req, res, user })) return;

      // ==========================================================
      // Moderation Reports, User Blocking & Account Deletion
      // ==========================================================
      // Moderation intake and review live in src/routes/moderation.js, in the position they held in
            // server.js.
      if (await moderationRoutes({ activeLedger, effectiveUser, method, parsedUrl, pathname, req, res, user })) return;

      // The caller's block list lives in src/routes/blocks.js, next to the moderation routes and before
            // account deletion, where it sat in server.js.
      if (await blocksRoutes({ activeLedger, method, pathname, req, res, user })) return;

      // Account deletion lives in src/routes/account.js, in the position it held in server.js.
      if (await accountRoutes({ activeLedger, method, pathname, res, user })) return;

      // ==========================================================
      // Automated Moderation Sampling (Streams / Calls / Text)
      // ==========================================================
      // The moderation sample route lives in src/routes/moderationSamples.js, after account deletion and
            // before the friend routes, where it sat in server.js.
      if (await moderationSamplesRoutes({ activeLedger, method, pathname, req, res, user })) return;

      // ==========================================================
      // Real Matchmaking Queue (Hold -> Capture / Release) & LiveKit Broadcast Rooms
      // ==========================================================
      // Friend requests. The identity in the document is the profile's, never the sender's
      // typing: the recipient's card shows that name as the person's real profile, so a request
      // The friend graph lives in src/routes/friends.js, in the position it held in server.js.
      if (await friendsRoutes({ activeLedger, method, pathname, req, res, user })) return;

      // Matchmaking lives in src/routes/match.js, in the position it held in server.js.
      if (await matchRoutes({ activeLedger, effectiveUser, method, pathname, req, res, user })) return;

      // Live broadcasts live in src/routes/streams.js, in the position they held in server.js.
      if (await streamsRoutes({ activeLedger, effectiveUser, method, parsedUrl, pathname, req, res, user })) return;

      // ==========================================================
      // 1-on-1 LiveKit Call Lifecycle
      // ==========================================================
      // The call lifecycle and the chat-media routes that sit between its two halves live in
            // src/routes/calls.js. The order inside that file is the order of this chain: do not sort it.
      if (await callsRoutes({ activeLedger, method, pathname, req, res, user })) return;

      // ==========================================================
      // Push notification fan-out for private chat messages
      // (the client writes the message to Firestore, then asks the server
      // to notify the recipient so the app can stay closed).
      // ==========================================================
      // The chat push route lives in src/routes/push.js. It is the last route before the admin gate, and
            // that position is the one it held in server.js.
      if (await pushRoutes({ activeLedger, method, pathname, req, res, user })) return;

      // ==========================================================
      // Admin Governance, 4-Role RBAC, Reviews & Monitoring (/api/admin/*)
      // ==========================================================
      if (pathname.startsWith('/api/admin/')) {
        if (!effectiveUser.isAdmin || effectiveUser.adminRole === 'NONE') {
          return sendJson(res, 403, { error: 'FORBIDDEN_ADMIN', message: 'صلاحية الإدارة مطلوبة' });
        }
        // The admin surface lives in src/routes/adminRoutes.js. The gate and the RBAC 403 above stay
        // here: they are what every /api/admin/ path passes before anything is dispatched, and they
        // are the reason a dropped admin route answers 403 rather than 404.
        if (await handleAdminRoutes({ req, res, parsedUrl, method, pathname, effectiveUser, activeLedger, user })) return;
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
  // Route tables for the families that moved out of this file. Built once, here rather than
  // beside the other route tables, because some of them take a dependency this function
  // creates further down (the billing scheduler, for one). The HTTP handler below only
  // reads them when a request arrives, and none can arrive before this function returns.
  const catalogRoutes = createCatalogRoutes({ callEngine, callReliabilityConfig, env, featureFlags, getLedger, sendJson, tokenVerifier });
  const webhooksRoutes = createWebhooksRoutes({ apiSecret, callEngine, callReliabilityConfig, callTelemetry, env, livekitCost, metrics, fetchImpl, getCallStoreAndHydrate, getLedger, parseBoolFlag, persistCallMutation, playBillingSubscriptionVerifier, pubsubOidc, readJsonBody, readRawBody, realtimeEngine, secretsMatch, sendJson, syncEntitlementClaims });
  const authRoutes = createAuthRoutes({ accountGate, env, featureFlags, logger, readJsonBody, realtimeEngine, sendJson, tokenRevocationEnabled });
  const ranksRoutes = createRanksRoutes({ sendJson });
  const billingRoutes = createBillingRoutes({
    productAnalytics, assertFeatureEnabled, env, featureFlags, fetchImpl, playBillingConsumer, playBillingSubscriptionVerifier, playBillingVerifier, readJsonBody, sendJson, syncEntitlementClaims });
  const ageVerificationRoutes = createAgeVerificationRoutes({ applyClaimsWrite, mirrorUnderageLock, readJsonBody, sendJson });
  const agencyRoutes = createAgencyRoutes({ assertFeatureEnabled, deliverAgencyInvite, featureFlags, inviteDeliveryOutcome, readJsonBody, sendJson });
  const transfersRoutes = createTransfersRoutes({ assertFeatureEnabled, featureFlags, readJsonBody, sendJson });
  const moderationRoutes = createModerationRoutes({ adminBridge, logger, metrics, readJsonBody, reportsLimiter, sendJson });
  const blocksRoutes = createBlocksRoutes({ readJsonBody, sendJson });
  const accountRoutes = createAccountRoutes({ accountGate, adminBridge, fetchImpl, markAccessRevoked, sendJson, terminateAllUserRealtimeSessions });
  const moderationSamplesRoutes = createModerationSamplesRoutes({ adminBridge, endStreamForModeration, modService, readJsonBody, realtimeEngine, sendJson });
  const friendsRoutes = createFriendsRoutes({ adminBridge, logger, readJsonBody, sendJson });
  const matchRoutes = createMatchRoutes({ adminBridge, logger, pendingMatchSettlements, readJsonBody, realtimeEngine, releaseExpiredQueueHolds, releaseHoldSafely, sendJson });
  const streamsRoutes = createStreamsRoutes({ auditEngineStreamEnd, callReliabilityConfig, consumeEmergencyStopBudget, endStreamForModeration, logger, metrics, publishStreamChatRow, readJsonBody, realtimeEngine, sendJson, streamTokenLimiter });
  const callsRoutes = createCallsRoutes({ adminBridge, apiKey, apiSecret, assertFeatureEnabled, billingScheduler, callEngine, callPrewarm, callStateSweeper, callTelemetry, featureFlags, fetchImpl, getCallStoreAndHydrate, livekitUrl, logger, modService, persistCallMutation, persistedCallIds, push, readJsonBody, ringRetry, sendJson });
  const pushRoutes = createPushRoutes({ adminBridge, chatNotifyDedupe, logger, push, readJsonBody, sendJson });

  // The leaderboard's scheduled snapshot. Off unless LEADERBOARD_SNAPSHOT_ENABLED is set, and the
  // factory only builds it: the timer starts in main(), so a test server never runs one by accident.
  // The pool is resolved lazily, the same way the health probe resolves it, so an in-memory
  // deployment simply has nothing to run.
  const leaderboardSnapshotScheduler = createLeaderboardSnapshotScheduler({
    getPool,
    env,
    logger,
    nowProvider: () => Date.now()
  });

  // Graceful shutdown, created here so the request handler above and a test that drives this server
  // in-process reach the same object. The signals are wired in main(), which is the only place that
  // owns the process. The pool is resolved lazily, so this closes whatever pool exists when the drain
  // ends, and nothing when the deployment is in-memory. See src/gracefulShutdown.js for what the
  // drain does and what it deliberately leaves alone.
  const shutdown = createGracefulShutdown({
    server,
    env,
    logger,
    metrics,
    ...(shutdownExit ? { exit: shutdownExit } : {}),
    closeResources: async () => {
      const pool = sharedPool || (poolPromise ? await poolPromise.catch(() => null) : null);
      if (pool && typeof pool.end === 'function') await pool.end();
    }
  });

  return {
    server,
    // The drain, the readiness answer and the exit code. main() wires the signals to it; a test can
    // drive it without one.
    shutdown,
    callEngine,
    realtimeEngine,
    // The board's background pass, so an operator or a test can run one on demand.
    leaderboardSnapshotScheduler,
    runLeaderboardSnapshotNow: () => leaderboardSnapshotScheduler.runOnce(),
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
    server, shutdown, realtimeEngine, adminBridge, logger, metrics, getLedger, getCallStore,
    runSweeperTick, runContentPurgeNow, runRetentionPurgeNow, leaderboardSnapshotScheduler
  } = createCallServer({ env: envWithDefaultStore });
  // A store that cannot initialise leaves the process listening with every data route answering 500.
  // Both stores cache the failed promise (see getLedger and getCallStoreAndHydrate), so nothing retries
  // it, and `restart: unless-stopped` never fires because the process never exits: to a health check
  // that only asks "is it listening" the service is up. Off by default, because a running system has
  // to behave exactly as it does today until someone turns this on; on, the process exits non-zero and
  // the restart policy becomes the retry, the same idiom the migrate service uses in
  // deploy/docker-compose.prod.yml.
  const bootExitOnStoreFailure = parseBoolFlag(env.BOOT_EXIT_ON_STORE_FAILURE, false);

  // The creator leaderboard's snapshot: one background aggregate per configured interval, and the
  // read path served from its table. Disabled by default; when disabled this is a no-op and the
  // endpoint runs the query it has always run.
  const snapshotStart = leaderboardSnapshotScheduler.start();
  if (snapshotStart.started) {
    console.log(`[ayer-calls-backend] leaderboard snapshot: every ${snapshotStart.intervalMs} ms, serving reads younger than ${snapshotStart.maxAgeMs} ms`);
  }
  Promise.all([getLedger(), getCallStore()])
    .then(([store, callStore]) => console.log(`[ayer-calls-backend] Ready (ledger=${store.mode}, calls=${callStore.mode})`))
    .catch((err) => {
      const reason = err?.message || String(err);
      // A missing treasury row (migration 060) is fatal whatever BOOT_EXIT_ON_STORE_FAILURE says: with MONEY_ACCOUNT_READONLY on, every gift and charge answers 409 and no restart creates the row.
      const treasuryRowMissing = err?.code === 'TREASURY_ROW_MISSING';
      if (!bootExitOnStoreFailure && !treasuryRowMissing) {
        console.error('[ayer-calls-backend] Initialization failed:', reason);
        return;
      }
      // One line, because this is what an operator reads at 2am: what failed, and what happens next.
      console.error(JSON.stringify({
        level: 'fatal', msg: treasuryRowMissing ? 'treasury_row_missing' : 'store_init_failed', error: reason,
        action: treasuryRowMissing ? 'apply the migrations (060_platform_treasury_row.sql creates this row) and start the service again: no restart creates it' : 'exiting non-zero so the restart policy retries the container. Serving instead would answer 500 on every data route while /live kept answering 200',
        flag: treasuryRowMissing ? 'MONEY_ACCOUNT_READONLY' : 'BOOT_EXIT_ON_STORE_FAILURE'
      }));
      process.exit(1);
    });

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
          batchSize: Number(env.LEDGER_RECONCILE_BATCH_SIZE || 500), ...(await ledgerForReconcile.reconcilePlatformRevenueOptions?.() ?? {})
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

  // Everything that keeps running after the signal. The sweeper bills and ends calls, the Play
  // reconcile asks Google, the purge loops delete content and the media-quota sweep deletes objects:
  // each one is work that must not start against a process that is leaving. The leaderboard
  // snapshot is the same shape and stops through its own scheduler.
  shutdown.onBegin(() => {
    clearInterval(sweepTimer);
    clearInterval(moderationWatchTimer);
    if (playReconcileTimer) clearInterval(playReconcileTimer);
    if (contentPurgeTimer) clearInterval(contentPurgeTimer);
    if (retentionPurgeTimer) clearInterval(retentionPurgeTimer);
    if (unlockRevokeSweepTimer) clearInterval(unlockRevokeSweepTimer);
    if (mediaQuotaTimer) clearInterval(mediaQuotaTimer);
    leaderboardSnapshotScheduler.stop();
  });
  // SIGTERM and SIGINT drain and exit 0; a crash does not drain and exits non-zero. The process state
  // after an uncaught exception is not trusted, and an exit code of 0 from a crash is a stop that a
  // supervisor cannot tell apart from a deploy.
  process.on('unhandledRejection', (reason) => {
    console.error(JSON.stringify({ level: 'error', msg: 'unhandled_rejection', error: String(reason?.message || reason) }));
  });
  process.on('uncaughtException', (err) => {
    console.error(JSON.stringify({ level: 'fatal', msg: 'uncaught_exception', error: err?.message }));
    shutdown.begin('uncaughtException', { drain: false });
  });
  process.on('SIGTERM', () => shutdown.begin('SIGTERM'));
  process.on('SIGINT', () => shutdown.begin('SIGINT'));
}

