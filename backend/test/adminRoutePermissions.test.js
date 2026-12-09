// H139 and H140: two admin routes answered to the wrong authority.
//
// H140: POST /api/admin/users/:uid/roles asked only for AGENCY_ROLES_WRITE when the body carried a
// commission, and AGENCY_MANAGER holds that permission - so an agency manager could re-price any
// host, or themselves, up to the 75% ceiling, and the gift split reads the recipient's own percent
// first. The sibling route that sets an agency sub-agent's rate already treats a commission as a
// money term that only the platform admin may touch; this makes the two agree.
//
// H139: GET /api/admin/call-telemetry/summary was the one admin route with no permission check, so
// any admin role - including the customer-side agency manager - could read it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

const BANK_KEY = 'b'.repeat(64);

function startServer() {
  const ledger = new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: BANK_KEY } });
  // The gate reads the admin role from the ledger, so the fixture puts it there: a claim on a
  // token is a mirror of this, not the source of it.
  seedLedgerAdminRolesSync(ledger, {
    agency_1: 'AGENCY_MANAGER',
    fin_1: 'FINANCE_ADMIN',
    super_1: 'SUPER_ADMIN',
    mod_1: 'MODERATION_ADMIN'
  });
  const env = {
    NODE_ENV: 'test',
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    BANK_ENCRYPTION_KEY: BANK_KEY
  };
  const tokens = {
    'session:agency': { uid: 'agency_1', name: 'Agency', email: 'agency@huh.app', isAdmin: true, adminRole: 'AGENCY_MANAGER' },
    'session:finance': { uid: 'fin_1', name: 'Finance', email: 'fin@huh.app', isAdmin: true, adminRole: 'FINANCE_ADMIN' },
    'session:super': { uid: 'super_1', name: 'Super', email: 'super@huh.app', isAdmin: true, adminRole: 'SUPER_ADMIN' },
    'session:mod': { uid: 'mod_1', name: 'Mod', email: 'mod@huh.app', isAdmin: true, adminRole: 'MODERATION_ADMIN' }
  };
  const tokenVerifier = async (token) => tokens[token] || null;
  const { server } = createCallServer({ env, ledger, tokenVerifier });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, ledger, url: `http://127.0.0.1:${server.address().port}` })));
}

async function postRoles(url, token, targetUid, body) {
  const res = await fetch(`${url}/api/admin/users/${targetUid}/roles`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

async function getTelemetry(url, token) {
  const res = await fetch(`${url}/api/admin/call-telemetry/summary?hours=24`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('H140: an agency manager cannot set a host commission through the roles route', async () => {
  const { server, ledger, url } = await startServer();
  try {
    await ledger.ensureUser({ uid: 'host_x', displayName: 'Host X' });
    const res = await postRoles(url, 'session:agency', 'host_x', { hostCommissionPercent: 75, agentCommissionPercent: 20 });
    assert.equal(res.status, 403, `expected 403, got ${res.status} ${JSON.stringify(res.json)}`);
    const { user } = await ledger.getWalletSummary('host_x');
    assert.notEqual(user.hostCommissionPercent, 75, 'the refused change must not have landed');
  } finally {
    server.close();
  }
});

test('H140: the same agency manager can still do the job the role exists for', async () => {
  const { server, ledger, url } = await startServer();
  try {
    await ledger.ensureUser({ uid: 'agent_y', displayName: 'Agent Y' });
    // Promoting an agent inside the agency is the job the role exists for. Setting the agency name
    // is not, because that names whose book the account sits in, and the store now compares it.
    const res = await postRoles(url, 'session:agency', 'agent_y', { isAgent: true });
    assert.equal(res.status, 200, `agency bookkeeping must still work, got ${res.status} ${JSON.stringify(res.json)}`);
  } finally {
    server.close();
  }
});

test('H140: the platform admin can still set a commission', async () => {
  const { server, ledger, url } = await startServer();
  try {
    await ledger.ensureUser({ uid: 'host_z', displayName: 'Host Z' });
    const res = await postRoles(url, 'session:super', 'host_z', { hostCommissionPercent: 60, agentCommissionPercent: 20 });
    assert.equal(res.status, 200, `super admin must keep the power, got ${res.status} ${JSON.stringify(res.json)}`);
    const { user } = await ledger.getWalletSummary('host_z');
    assert.equal(user.hostCommissionPercent, 60);
  } finally {
    server.close();
  }
});

test('H139: call telemetry takes CALLS_READ, so the agency manager is refused and finance is not', async () => {
  const { server, url } = await startServer();
  try {
    const agency = await getTelemetry(url, 'session:agency');
    assert.equal(agency.status, 403, `agency manager must not read platform telemetry, got ${agency.status}`);
    const finance = await getTelemetry(url, 'session:finance');
    assert.equal(finance.status, 200, `finance holds CALLS_READ, got ${finance.status} ${JSON.stringify(finance.json)}`);
    const mod = await getTelemetry(url, 'session:mod');
    assert.equal(mod.status, 403, 'moderation does not hold CALLS_READ');
  } finally {
    server.close();
  }
});
