// Who holds which power. Two things were wrong in the matrix: money moved under a moderation
// permission, and a role that needs its own trail could read every audit row on the platform.
//
// Decisions (not questions): deciding a refund and sweeping buyers need PAYOUTS_REVIEW, because they
// pay money out. Removing content stays with REPORTS_MODERATION, and the takedown route honours a
// refund only when the caller also holds PAYOUTS_REVIEW. AUDIT_LOGS_READ comes off AGENCY_MANAGER and
// MODERATION_ADMIN and stays with SUPER_ADMIN and FINANCE_ADMIN, and the same for the ledger
// reconcile route, which asserts the same permission.
import test from 'node:test';
import assert from 'node:assert/strict';
import { hasAdminPermission, ADMIN_PERMISSIONS, ADMIN_ROLES } from '../src/authMiddleware.js';
import { createCallServer } from '../src/server.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const as = (adminRole) => ({ uid: `who_${adminRole}`, adminRole });
const can = (role, permission) => hasAdminPermission(as(role), permission);

test('refund money is not a moderation permission', () => {
  assert.equal(can(ADMIN_ROLES.MODERATION_ADMIN, ADMIN_PERMISSIONS.PAYOUTS_REVIEW), false);
  assert.equal(can(ADMIN_ROLES.FINANCE_ADMIN, ADMIN_PERMISSIONS.PAYOUTS_REVIEW), true);
  assert.equal(can(ADMIN_ROLES.SUPER_ADMIN, ADMIN_PERMISSIONS.PAYOUTS_REVIEW), true);
  assert.equal(can(ADMIN_ROLES.AGENCY_MANAGER, ADMIN_PERMISSIONS.PAYOUTS_REVIEW), false);
  // Content removal is still moderation's.
  assert.equal(can(ADMIN_ROLES.MODERATION_ADMIN, ADMIN_PERMISSIONS.REPORTS_MODERATION), true);
  assert.equal(can(ADMIN_ROLES.FINANCE_ADMIN, ADMIN_PERMISSIONS.REPORTS_MODERATION), false);
});

test('the audit trail is not readable by the roles that act in it', () => {
  assert.equal(can(ADMIN_ROLES.AGENCY_MANAGER, ADMIN_PERMISSIONS.AUDIT_LOGS_READ), false);
  assert.equal(can(ADMIN_ROLES.MODERATION_ADMIN, ADMIN_PERMISSIONS.AUDIT_LOGS_READ), false);
  assert.equal(can(ADMIN_ROLES.FINANCE_ADMIN, ADMIN_PERMISSIONS.AUDIT_LOGS_READ), true);
  assert.equal(can(ADMIN_ROLES.SUPER_ADMIN, ADMIN_PERMISSIONS.AUDIT_LOGS_READ), true);
});

async function startServer() {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  const env = {
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    ANDROID_PACKAGE_NAME: 'com.aistudio.ayer.live',
    PAID_MEDIA_ENABLED: 'true',
    PAID_MEDIA_TAKEDOWN_REFUND_ENABLED: 'true'
  };
  const tokenVerifier = async (token) => {
    const role = token.startsWith('u:') ? token.slice(2) : null;
    return role ? { uid: `who_${role}`, name: role, email: `${role}@example.com`, adminRole: role } : null;
  };
  // The gate reads the admin role from the ledger; the matrix used to hand it in on the token.
  seedLedgerAdminRolesSync(ledger, Object.fromEntries(Object.values(ADMIN_ROLES).map((r) => [`who_${r}`, r])));
  const { server } = createCallServer({ env, ledger, tokenVerifier });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, role, body = null) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer u:${role}` },
      ...(body !== null ? { body: JSON.stringify(body) } : {})
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  return { call, close: () => new Promise((r) => server.close(r)) };
}

test('the refund queue and the buyer sweep refuse a moderator and answer finance', async () => {
  const srv = await startServer();
  try {
    const queueAsModerator = await srv.call('GET', '/api/admin/paid-media/refunds', ADMIN_ROLES.MODERATION_ADMIN);
    assert.equal(queueAsModerator.status, 403, JSON.stringify(queueAsModerator.json));
    assert.equal(queueAsModerator.json.error, 'FORBIDDEN_ROLE_SCOPE');

    const sweepAsModerator = await srv.call('POST', '/api/admin/paid-media/refund-buyers', ADMIN_ROLES.MODERATION_ADMIN, { messageId: 'm1' });
    assert.equal(sweepAsModerator.status, 403);
    assert.equal(sweepAsModerator.json.error, 'FORBIDDEN_ROLE_SCOPE');

    const decideAsModerator = await srv.call('POST', '/api/admin/paid-media/refunds/decide', ADMIN_ROLES.MODERATION_ADMIN, { requestId: 'r1', refundType: 'GOODWILL', approve: true });
    assert.equal(decideAsModerator.status, 403);

    const queueAsFinance = await srv.call('GET', '/api/admin/paid-media/refunds', ADMIN_ROLES.FINANCE_ADMIN);
    assert.equal(queueAsFinance.status, 200, JSON.stringify(queueAsFinance.json));
  } finally {
    await srv.close();
  }
});

test('the audit log and the ledger reconcile refuse the roles that were reading them', async () => {
  const srv = await startServer();
  try {
    for (const role of [ADMIN_ROLES.MODERATION_ADMIN, ADMIN_ROLES.AGENCY_MANAGER]) {
      const logs = await srv.call('GET', '/api/admin/audit-logs', role);
      assert.equal(logs.status, 403, `${role} reading the audit log: ${JSON.stringify(logs.json)}`);
      const reconcile = await srv.call('GET', '/api/admin/ledger/reconcile', role);
      assert.equal(reconcile.status, 403, `${role} reconciling the ledger: ${JSON.stringify(reconcile.json)}`);
    }
    const financeLogs = await srv.call('GET', '/api/admin/audit-logs', ADMIN_ROLES.FINANCE_ADMIN);
    assert.equal(financeLogs.status, 200, JSON.stringify(financeLogs.json));
    const financeReconcile = await srv.call('GET', '/api/admin/ledger/reconcile', ADMIN_ROLES.FINANCE_ADMIN);
    assert.equal(financeReconcile.status, 200, JSON.stringify(financeReconcile.json));
  } finally {
    await srv.close();
  }
});
