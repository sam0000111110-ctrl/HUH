// An agent passing coins and gifts to another account, and the account that may not.
//
// The line this file holds: a normal user's coins stay inside their own account. The transfer is the
// agent's, it is not a sale, and it must not change the total supply - both halves are moves between
// wallets, so the mint arithmetic sees nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { createCallServer } from '../src/server.js';
import { reconcileLedgerSnapshot } from '../src/reconcileLedger.js';

const ENV_ON = { AGENT_REWARDS_ENABLED: 'true', BANK_ENCRYPTION_KEY: 'k'.repeat(32) };
const ENV_OFF = { BANK_ENCRYPTION_KEY: 'k'.repeat(32) };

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

async function storeWithAgent({ enabled = true } = {}) {
  const store = new MemoryLedgerStore({
    nowProvider: () => 1_750_000_000_000,
    env: enabled ? ENV_ON : ENV_OFF
  });
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'agent_1', isAgent: true
  });
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'user_1', isHost: false
  });
  // The agent holds coins the way the program gives them: a platform reward, not a purchase. A store
  // built with the program off cannot be seeded through it, which is the point of the flag.
  if (enabled) {
    await store.issueAgentReward({
      actorUid: 'admin_a', uid: 'agent_1', coins: 1000, reasonCode: 'STREAM', idempotencyKey: 'seed_reward'
    });
  }
  return store;
}

test('a normal user is refused with its own code, and nothing moves', async () => {
  const store = await storeWithAgent();
  const before = supplyOf(store);
  await assert.rejects(
    () => store.transferAgentCoins({ uid: 'user_1', recipientUid: 'agent_1', coins: 10, idempotencyKey: 'k_user' }),
    (err) => err.code === 'AGENT_ONLY' && err.statusCode === 403,
    'a user\'s coins stay inside their own account'
  );
  assert.equal(supplyOf(store), before);
  assert.equal(store.wallets.get('agent_1').pointsBalance, 1000);
  assert.equal(store.wallets.get('user_1').pointsBalance, 0);
});

test('with the flag off the store refuses before it looks at the account', async () => {
  const store = await storeWithAgent({ enabled: false });
  await assert.rejects(
    () => store.transferAgentCoins({ uid: 'agent_1', recipientUid: 'user_1', coins: 10, idempotencyKey: 'k_off' }),
    (err) => err.code === 'FEATURE_DISABLED' && err.statusCode === 503
  );
});

test('an agent moves coins to another account: supply unchanged, both wallets correct', async () => {
  const store = await storeWithAgent();
  const before = supplyOf(store);
  const sent = await store.transferAgentCoins({
    uid: 'agent_1', recipientUid: 'user_1', coins: 400, note: 'for the invitation', idempotencyKey: 'k_move'
  });
  assert.equal(sent.duplicate, false);
  assert.equal(sent.transfer.coins, 400);
  assert.equal(sent.transfer.toUid, 'user_1');
  assert.equal('price' in sent.transfer, false, 'there is no price on a transfer: it is not a sale');
  assert.equal('sellerUid' in sent.transfer, false);

  assert.equal(store.wallets.get('agent_1').pointsBalance, 600);
  assert.equal(store.wallets.get('user_1').pointsBalance, 400);
  assert.equal(supplyOf(store), before, 'a move between two wallets creates no coins');

  const agentTx = (await store.getWalletSummary('agent_1')).transactions;
  const out = agentTx.find((t) => t.entryType === 'AGENT_TRANSFER_OUT');
  const recipientTx = (await store.getWalletSummary('user_1')).transactions;
  const into = recipientTx.find((t) => t.entryType === 'AGENT_TRANSFER_IN');
  assert.ok(out && into, 'both sides are ledger rows');
  assert.equal(out.referenceId, into.referenceId, 'and they point at one transfer');
  assert.equal(out.delta + into.delta, 0, 'the pair nets to zero');

  const report = reconcileLedgerSnapshot(await store.exportReconciliationSnapshot());
  assert.deepEqual(report.discrepancies, []);
});

