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
    if (!user) {
      throw new Error(`grantLedgerAdminRole: no users row for ${uid}, and the memory store's _ensureUserSync did not make one`);
    }
    user.adminRole = role;
    user.isAdmin = true;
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
    if (!user) {
      throw new Error(`seedLedgerAdminRolesSync: no users row for ${uid}, and the memory store's _ensureUserSync did not make one`);
    }
    user.adminRole = clean;
    user.isAdmin = true;
  }
}

// A reviewer with no authority, created explicitly.
//
// Six test files used to get one by naming a uid with no row on a status change: the change minted
// the reviewer, and the test then acted as if it had made an account. That is the defect #904 fixed,
// so the fixture makes the row itself. It goes through the public ensureUser rather than the private
// _ensureUserSync that grantLedgerAdminRole above leans on, and it reads the row back: a helper that
// silently became a no-op would put all six tests back on the minting path without failing.
export async function ensureTestReviewer(ledger, uid, { email = '' } = {}) {
  if (!ledger || typeof ledger.ensureUser !== 'function') {
    throw new Error('ensureTestReviewer needs a ledger with ensureUser');
  }
  if (!uid) throw new Error('ensureTestReviewer needs a uid');
  const id = String(uid);
  const created = await ledger.ensureUser({ uid: id, displayName: id, email: email || `${id}@test.local` });
  // The store's own answer first: a fake pool in a SQL-parity test counts every statement, so the
  // helper must not add one it did not ask for. The map or a plain SELECT is the fallback.
  const answered = Boolean(created && created.user && String(created.user.uid) === id);
  if (!answered && !(await hasUsersRow(ledger, id))) {
    throw new Error(`ensureTestReviewer: no users row for ${id} after ensureUser`);
  }
  return ledger.users instanceof Map ? ledger.users.get(id) : null;
}

async function hasUsersRow(ledger, uid) {
  if (ledger.users instanceof Map) return ledger.users.has(uid);
  if (ledger.pool && typeof ledger.pool.query === 'function') {
    const r = await ledger.pool.query('SELECT 1 FROM users WHERE uid = $1', [uid]);
    return Number(r.rowCount || 0) > 0;
  }
  throw new Error('ensureTestReviewer cannot read this ledger: no users map and no pool');
}
