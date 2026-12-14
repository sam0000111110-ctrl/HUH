// There is no per-agent payout method, and the transfer is what is left of the money path.
//
// The owner's decision on 14 December 2026, the same day the record was built: there is no
// withdrawal in the app at all. An agent transfers coins to the admin account like any other user,
// and he settles the money with the agent himself, outside the app, because of Play. So
// agent_payout_methods, the GET/POST /api/admin/users/:uid/payout-method route, the code set and the
// store methods behind it have nothing left to describe.
//
// What this file holds, in the order the surface was removed:
//
//   1. The route is gone in both directions, and neither store has a method left to set or read one.
//   2. The transfer still works, to an ordinary account and to the admin account: same wallets, no
//      new coins, and the admin account receives it as an ordinary incoming row. This half held
//      before the removal and holds after, which is the property that must not move.
//   3. Migration 055 clears the rows and drops no structure.
//
// The route assertions fail on the tree before the removal: that route answered 200 there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryLedgerStore, PostgresLedgerStore } from '../src/ledgerStore.js';
import { createCallServer } from '../src/server.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

const ENV = {
  LIVEKIT_URL: 'wss://test.livekit.local',
  LIVEKIT_API_KEY: 'lk',
  LIVEKIT_API_SECRET: 'lk-test',
  BANK_ENCRYPTION_KEY: 'k'.repeat(32),
  AGENT_REWARDS_ENABLED: 'true'
};

function supplyOf(store) {
  let total = 0;
  for (const w of store.wallets.values()) {
    total += (w.pointsBalance || 0)
      + (w.heldCoins || 0)
      + (w.hostEarningsCoins || 0)
      + (w.subAgentsEarningsCoins || 0)
      + (w.reservedPayoutCoins || 0)
      + (w.platformRevenueCoins || 0);
  }
  return total;
}

// The admin account is an ordinary account that happens to hold a role: nothing in the transfer path
// looks at the role, which is exactly why an agent can pay the admin like anyone else.
async function storeWithAgentAndAdmin() {
  const store = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000, env: ENV });
  seedLedgerAdminRolesSync(store, { admin_super: 'SUPER_ADMIN' });
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_super', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'agent_1', isAgent: true
  });
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_super', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'user_1', isHost: false
  });
  // The coins an agent has are the platform's reward, not a purchase: the program's own mint.
  await store.issueAgentReward({
    actorUid: 'admin_super', uid: 'agent_1', coins: 1000, reasonCode: 'STREAM', idempotencyKey: 'seed_reward'
  });
  return store;
}

test('no route sets a per-agent payout method, and neither store has the method', async () => {
  const store = await storeWithAgentAndAdmin();
  const tokens = { super_tok: { uid: 'admin_super', name: 's', email: 's@e.com', adminRole: 'SUPER_ADMIN' } };
  const tokenVerifier = async (token) => tokens[token] || null;
  const { server } = createCallServer({ env: ENV, ledger: store, tokenVerifier });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const wrote = await fetch(`${base}/api/admin/users/agent_1/payout-method`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer super_tok' },
      body: JSON.stringify({ method: 'BANK_TRANSFER', reason: 'the agent asked for the bank' })
    });
    assert.equal(wrote.status, 404, 'the write route is gone, not merely refused');
    assert.equal((await wrote.json()).error, 'NOT_FOUND');

    const read = await fetch(`${base}/api/admin/users/agent_1/payout-method`, {
      headers: { Authorization: 'Bearer super_tok' }
    });
    assert.equal(read.status, 404, 'and so is the read');
    assert.equal((await read.json()).error, 'NOT_FOUND');
  } finally {
    await new Promise((r) => server.close(r));
  }

  for (const store2 of [store, Object.create(PostgresLedgerStore.prototype)]) {
    assert.equal(typeof store2.setAgentPayoutMethod, 'undefined', 'no store method left to set one');
    assert.equal(typeof store2.getAgentPayoutMethod, 'undefined', 'and none to read one back');
  }
  assert.equal(store.agentPayoutMethods, undefined, 'and no map of them in the memory store');
});

test('an agent still transfers coins to another account and to the admin account', async () => {
  const store = await storeWithAgentAndAdmin();
  const before = supplyOf(store);
  const tokens = {
    agent_tok: { uid: 'agent_1', name: 'a', email: 'a@e.com' },
    super_tok: { uid: 'admin_super', name: 's', email: 's@e.com', adminRole: 'SUPER_ADMIN' }
  };
  const tokenVerifier = async (token) => tokens[token] || null;
  const { server } = createCallServer({ env: ENV, ledger: store, tokenVerifier });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const transfer = (recipientUid, coins, key) => fetch(`${base}/api/agent/transfer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer agent_tok', 'Idempotency-Key': key },
    body: JSON.stringify({ recipientUid, coins })
  });
  try {
    const toUser = await transfer('user_1', 300, 'retire_user');
    assert.equal(toUser.status, 201, 'an agent still pays another account');
    assert.equal((await toUser.json()).transfer.toUid, 'user_1');

    const toAdmin = await transfer('admin_super', 200, 'retire_admin');
    assert.equal(toAdmin.status, 201, 'and still pays the admin account, which is not special-cased');
    const adminTransfer = (await toAdmin.json()).transfer;
    assert.equal(adminTransfer.toUid, 'admin_super');
    assert.equal('price' in adminTransfer, false, 'a transfer is not a sale, whoever receives it');
  } finally {
    await new Promise((r) => server.close(r));
  }

  assert.equal(store.wallets.get('agent_1').pointsBalance, 500);
  assert.equal(store.wallets.get('user_1').pointsBalance, 300);
  assert.equal(store.wallets.get('admin_super').pointsBalance, 200, 'the admin account holds it like any wallet');
  assert.equal(supplyOf(store), before, 'two moves between wallets create no coins');

  const adminTx = (await store.getWalletSummary('admin_super')).transactions;
  const into = adminTx.find((t) => t.entryType === 'AGENT_TRANSFER_IN');
  assert.ok(into, 'the admin account sees an ordinary incoming transfer row');
  assert.equal(into.delta, 200);
});

test('migration 055 clears the rows and drops no structure', () => {
  const sql = readFileSync(join(import.meta.dirname, '..', 'migrations', '055_retire_agent_payout_methods.sql'), 'utf8');
  assert.match(sql, /DELETE FROM agent_payout_methods/, 'the recorded routes are cleared');
  assert.equal(/DROP\s+TABLE/i.test(sql), false, 'no table is dropped: a rollback still needs it');
  assert.equal(/DROP\s+COLUMN/i.test(sql), false, 'and no column either');
  // Idempotent: the same statement again changes nothing, and there is only one of it.
  assert.equal((sql.match(/DELETE FROM agent_payout_methods/g) || []).length, 1);
});