test('free coins travel as free coins, so a transfer cannot launder them into paid ones', async () => {
  const store = await storeWithAgent();
  // The daily bonus is the platform's free coin, and the gift split only pays a host a withdrawable
  // share out of the PAID part of a payment. If a transfer turned free coins into paid ones on
  // arrival, this would be the way to turn a daily bonus into withdrawable earnings.
  await store.claimDailyBonus({ uid: 'agent_1', deviceId: 'a'.repeat(32) });
  const agentFree = store.wallets.get('agent_1').freeCoinsRemaining;
  assert.ok(agentFree > 0, 'the fixture actually holds free coins');

  await store.transferAgentCoins({ uid: 'agent_1', recipientUid: 'user_1', coins: 400, idempotencyKey: 'k_free' });
  const recipientWallet = store.wallets.get('user_1');
  assert.equal(recipientWallet.pointsBalance, 400);
  assert.equal(recipientWallet.freeCoinsRemaining, Math.min(agentFree, 400), 'the free part arrives free');

  const report = reconcileLedgerSnapshot(await store.exportReconciliationSnapshot());
  assert.deepEqual(report.discrepancies, [], 'and the free-pool replay agrees with both wallets');
});

test('a retried transfer does not move the coins twice', async () => {
  const store = await storeWithAgent();
  const first = await store.transferAgentCoins({ uid: 'agent_1', recipientUid: 'user_1', coins: 250, idempotencyKey: 'k_once' });
  const second = await store.transferAgentCoins({ uid: 'agent_1', recipientUid: 'user_1', coins: 250, idempotencyKey: 'k_once' });
  assert.equal(second.duplicate, true);
  assert.equal(second.transfer.id, first.transfer.id);
  assert.equal(store.wallets.get('user_1').pointsBalance, 250);

  await assert.rejects(
    () => store.transferAgentCoins({ uid: 'agent_1', recipientUid: 'user_1', coins: 300, idempotencyKey: 'k_once' }),
    (err) => err.code === 'IDEMPOTENCY_KEY_REUSED' && err.statusCode === 409
  );
});

test('a transfer refuses the platform, itself, an unknown recipient and more than the balance', async () => {
  const store = await storeWithAgent();
  await assert.rejects(
    () => store.transferAgentCoins({ uid: 'agent_1', recipientUid: 'agent_1', coins: 10, idempotencyKey: 'k_self' }),
    (err) => err.code === 'INVALID_RECIPIENT'
  );
  await assert.rejects(
    () => store.transferAgentCoins({ uid: 'agent_1', recipientUid: '__platform__', coins: 10, idempotencyKey: 'k_plat' }),
    (err) => err.code === 'INVALID_RECIPIENT'
  );
  await assert.rejects(
    () => store.transferAgentCoins({ uid: 'agent_1', recipientUid: 'nobody', coins: 10, idempotencyKey: 'k_none' }),
    (err) => err.code === 'RECIPIENT_NOT_FOUND' && err.statusCode === 404
  );
  await assert.rejects(
    () => store.transferAgentCoins({ uid: 'agent_1', recipientUid: 'user_1', coins: 5000, idempotencyKey: 'k_big' }),
    (err) => err.code === 'INSUFFICIENT_COINS' && err.statusCode === 402
  );
});

test('a gift the platform gave an agent is passed on once, and stays a gift', async () => {
  const store = await storeWithAgent();
  const before = supplyOf(store);
  const issued = await store.issueAgentReward({
    actorUid: 'admin_a', uid: 'agent_1', giftId: 'gift_crown', giftQuantity: 1, reasonCode: 'ACTIVITY', idempotencyKey: 'k_gift'
  });
  const grantId = issued.grants[0].id;

  const sent = await store.transferAgentGift({ uid: 'agent_1', grantId, recipientUid: 'user_1', idempotencyKey: 'k_gsend' });
  assert.equal(sent.grant.status, 'TRANSFERRED');
  assert.equal(sent.grant.transferredToUid, 'user_1');
  assert.equal(supplyOf(store), before, 'no coin moved with the gift');

  const recipient = await store.getWalletSummary('user_1');
  assert.equal(recipient.agentRewards.receivedGiftCount, 1);
  assert.equal(recipient.agentRewards.receivedGifts[0].giftId, 'gift_crown');
  assert.equal(recipient.agentRewards.receivedGifts[0].receivedFromUid, 'agent_1');
  assert.equal(recipient.agentRewards.canTransfer, false, 'receiving a gift does not make the account an agent');

  const agent = await store.getWalletSummary('agent_1');
  assert.equal(agent.agentRewards.heldGiftCount, 0, 'it left the agent\'s holdings');

  await assert.rejects(
    () => store.transferAgentGift({ uid: 'agent_1', grantId, recipientUid: 'user_1', idempotencyKey: 'k_gsend2' }),
    (err) => err.code === 'GIFT_GRANT_ALREADY_TRANSFERRED' && err.statusCode === 409,
    'the same gift cannot be given twice'
  );
});

