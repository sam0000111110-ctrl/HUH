// Who may act on whom, in one place both stores call through.
//
// The memory store and the Postgres twin carried the same gaps, and a guard that only one store has
// is a guard that does not exist in production. So the rules live here as pure functions over the
// reviewer's role, the target's role and the report's parties, and each store calls them.
import { CallEngineError } from './callEngine.js';

/**
 * Platform admin authority, highest first. Agency managers and hosts are business roles, not
 * platform authority, so they rank zero here: a moderator may still suspend one of them.
 */
const ADMIN_AUTHORITY = Object.freeze({ SUPER_ADMIN: 2, FINANCE_ADMIN: 1, MODERATION_ADMIN: 1 });

export function adminAuthorityOf(role) {
  const key = String(role || '').trim().toUpperCase();
  return ADMIN_AUTHORITY[key] || 0;
}

/**
 * A status change is refused when the reviewer is the target, and when the target holds platform
 * admin authority at or above the reviewer's. That is what stops the role below from locking out the
 * role above it: a moderation admin cannot suspend a super admin, and no admin can act on another
 * admin at their own level. A super admin may act on every admin below it.
 */
export function assertCanChangeUserStatus({ reviewerUid, reviewerAdminRole, targetUid, targetAdminRole }) {
  if (!reviewerUid) throw new CallEngineError('REVIEWER_REQUIRED', 'المراجع مطلوب', 400);
  if (!targetUid) throw new CallEngineError('TARGET_REQUIRED', 'الحساب المستهدف مطلوب', 400);
  if (String(reviewerUid) === String(targetUid)) {
    throw new CallEngineError('SELF_STATUS_CHANGE', 'لا يمكنك تغيير حالة حسابك بنفسك', 403);
  }
  const targetAuthority = adminAuthorityOf(targetAdminRole);
  if (targetAuthority > 0 && targetAuthority >= adminAuthorityOf(reviewerAdminRole)) {
    throw new CallEngineError('TARGET_OUTRANKS_REVIEWER', 'لا يمكن تعديل حالة إداري في مستواك أو أعلى', 403);
  }
}

/** The closed set a moderation decision may name, so a free string cannot become an action. */
export const MODERATION_REPORT_STATUSES = new Set(['RESOLVED', 'DISMISSED', 'ESCALATED']);
export const MODERATION_REPORT_ACTIONS = new Set([
  'NONE', 'WARNING', 'REMOVE_MEDIA', 'END_STREAM', 'SUSPEND_HOST', 'SUSPEND_USER', 'BAN_USER'
]);
export const BAN_OR_SUSPEND_ACTIONS = new Set(['SUSPEND_USER', 'BAN_USER']);

export function normalizeModerationResolution({ status = 'RESOLVED', actionTaken = 'WARNING' } = {}) {
  const nextStatus = String(status || '').trim().toUpperCase();
  const nextAction = String(actionTaken || '').trim().toUpperCase();
  if (!MODERATION_REPORT_STATUSES.has(nextStatus)) {
    throw new CallEngineError('INVALID_REPORT_STATUS', 'حالة البلاغ غير معروفة', 400);
  }
  if (!MODERATION_REPORT_ACTIONS.has(nextAction)) {
    throw new CallEngineError('INVALID_REPORT_ACTION', 'الإجراء على البلاغ غير معروف', 400);
  }
  return { status: nextStatus, actionTaken: nextAction };
}

/** Nobody decides a report about themselves, and nobody decides the report they filed. */
export function assertCanResolveReport({ reviewerUid, targetUid = null, reporterUid = null }) {
  if (targetUid && String(reviewerUid) === String(targetUid)) {
    throw new CallEngineError('SELF_MODERATION', 'لا يمكنك البت في بلاغ ضد حسابك', 403);
  }
  if (reporterUid && String(reviewerUid) === String(reporterUid)) {
    throw new CallEngineError('SELF_MODERATION', 'لا يمكنك البت في بلاغ قدّمته بنفسك', 403);
  }
}

export function statusForModerationAction(actionTaken) {
  return actionTaken === 'BAN_USER' ? 'BANNED' : 'SUSPENDED';
}
