// The permission catalogue, one admin's resolved grant, and the grant write.
//
// GET /api/admin/permissions/catalog, GET /api/admin/users/:uid/permissions and
// POST /api/admin/users/:uid/permissions. They live in a module of their own because `server.js` is
// cited by line number in 129 places in `docs/`, and a block of routes inserted in the middle of it
// moves every one of them; this file is cited by nothing.
import {
  ADMIN_PERMISSIONS,
  MONEY_ADMIN_PERMISSIONS,
  SUPER_ADMIN_EXCLUDED_PERMISSIONS,
  adminPermissionCatalog,
  adminRolePresets,
  assertAdminPermission,
  hasAdminPermission,
  normalizeAdminPermissions,
  resolveAdminPermissions
} from '../authMiddleware.js';
// The two constants that decide whether a named approver could have approved anything: the treasury
// uid, which is a ledger row rather than a person, and the gate's own rule for an account that
// cannot act. Imported rather than restated, so a rename or a new status is one decision.
import { PLATFORM_TREASURY_UID, assertAccountActive } from '../ledgerStore.js';

// Read from the server's own env first, exactly as ledgerStore reads it, so a test that boots the
// server with the flag set exercises this branch and a deployment's env var does too.
const twoPersonPayoutRequired = (env) => String(
  (env && env.PAYOUT_DESTINATION_TWO_PERSON !== undefined ? env.PAYOUT_DESTINATION_TWO_PERSON : process.env.PAYOUT_DESTINATION_TWO_PERSON) || ''
).trim().toLowerCase() === 'true';

const view = (targetUid, user) => {
  const adminRole = user.adminRole || 'NONE';
  const preset = adminRolePresets()[adminRole] || [];
  const resolved = resolveAdminPermissions(user);
  const explicit = normalizeAdminPermissions(user.adminPermissions);
  return {
    uid: targetUid,
    adminRole,
    explicit,
    resolved,
    preset,
    implicit: adminRole === 'SUPER_ADMIN' ? { excludes: SUPER_ADMIN_EXCLUDED_PERMISSIONS } : null,
    added: explicit ? resolved.filter((permission) => !preset.includes(permission)) : [],
    removed: explicit ? preset.filter((permission) => !resolved.includes(permission)) : []
  };
};

/**
 * Why a named uid could not have approved a grant, or null when it could.
 *
 * The two-person rule is a presence check, so the presence has to be an account that can act. The
 * platform treasury is a ledger row born SUPER_ADMIN (`ledgerStore.js:1041-1061`), which means it
 * holds ADMIN_ROLES_WRITE on paper while no account can ever authenticate as it: naming it was a way
 * to satisfy the rule with one person. A deleted, banned or suspended account is the same answer for
 * the same reason, so that half asks the gate's own predicate instead of restating the status list.
 */
const approverRefusal = (uid, row, callerUid) => {
  if (!row || !row.user) return 'UNKNOWN_APPROVER';
  if (uid === String(callerUid)) return 'SELF_APPROVAL';
  if (uid === PLATFORM_TREASURY_UID) return 'RESERVED_ACCOUNT';
  try {
    assertAccountActive(row.user);
  } catch {
    return 'ACCOUNT_CANNOT_ACT';
  }
  if (!hasAdminPermission(row.user, ADMIN_PERMISSIONS.ADMIN_ROLES_WRITE)) return 'MISSING_PERMISSION';
  return null;
};

/**
 * Handles the catalogue, the resolved grant for one admin, and the grant write. Returns true when it
 * answered, so the caller can `return` without knowing which paths these are.
 */
