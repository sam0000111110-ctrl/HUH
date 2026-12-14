// The agent badge, and the admin route that pays an agent.
//
// The badge is a claim about a person, so it is derived on the server from the account row and the
// program flag, and every screen reads that one answer. With the program off no account carries one,
// which is what "flag off is today's behaviour" means for a field that would otherwise appear on
// every profile.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { createCallServer } from '../src/server.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

const BASE_ENV = {
  LIVEKIT_URL: 'wss://test.livekit.local',
  LIVEKIT_API_KEY: 'lk',
  LIVEKIT_API_SECRET: 'lk-test',
  BANK_ENCRYPTION_KEY: 'k'.repeat(32)
};

async function storeWithAccounts({ enabled = true } = {}) {
  const store = new MemoryLedgerStore({
    nowProvider: () => 1_750_000_000_000,
    env: { ...BASE_ENV, ...(enabled ? { AGENT_REWARDS_ENABLED: 'true' } : {}) }
  });
  seedLedgerAdminRolesSync(store, { admin_super: 'SUPER_ADMIN', admin_fin: 'FINANCE_ADMIN' });
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_super', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'agent_1', isAgent: true
  });
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_super', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'user_1', isHost: false
  });
  return store;
}

test('the badge is on the agent\'s public profile and absent from a user\'s', async () => {
  const store = await storeWithAccounts();
  const agent = await store.getPublicProfile('agent_1');
  assert.deepEqual(agent.badge, { kind: 'AGENT' });
  const user = await store.getPublicProfile('user_1');
  assert.equal('badge' in user, false, 'a user has no badge key at all, not a false one');
});

test('with the program off no account carries a badge', async () => {
  const store = await storeWithAccounts({ enabled: false });
  const agent = await store.getPublicProfile('agent_1');
  assert.equal('badge' in agent, false, 'the account is still an agent; the program is not on');
  const wallet = await store.getWalletSummary('agent_1');
  assert.equal('badge' in wallet, false);
  assert.equal('agentRewards' in wallet, false);
});

test('the wallet carries the same badge and says whether this account may pass coins on', async () => {
  const store = await storeWithAccounts();
  const agent = await store.getWalletSummary('agent_1');
  assert.deepEqual(agent.badge, { kind: 'AGENT' });
  assert.equal(agent.agentRewards.canTransfer, true);
  const user = await store.getWalletSummary('user_1');
  assert.equal('badge' in user, false);
  assert.equal(user.agentRewards.canTransfer, false, 'the payload is present for a user, and says no');
});

test('the public profile route publishes the badge, and stops publishing it when the program is off', async () => {
  const tokens = { agent_tok: { uid: 'agent_1', name: 'a', email: 'a@e.com' } };
  const tokenVerifier = async (token) => tokens[token] || null;

  const onStore = await storeWithAccounts();
  const onServer = createCallServer({ env: { ...BASE_ENV, AGENT_REWARDS_ENABLED: 'true' }, ledger: onStore, tokenVerifier }).server;
  await new Promise((resolve) => onServer.listen(0, '127.0.0.1', resolve));
  const onBase = `http://127.0.0.1:${onServer.address().port}`;
  try {
    const res = await fetch(`${onBase}/api/users/agent_1/public`, { headers: { Authorization: 'Bearer agent_tok' } });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.badge, { kind: 'AGENT' });
  } finally {
    await new Promise((r) => onServer.close(r));
  }

  const offStore = await storeWithAccounts({ enabled: false });
  const offServer = createCallServer({ env: BASE_ENV, ledger: offStore, tokenVerifier }).server;
  await new Promise((resolve) => offServer.listen(0, '127.0.0.1', resolve));
  const offBase = `http://127.0.0.1:${offServer.address().port}`;
  try {
    const res = await fetch(`${offBase}/api/users/agent_1/public`, { headers: { Authorization: 'Bearer agent_tok' } });
    assert.equal(res.status, 200);
    assert.equal('badge' in (await res.json()), false);
  } finally {
    await new Promise((r) => offServer.close(r));
  }
});

test('paying an agent is a super-admin route: a finance operator cannot mint coins', async () => {
  const store = await storeWithAccounts();
  const tokens = {
    super_tok: { uid: 'admin_super', name: 's', email: 's@e.com', adminRole: 'SUPER_ADMIN' },
    fin_tok: { uid: 'admin_fin', name: 'f', email: 'f@e.com', adminRole: 'FINANCE_ADMIN' }
  };
  const tokenVerifier = async (token) => tokens[token] || null;
  const { server } = createCallServer({ env: { ...BASE_ENV, AGENT_REWARDS_ENABLED: 'true' }, ledger: store, tokenVerifier });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const reward = (token, body, key = 'admin_reward_1') => fetch(`${base}/api/admin/users/agent_1/rewards`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Idempotency-Key': key },
    body: JSON.stringify(body)
  });
  try {
    const refused = await reward('fin_tok', { coins: 100, reasonCode: 'STREAM' });
    assert.equal(refused.status, 403, 'a payout approver is not thereby a minter');

    const missingReason = await reward('super_tok', { coins: 100 });
    assert.equal(missingReason.status, 400);
    assert.equal((await missingReason.json()).error, 'INVALID_REWARD_REASON');

    const issued = await reward('super_tok', { coins: 100, reasonCode: 'STREAM', note: 'stream' });
    assert.equal(issued.status, 201);
    const body = await issued.json();
    assert.equal(body.issuance.coins, 100);
    assert.equal(body.issuance.reasonCode, 'STREAM');

    const payoutMethod = await fetch(`${base}/api/admin/users/agent_1/payout-method`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer super_tok' },
      body: JSON.stringify({ method: 'BANK_TRANSFER', label: 'CIB', reason: 'the agent asked for the bank' })
    });
    assert.equal(payoutMethod.status, 200);
    assert.equal((await payoutMethod.json()).method, 'BANK_TRANSFER');

    const readBack = await fetch(`${base}/api/admin/users/agent_1/payout-method`, {
      headers: { Authorization: 'Bearer super_tok' }
    });
    assert.equal((await readBack.json()).payoutMethod.method, 'BANK_TRANSFER');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('the admin reward route is closed while the program is off', async () => {
  const store = await storeWithAccounts({ enabled: false });
  const tokenVerifier = async () => ({ uid: 'admin_super', name: 's', email: 's@e.com', adminRole: 'SUPER_ADMIN' });
  const { server } = createCallServer({ env: BASE_ENV, ledger: store, tokenVerifier });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const res = await fetch(`${base}/api/admin/users/agent_1/rewards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer any', 'Idempotency-Key': 'off_1' },
      body: JSON.stringify({ coins: 10, reasonCode: 'STREAM' })
    });
    assert.equal(res.status, 503);
    assert.equal((await res.json()).error, 'FEATURE_DISABLED');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
