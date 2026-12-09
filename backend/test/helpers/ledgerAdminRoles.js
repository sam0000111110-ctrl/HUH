// Authority lives in the ledger: the gate reads the account's admin role from there, and a token
// claim is only a mirror of it. A fixture that grants admin by putting a claim on a token is
// testing the thing that was removed, so these helpers put the role where the server reads it.
export async function grantLedgerAdminRole(ledger, uid, adminRole = 'SUPER_ADMIN') {
  if (!ledger || !uid) return;
  const role = String(adminRole || 'NONE').toUpperCase();
  if (role === 'NONE') return;
  if (ledger.users instanceof Map) {
    if (!ledger.users.has(uid) && typeof ledger._ensureUserSync === 'function') {
      ledger._ensureUserSync({ uid, displayName: uid, email: `${uid}@test.local` });
    }
    const user = ledger.users.get(uid);
    if (user) {
      user.adminRole = role;
      user.isAdmin = true;
    }
    return;
  }
  if (ledger.pool && typeof ledger.pool.query === 'function') {
    await ledger.pool.query('UPDATE users SET admin_role = $2, is_admin = TRUE WHERE uid = $1', [uid, role]);
  }
}

export async function seedLedgerAdminRoles(ledger, roles = {}) {
  for (const [uid, role] of Object.entries(roles)) {
    await grantLedgerAdminRole(ledger, uid, role);
  }
}

/** The memory store's role write is synchronous, so a sync fixture can seed without turning async. */
export function seedLedgerAdminRolesSync(ledger, roles = {}) {
  if (!(ledger && ledger.users instanceof Map)) return;
  for (const [uid, role] of Object.entries(roles)) {
    const clean = String(role || 'NONE').toUpperCase();
    if (clean === 'NONE') continue;
    if (!ledger.users.has(uid) && typeof ledger._ensureUserSync === 'function') {
      ledger._ensureUserSync({ uid, displayName: uid, email: `${uid}@test.local` });
    }
    const user = ledger.users.get(uid);
    if (user) {
      user.adminRole = clean;
      user.isAdmin = true;
    }
  }
}
