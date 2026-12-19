/**
 * Moderation intake and review: the appeal a banned account can still reach, the admin list of
 * appeals, the decision on one appeal, and the report route.
 *
 * The appeal exemption is applied in server.js, because it has to be: it runs before dispatch, on
 * the account's status, so that a banned caller reaches exactly this one route and nothing else.
 * The route itself only files the request.
 */

import { ADMIN_PERMISSIONS, assertAdminPermission } from '../authMiddleware.js';
import { CallEngineError } from '../callEngine.js';
import { MODERATION_REPORTS_PER_DAY, URGENT_TARGETS_PER_HOUR, isChildSafetyReport } from '../ledgerStore.js';
import { REPORT_TRUST, evaluateReportTrust } from '../reportTrust.js';

/**
 * @param {object} deps
 * @param {object|null} deps.reportTrust `{ policy, relationshipBetween }` from src/reportTrust.js.
 *   Absent means no report can count toward the automatic ban, which is the safe direction: the
 *   report is still filed and queued.
 */
export function createModerationRoutes({ adminBridge, logger, metrics, readJsonBody, reportsLimiter, sendJson, reportTrust = null }) {
  const dispatch = async ({ activeLedger, effectiveUser, method, parsedUrl, pathname, req, res, user }) => {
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
      //
      // A verified reference is also the strongest relationship evidence there is: the chat id is the
      // two uids sorted, the route refuses anything else, and the message has to exist inside it. So
      // the one-tap report a person files from inside a chat always counts toward the automatic ban.
      let messageVerified = false;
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
        messageVerified = true;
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
      // Whether this report may count toward the automatic ban. The filing is unconditional - a
      // genuine report from a stranger is still worth a moderator - and this decides only whether it
      // moves a threshold that bans an account and the devices it has been seen on. src/reportTrust.js
      // holds the rule and why each signal can be trusted.
      const trust = await evaluateReportTrust({
        activeLedger,
        probe: reportTrust?.relationshipBetween || null,
        policy: reportTrust?.policy || REPORT_TRUST,
        reporterUid: user.uid,
        targetUid: body.targetUserId || null,
        chatId: body.chatId || null,
        messageVerified
      });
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
        lowTrust: spentAllowance || urgentQueued || (typeSaysUrgent !== reasonSaysUrgent),
        // Stored with the row: the threshold counts this report only when it is true, and the reason
        // it is false is what lets a moderator see that a flood is made of accounts that never met
        // the person they are reporting.
        countsTowardBan: trust.countsTowardBan,
        trustEvidence: trust.evidence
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

    // Nothing in this module matched: the caller answers 404 as it did when these
    // routes were the tail of a block in server.js.
    return false;
  };

  // The router. `!== false` rather than a truthiness test, because a handler that falls
  // through without returning answers undefined and that request was still handled.
  return async (ctx) => (await dispatch(ctx)) !== false;
}
