// H141: the ledger's conservation verifier was a library called only from tests, so production
// drift was invisible until a user complained. These tests prove the verifier catches a corrupted
// snapshot, that the admin route runs it, and that the route answers to the audit permission.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { reconcileLedgerSnapshot } from '../src/reconcileLedger.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

const BANK_KEY = 'b'.repeat(64);

function startServer() {
  const ledger = new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: BANK_KEY } });
  // The gate reads the admin role from the ledger, so the fixture puts it there: a claim on a
  // token is a mirror of this, not the source of it.
  seedLedgerAdminRolesSync(ledger, {
    fin_1: 'FINANCE_ADMIN'
  });
  const env = {
    NODE_ENV: 'test',
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    BANK_ENCRYPTION_KEY: BANK_KEY,
    // The daily pass is exercised by its own code path, not by a timer inside a test server.
    LEDGER_RECONCILE_ENABLED: 'false'
  };
  const tokens = {
    'session:finance': { uid: 'fin_1', name: 'Finance', email: 'fin@huh.app', isAdmin: true, adminRole: 'FINANCE_ADMIN' },
    'session:user': { uid: 'user_1', name: 'User', email: 'u@huh.app', isAdmin: false, adminRole: 'NONE' }
  };
  const tokenVerifier = async (token) => tokens[token] || null;
  const { server } = createCallServer({ env, ledger, tokenVerifier });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, ledger, url: `http://127.0.0.1:${server.address().port}` })));
}

async function reconcile(url, token) {
  const res = await fetch(`${url}/api/admin/ledger/reconcile`, { headers: { Authorization: `Bearer ${token}` } });
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('a wallet that does not match its own ledger replay is reported, not passed', async () => {
  const { server, ledger, url } = await startServer();
  try {
    await ledger.ensureUser({ uid: 'drift_1', displayName: 'Drift' });
    // Five coins that no ledger entry ever created: exactly the drift this verifier exists for.
    ledger.wallets.get('drift_1').pointsBalance += 5;
    const res = await reconcile(url, 'session:finance');
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, false, 'a balance with no ledger entry behind it must fail the check');
    assert.ok(res.json.discrepancyCount > 0);
    assert.ok(
      res.json.discrepancies.some((d) => d.includes('drift_1') && d.includes('pointsBalance')),
      `expected a pointsBalance discrepancy for drift_1, got ${JSON.stringify(res.json.discrepancies)}`
    );
  } finally {
    server.close();
  }
});

test('a clean ledger reports ok, so the check is not just always red', async () => {
  const { server, ledger, url } = await startServer();
  try {
    await ledger.ensureUser({ uid: 'clean_1', displayName: 'Clean' });
    const res = await reconcile(url, 'session:finance');
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true, JSON.stringify(res.json.discrepancies || []));
  } finally {
    server.close();
  }
});

test('the route answers to AUDIT_LOGS_READ', async () => {
  const { server, url } = await startServer();
  try {
    // Every staff role holds AUDIT_LOGS_READ, so the refusal case is a plain signed-in user: the
    // route is not readable by the people whose money it is.
    const plain = await reconcile(url, 'session:user');
    assert.equal(plain.status, 403, 'a non-admin must not read the ledger reconciliation');
    const finance = await reconcile(url, 'session:finance');
    assert.equal(finance.status, 200);
  } finally {
    server.close();
  }
});

test('the verifier itself: coins in a bucket with no entry behind them break conservation', () => {
  // The wallet replay matches its own POINTS entries, so only the global check can catch this: the
  // platform bucket holds 3 coins that no mint ever created.
  const report = reconcileLedgerSnapshot({
    wallets: [{ uid: 'w1', pointsBalance: 10, debtCoins: 0, heldCoins: 0, hostEarningsCoins: 0, subAgentsEarningsCoins: 0, reservedPayoutCoins: 0, platformRevenueCoins: 3, totalAccumulatedPoints: 0, totalPointsSpent: 0 }],
    ledgerEntries: [{ uid: 'w1', bucket: 'POINTS', delta: 10, entryType: 'DAILY_FREE' }],
    holds: [],
    payoutRequests: []
  });
  assert.equal(report.ok, false);
  assert.ok(report.discrepancies.some((d) => d.includes('conservation')), JSON.stringify(report.discrepancies));
});
