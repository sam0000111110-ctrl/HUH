// The admin surface: everything under `/api/admin/` after the gate, the RBAC 403 and the ledger.
//
// This is the body of `server.js`'s one `if (pathname.startsWith('/api/admin/'))` block, moved whole.
// Not one handler was rewritten: the statements, their order and their comments are the ones that
// were there, dedented one level because they now sit in a function instead of inside two blocks.
// The proof that they are the same lines is in the pull request, not in this comment.
//
// Why it moved. `server.js` is cited by line number in `docs/` - 224 addresses today - so any line
// added above a citation re-points it, and that cost is what let the file grow to 5,500 lines with
// 1,076 of them admin routes no one was editing. A file cited by line number can only be split by
// paying that cost once. This file starts with no citations and pays nothing again.
//
// What is NOT here: `GET /api/admin/moderation/appeals` and `POST
// /api/admin/moderation/appeals/:uid/decide`. They are admin routes and they stay in `server.js`,
// because they register in the moderation section a thousand lines earlier. Moving them here would
// change the order the chain tries routes in, and order is observable in this server: the dispatch is
// a chain of `if`s and the first match wins.
//
// How the caller knows it was handled. Every handler in the chain answers by writing the response and
// returning `sendJson`, which returns undefined. The chain's own only return value is the trailing
// `false` for "no admin route matched this path". So the router answers truthy when the request was
// handled. That is why the handlers could move without a single `return sendJson(...)` turning into
// `sendJson(...); return true;` - 57 edits, each one a chance to lose a `return` and fall through to
// the 404 after the response was already written.
//
// What it takes. Twenty names, every one of them already in scope where the block used to sit. Three
// are `server.js`'s own module-level helpers (`sendJson`, `readJsonBody`, `assertFeatureEnabled`) and
// cannot be imported from here without a cycle; the other seventeen are the factory's state - the
// Firebase bridge, the call and realtime engines, the flags, the logger, and the factory-local
// helpers this surface calls. The request-scoped values (the authenticated user, the effective user,
// the resolved path, the active ledger) arrive per call. Everything else is imported from the module
// that owns it, exactly as `server.js` imported it.
import { PRODUCT_ANALYTICS_EVENTS, usdCentsBucket } from '../productAnalytics.js';
import { ADMIN_PERMISSIONS, assertAdminPermission, hasAdminPermission } from '../authMiddleware.js';
import { CallEngineError } from '../callEngine.js';
import { analyzeLedgerForAbuse, MONITORED_ENTRY_TYPES, resolveMonitorConfig } from '../paymentsMonitor.js';
import { nextAdminCursor, parseAdminPage } from '../adminPaging.js';
import { adminLiveHostsLimit, listAdminLiveHosts } from '../adminLiveHosts.js';
import { takedownPaidMedia } from '../paidMediaTakedown.js';
import { privateChatIdFor, revokeRefundedPaidMedia } from '../paidMediaRefundRevoke.js';
import { isPurgeQueueId } from '../contentRetention.js';
import { resolveChatMediaReview } from '../chatMediaClearance.js';
import { reconcileLedgerFrom } from '../reconcileLedger.js';
import { handleAdminPermissionRoutes } from './adminPermissions.js';

export function createAdminRoutes({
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
}) {
  const dispatch = async ({ req, res, parsedUrl, method, pathname, effectiveUser, activeLedger, user }) => {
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
      // A payout decision, which happens on a screen the host never sees, so no client of theirs
      // could report it. The decision and the size only: the person, the bank and the reference stay
      // in the ledger (docs/PRODUCT_ANALYTICS.md, `payout_reviewed`).
      productAnalytics?.record(PRODUCT_ANALYTICS_EVENTS.PAYOUT_REVIEWED, {
        decision: String(result?.request?.status || '').toLowerCase(),
        amount_bucket: usdCentsBucket(result?.request?.usdEquivalentCents)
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
      // Who looked at which account, ids only, never the fields the lookup returned. The
      // lookup exists for a ban aimed at a uid, and the row is the only record of who ran it.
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
    // No admin route matched this path: the caller answers 404 exactly as it did when this was the
    // tail of the block.
    return false;
  };

  // The router. `!== false` rather than a truthiness test, because a handler that falls through
  // without returning answers undefined and that request was still handled.
  return async (ctx) => (await dispatch(ctx)) !== false;
}
