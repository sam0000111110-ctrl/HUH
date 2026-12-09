// Sam's decision (6 December 2026): the full IBAN on a payout request is Finance Admin only.
// Super admin and agency manager never see it. The list always shows the mask; the full number is
// one request at a time, behind a fresh sign-in, and every reveal is written to the audit log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { ADMIN_PERMISSIONS, hasAdminPermission } from '../src/authMiddleware.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

const BANK_KEY = 'b'.repeat(64);
const PLAIN_IBAN = 'EG380019000500000000263180002';
const NOW = 1_760_000_000_000;

function startServer() {
  const ledger = new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: BANK_KEY }, nowProvider: () => NOW });
  // Authority lives in the ledger, so the fixture puts the admin role there rather than on
  // a token: the token claim is a mirror of this, not the source of it.
  seedLedgerAdminRolesSync(ledger, {
  fin_1: 'FINANCE_ADMIN',
  super_1: 'SUPER_ADMIN',
  agency_1: 'AGENCY_MANAGER',
  someone_else: 'FINANCE_ADMIN',
  f: 'FINANCE_ADMIN',
  s: 'SUPER_ADMIN',
  a: 'AGENCY_MANAGER'
  });
  const env = {
    NODE_ENV: 'test',
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    BANK_ENCRYPTION_KEY: BANK_KEY,
    PAYOUTS_ENABLED: 'true',
    PAYOUT_SETTLEMENT_HOLD_HOURS: '0',
    ADMIN_REAUTH_MAX_AGE_SECONDS: '300'
  };
  // Fresh sign-in tokens carry when the operator actually authenticated.
  const tokens = {
    'session:finance': { uid: 'fin_1', name: 'Finance', email: 'fin@huh.app', isAdmin: true, adminRole: 'FINANCE_ADMIN' },
    'session:super': { uid: 'super_1', name: 'Super', email: 'super@huh.app', isAdmin: true, adminRole: 'SUPER_ADMIN' },
    'session:agency': { uid: 'agency_1', name: 'Agency', email: 'agency@huh.app', isAdmin: true, adminRole: 'AGENCY_MANAGER' },
    'reauth:fresh': { uid: 'fin_1', name: 'Finance', email: 'fin@huh.app', isAdmin: true, adminRole: 'FINANCE_ADMIN', authenticatedAtMs: Date.now() - 10_000 },
    'reauth:stale': { uid: 'fin_1', name: 'Finance', email: 'fin@huh.app', isAdmin: true, adminRole: 'FINANCE_ADMIN', authenticatedAtMs: Date.now() - 3_600_000 },
    'reauth:other': { uid: 'someone_else', name: 'Other', email: 'o@huh.app', isAdmin: true, adminRole: 'FINANCE_ADMIN', authenticatedAtMs: Date.now() - 10_000 }
  };
  const tokenVerifier = async (token) => tokens[token] || null;
  const { server } = createCallServer({ env, ledger, tokenVerifier });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, ledger, url: `http://127.0.0.1:${server.address().port}` })));
}

async function seedPayoutRequest(ledger) {
  const { user, wallet } = ledger._ensureUserSync({ uid: 'host_1' });
  user.ageVerified = true;
  user.ageVerificationStatus = 'VERIFIED';
  user.isHost = true;
  user.hostStatus = 'APPROVED';
  wallet.hostEarningsCoins = 5_000;
  // The payout path reads the withdrawable subset now, so a seeded balance has to seed both.
  wallet.hostEarningsWithdrawableCoins = 5_000;
  wallet.totalEarnedCoins = 5_000;
  const created = await ledger.createPayoutRequest({
    uid: 'host_1',
    amountCoins: 500,
    payoutMethod: 'BANK_TRANSFER',
    bankAccountHolder: 'هدى أحمد',
    bankName: 'بنك مصر',
    ibanOrAccount: PLAIN_IBAN
  });
  return created.request.id;
}

