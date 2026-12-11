// The permission catalogue, and the resolved grant for one admin.
//
// Two reads, no writes: the write path is the role route that already exists, and phase 2 of the
// panel adds the grant endpoint on top of this. They live in a module of their own because
// `server.js` is cited by line number in 129 places in `docs/`, and a block of routes inserted in
// the middle of it moves every one of them; this file is cited by nothing.
import {
  ADMIN_PERMISSIONS,
  SUPER_ADMIN_EXCLUDED_PERMISSIONS,
  adminPermissionCatalog,
  adminRolePresets,
  assertAdminPermission,
  normalizeAdminPermissions,
  resolveAdminPermissions
} from '../authMiddleware.js';

/**
 * Handles `GET /api/admin/permissions/catalog` and `GET /api/admin/users/:uid/permissions`.
 * Returns true when it answered, so the caller can `return` without knowing which paths these are.
 */
export async function handleAdminPermissionRoutes({ res, method, pathname, effectiveUser, ledger, sendJson }) {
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
    const adminRole = target.user.adminRole || 'NONE';
    const preset = adminRolePresets()[adminRole] || [];
    const resolved = resolveAdminPermissions(target.user);
    const explicit = normalizeAdminPermissions(target.user.adminPermissions);
    sendJson(res, 200, {
      uid: targetUid,
      adminRole,
      // Null means "never granted individually": the role's preset is what applies, which is every
      // admin today. The panel shows that as "from the role", not as an empty list.
      explicit,
      resolved,
      preset,
      implicit: adminRole === 'SUPER_ADMIN' ? { excludes: SUPER_ADMIN_EXCLUDED_PERMISSIONS } : null,
      added: explicit ? resolved.filter((permission) => !preset.includes(permission)) : [],
      removed: explicit ? preset.filter((permission) => !resolved.includes(permission)) : []
    });
    return true;
  }

  return false;
}