test('a normal user cannot pass a gift on either, and cannot name a grant that is not theirs', async () => {
  const store = await storeWithAgent();
  const issued = await store.issueAgentReward({
    actorUid: 'admin_a', uid: 'agent_1', giftId: 'gift_crown', giftQuantity: 1, reasonCode: 'ACTIVITY', idempotencyKey: 'k_gift2'
  });
  await assert.rejects(
    () => store.transferAgentGift({ uid: 'user_1', grantId: issued.grants[0].id, recipientUid: 'agent_1', idempotencyKey: 'k_u' }),
    (err) => err.code === 'AGENT_ONLY' && err.statusCode === 403
  );
  // An agent naming somebody else's grant learns nothing: it is not found on its own account.
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'agent_2', isAgent: true
  });
  await assert.rejects(
    () => store.transferAgentGift({ uid: 'agent_2', grantId: issued.grants[0].id, recipientUid: 'user_1', idempotencyKey: 'k_other' }),
    (err) => err.code === 'GIFT_GRANT_NOT_FOUND' && err.statusCode === 404
  );
});

test('the route refuses a user with AGENT_ONLY and is closed while the flag is off', async () => {
  const store = await storeWithAgent();
  const env = {
    LIVEKIT_URL: 'wss://test.livekit.local',
    LIVEKIT_API_KEY: 'lk',
    LIVEKIT_API_SECRET: 'lk-test',
    BANK_ENCRYPTION_KEY: 'k'.repeat(32),
    AGENT_REWARDS_ENABLED: 'true'
  };
  const tokens = { agent_tok: { uid: 'agent_1', name: 'a', email: 'a@e.com' }, user_tok: { uid: 'user_1', name: 'u', email: 'u@e.com' } };
  const tokenVerifier = async (token) => tokens[token] || null;
  const { server } = createCallServer({ env, ledger: store, tokenVerifier });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, token, body) => fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Idempotency-Key': 'route_key_1' },
    body: JSON.stringify(body)
  });
  try {
    const refused = await post('/api/agent/transfer', 'user_tok', { recipientUid: 'agent_1', coins: 5 });
    assert.equal(refused.status, 403);
    assert.equal((await refused.json()).error, 'AGENT_ONLY');

    const accepted = await post('/api/agent/transfer', 'agent_tok', { recipientUid: 'user_1', coins: 5 });
    assert.equal(accepted.status, 201);
    assert.equal((await accepted.json()).transfer.coins, 5);
  } finally {
    await new Promise((r) => server.close(r));
  }

  // The same route with the program off: closed, and closed before anything is read.
  const offStore = await storeWithAgent({ enabled: false });
  const offServer = createCallServer({
    env: { ...env, AGENT_REWARDS_ENABLED: 'false' },
    ledger: offStore,
    tokenVerifier
  }).server;
  await new Promise((resolve) => offServer.listen(0, '127.0.0.1', resolve));
  const offBase = `http://127.0.0.1:${offServer.address().port}`;
  try {
    const res = await fetch(`${offBase}/api/agent/transfer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer agent_tok', 'Idempotency-Key': 'route_key_2' },
      body: JSON.stringify({ recipientUid: 'user_1', coins: 5 })
    });
    assert.equal(res.status, 503);
    assert.equal((await res.json()).error, 'FEATURE_DISABLED');
  } finally {
    await new Promise((r) => offServer.close(r));
  }
});