function reveal(url, requestId, sessionToken, reauthToken) {
  return fetch(`${url}/api/admin/payouts/${requestId}/reveal-iban`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${sessionToken}`,
      ...(reauthToken ? { 'x-reauth-token': reauthToken } : {})
    }
  }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
}

test('the permission matrix gives the IBAN reveal to finance only', () => {
  const finance = { uid: 'f', adminRole: 'FINANCE_ADMIN', isAdmin: true };
  const superAdmin = { uid: 's', adminRole: 'SUPER_ADMIN', isAdmin: true };
  const agency = { uid: 'a', adminRole: 'AGENCY_MANAGER', isAdmin: true };
  assert.equal(hasAdminPermission(finance, ADMIN_PERMISSIONS.PAYOUTS_IBAN_REVEAL), true);
  assert.equal(hasAdminPermission(superAdmin, ADMIN_PERMISSIONS.PAYOUTS_IBAN_REVEAL), false, 'super admin must not get the IBAN');
  assert.equal(hasAdminPermission(agency, ADMIN_PERMISSIONS.PAYOUTS_IBAN_REVEAL), false);
  assert.equal(hasAdminPermission(superAdmin, ADMIN_PERMISSIONS.PAYOUTS_REVIEW), true, 'everything else still works');
});

test('super admin and agency manager get 403 on the IBAN reveal', async () => {
  const { server, ledger, url } = await startServer();
  try {
    const requestId = await seedPayoutRequest(ledger);
    const asSuper = await reveal(url, requestId, 'session:super', 'reauth:fresh');
    assert.equal(asSuper.status, 403);
    assert.equal(asSuper.json.error, 'FORBIDDEN_ROLE_SCOPE');
    const asAgency = await reveal(url, requestId, 'session:agency', 'reauth:fresh');
    assert.equal(asAgency.status, 403);
  } finally {
    server.close();
  }
});

test('the reveal needs a fresh sign-in, not just the session', async () => {
  const { server, ledger, url } = await startServer();
  try {
    const requestId = await seedPayoutRequest(ledger);

    const noReauth = await reveal(url, requestId, 'session:finance', null);
    assert.equal(noReauth.status, 403);
    assert.equal(noReauth.json.error, 'REAUTH_REQUIRED');

    const stale = await reveal(url, requestId, 'session:finance', 'reauth:stale');
    assert.equal(stale.status, 403);
    assert.equal(stale.json.error, 'REAUTH_REQUIRED');

    const otherUser = await reveal(url, requestId, 'session:finance', 'reauth:other');
    assert.equal(otherUser.status, 403, 'the re-auth token has to belong to the same operator');
    assert.equal(otherUser.json.error, 'REAUTH_REQUIRED');
  } finally {
    server.close();
  }
});

test('finance gets the full number once, and the reveal is audited without the value', async () => {
  const { server, ledger, url } = await startServer();
  try {
    const requestId = await seedPayoutRequest(ledger);
    const res = await reveal(url, requestId, 'session:finance', 'reauth:fresh');
    assert.equal(res.status, 200);
    assert.equal(res.json.iban, PLAIN_IBAN);
    assert.ok(res.json.ibanMasked.endsWith(PLAIN_IBAN.slice(-4)));
    assert.notEqual(res.json.ibanMasked, res.json.iban, 'the default display stays masked');

    const audit = ledger.auditLogs.filter((row) => row.action === 'PAYOUT_IBAN_REVEALED');
    assert.equal(audit.length, 1, 'exactly one audit row per reveal');
    assert.equal(audit[0].actorUid, 'fin_1');
    assert.equal(audit[0].targetId, requestId);
    const details = JSON.stringify(audit[0].details);
    assert.ok(!details.includes(PLAIN_IBAN), 'the audit row must not carry the account number');
    assert.ok(details.includes(PLAIN_IBAN.slice(-4)), 'it records the last four for reconciliation');

    // A second reveal is a second audited look, not a silent repeat.
    const again = await reveal(url, requestId, 'session:finance', 'reauth:fresh');
    assert.equal(again.status, 200);
    assert.equal(ledger.auditLogs.filter((row) => row.action === 'PAYOUT_IBAN_REVEALED').length, 2);
  } finally {
    server.close();
  }
});

test('the payout list never carries the full number, for any admin role', async () => {
  const { server, ledger, url } = await startServer();
  try {
    await seedPayoutRequest(ledger);
    for (const [token, expected] of [['session:finance', 200], ['session:super', 200], ['session:agency', 403]]) {
      const res = await fetch(`${url}/api/admin/payouts`, { headers: { Authorization: `Bearer ${token}` } });
      const body = await res.text();
      assert.equal(res.status, expected, `${token} list status`);
      assert.ok(!body.includes(PLAIN_IBAN), `${token} list must not contain the IBAN`);
    }
    // And the owner's own list is masked too.
    const own = await fetch(`${url}/api/payouts`, { headers: { Authorization: 'Bearer session:finance' } });
    const ownBody = await own.text();
    assert.ok(!ownBody.includes(PLAIN_IBAN));
  } finally {
    server.close();
  }
});
