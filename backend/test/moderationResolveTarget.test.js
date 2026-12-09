// A MEDIA_QUOTA report filed against the delivered-paid scope is not a report about a person. The
// resolve route applied whatever action the body named to resolved.targetUserId, so a moderator
// could "SUSPEND_USER" a storage scope: 200, nobody suspended, and the report left the queue as if
// a breach had been closed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { DELIVERED_PAID_SCOPE } from '../src/mediaQuota.js';

async function boot() {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000, env: {} });
  const tokens = {
    mod_tok: { uid: 'mod_1', name: 'Mod', isAdmin: true, adminRole: 'MODERATION_ADMIN' }
  };
  const { server, getLedger } = createCallServer({
    env: {
      LIVEKIT_URL: 'wss://livekit.test.invalid',
      LIVEKIT_API_KEY: 'lk_key',
      LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
      ADMIN_ROLE_MAP: 'mod_1:MODERATION_ADMIN'
    },
    ledger,
    tokenVerifier: async (token) => tokens[token] || null,
    firebaseAdminBridge: {
      getDocument: async () => ({ exists: false, fields: {} }),
      setDocument: async () => ({ ok: true }),
      disableAndRevokeUser: async () => ({ ok: true })
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  // The gate reads the admin role from the ledger; the env map only names who may adopt one.
  seedLedgerAdminRolesSync(await getLedger(), { mod_1: 'MODERATION_ADMIN' });
  return {
    ledger,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => server.close(r))
  };
}

async function resolveReport(srv, reportId, actionTaken) {
  const res = await fetch(`${srv.baseUrl}/api/admin/reports/${encodeURIComponent(reportId)}/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer mod_tok' },
    // The status is sent explicitly: the route no longer supplies RESOLVED when the body leaves it
    // out, so a case that relies on it would be testing a decision nobody made.
    body: JSON.stringify({ status: 'RESOLVED', actionTaken })
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

test('a storage-scope report cannot be resolved as a suspension of a person', async () => {
  const srv = await boot();
  try {
    await srv.ledger.flagMediaQuota({
      uid: DELIVERED_PAID_SCOPE,
      objects: 6000,
      bytes: 10,
      limitObjects: 5000,
      limitBytes: 1e12
    });
    const queue = await srv.ledger.listModerationReports('PENDING_REVIEW');
    const report = queue.find((r) => r.targetUserId === DELIVERED_PAID_SCOPE);
    assert.ok(report, 'the ceiling report is in the queue');

    const suspended = await resolveReport(srv, report.id, 'SUSPEND_USER');
    assert.equal(suspended.status, 400);
    assert.equal(suspended.json.error, 'ACTION_NOT_APPLICABLE');

    const banned = await resolveReport(srv, report.id, 'BAN_USER');
    assert.equal(banned.status, 400);
    assert.equal(banned.json.error, 'ACTION_NOT_APPLICABLE');

    const stillQueued = await srv.ledger.listModerationReports('PENDING_REVIEW');
    assert.ok(
      stillQueued.some((r) => r.id === report.id),
      'the report is still open: a refusal must not record a decision'
    );

    // A resolution that does apply still works, so the guard is about the action and not the report.
    const resolved = await resolveReport(srv, report.id, 'REMOVE_MEDIA');
    assert.equal(resolved.status, 200);
  } finally {
    await srv.close();
  }
});