export async function handleAdminPermissionRoutes({ req, res, method, pathname, effectiveUser, ledger, sendJson, readJsonBody, env }) {
  if (method === 'GET' && pathname === '/api/admin/permissions/catalog') {
    // Any admin may read this: it is the list of permissions that exist and the preset each role
    // stands for, not who holds what. A panel that cannot render the catalogue cannot ask for a
    // grant, and the grant itself takes ADMIN_ROLES_WRITE on the route below.
    sendJson(res, 200, {
      permissions: adminPermissionCatalog(),
      roles: adminRolePresets(),
      superAdminExcluded: SUPER_ADMIN_EXCLUDED_PERMISSIONS
    });
    return true;
  }

  const targetMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/permissions$/);

  if (method === 'GET' && targetMatch) {
    // Reading a grant takes the permission that can change one: the list of what an admin may do is
    // the map of who can reach the money, so it is not readable by every staff account.
    assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.ADMIN_ROLES_WRITE);
    const targetUid = decodeURIComponent(targetMatch[1]);
    const target = await ledger.getUserGateStateReadOnly(targetUid);
    if (!target || !target.user) {
      sendJson(res, 404, { error: 'USER_NOT_FOUND', message: 'المستخدم غير موجود' });
      return true;
    }
    sendJson(res, 200, view(targetUid, target.user));
    return true;
  }

  if (method === 'POST' && targetMatch) {
    assertAdminPermission(effectiveUser, ADMIN_PERMISSIONS.ADMIN_ROLES_WRITE);
    const targetUid = decodeURIComponent(targetMatch[1]);
    const body = await readJsonBody(req);
    const requested = Array.isArray(body && body.permissions) ? body.permissions : null;
    if (!requested) {
      sendJson(res, 400, { error: 'INVALID_PERMISSIONS', message: 'قائمة الصلاحيات مطلوبة' });
      return true;
    }
    // A name the platform does not recognise is refused rather than dropped: a typo that silently
    // narrows is the defect this whole pass exists to catch, and it would look like it worked.
    const known = new Set(Object.values(ADMIN_PERMISSIONS));
    const unknown = requested.map((entry) => String(entry || '').trim().toUpperCase()).filter((entry) => entry && !known.has(entry));
    if (unknown.length > 0) {
      sendJson(res, 400, { error: 'UNKNOWN_PERMISSION', message: `صلاحيات غير معروفة: ${unknown.join(', ')}`, permissions: unknown });
      return true;
    }
    const next = normalizeAdminPermissions(requested) || [];

    const target = await ledger.getUserGateStateReadOnly(targetUid);
    if (!target || !target.user) {
      sendJson(res, 404, { error: 'USER_NOT_FOUND', message: 'المستخدم غير موجود' });
      return true;
    }

    // Anti-escalation, and it applies to the super admin through his implicit set too: he holds 21 of
    // the 22, so he cannot hand over PAYOUTS_IBAN_REVEAL individually. A role is still granted whole
    // by the role route - that is the owner staffing a function, and the panel says so.
    //
    // It is about what the change ADDS, not about the shape of the whole list. Comparing the resulting
    // list with the caller's set refused a finance admin's own list back to him - the one list the
    // panel displays - and the workaround, unchecking a permission, silently removed the IBAN.
    const callerHolds = new Set(resolveAdminPermissions(effectiveUser));
    const beforeResolved = target ? resolveAdminPermissions(target.user) : [];
    const escalation = next.filter((permission) => !beforeResolved.includes(permission) && !callerHolds.has(permission));
    if (escalation.length > 0) {
      sendJson(res, 403, {
        error: 'FORBIDDEN_PERMISSION_ESCALATION',
        message: `لا يمكنك منح صلاحية لا تملكها: ${escalation.join(', ')}`,
        permissions: escalation
      });
      return true;
    }

    const before = normalizeAdminPermissions(target.user.adminPermissions) || [];

    // A holder cannot take the key to the panel away from himself. The store also refuses the last
    // holder, which is the rule that survives a second super admin being demoted.
    if (String(targetUid) === String(effectiveUser.uid) && !next.includes(ADMIN_PERMISSIONS.ADMIN_ROLES_WRITE)) {
      sendJson(res, 409, {
        error: 'ADMIN_SELF_LOCKOUT_REFUSED',
        message: 'لا يمكنك إزالة صلاحية إدارة الأدوار عن نفسك: اطلب من إداري آخر أن يفعلها.'
      });
      return true;
    }

    // Two-person for the money permissions, while the flag is on. Off today (one admin), and the
    // branch is exercised in tests with the flag set rather than left to be discovered later.
    //
    // Both sides are the RESOLVED sets: `before` is the stored list, which is null for every preset
    // holder, so a check on it alone saw only what was being granted and let a removal of a money
    // permission through with no approver at all.
    const touchesMoney = [...next, ...beforeResolved].some((permission) => MONEY_ADMIN_PERMISSIONS.includes(permission));
    let approvedBy = null;
    if (touchesMoney && twoPersonPayoutRequired(env)) {
      // A presence check, not a signature: it proves a second holder of ADMIN_ROLES_WRITE exists and
      // was named, not that he approved. The real approval flow is a separate decision; this is the
      // seatbelt, and the audit row records the name it was given so the gap is visible.
      const approverUid = String((body && body.approvedBy) || '').trim();
      const approver = approverUid ? await ledger.getUserGateStateReadOnly(approverUid) : null;
      // A holder that cannot sign in is not a second person: the treasury row and a deleted, banned
      // or suspended account are refused here rather than counted as the approval.
      const refusal = approverUid ? approverRefusal(approverUid, approver, effectiveUser.uid) : 'NO_APPROVER';
      if (!refusal) approvedBy = approverUid;
      if (!approvedBy) {
        sendJson(res, 409, {
          error: 'PAYOUT_TWO_PERSON_REQUIRED',
          message: 'تغيير صلاحيات الدفع يحتاج موافقة إداري ثانٍ يحمل صلاحية إدارة الأدوار.',
          requiredApprover: true,
          approverRefused: refusal
        });
        return true;
      }
    }

    const result = await ledger.adminSetUserPermissions({ reviewerUid: effectiveUser.uid, targetUid, permissions: next, approvedBy });
    sendJson(res, 200, { ...view(targetUid, result.user), previous: result.previous });
    return true;
  }

  return false;
}
