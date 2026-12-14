// The platform paying an agent for work: a mint with a reason, not a move between two accounts.
//
// Sam's model (14 December 2026): an agent earns coins and gifts from the platform as pay for
// streams, activities, invitations and other tasks. That means new coins enter the economy, so the
// three things pinned here are the three that can go wrong: coins with no provenance, supply that
// moves by a number other than the one issued, and a reward that lands on an account that is not an
// agent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { reconcileLedgerSnapshot } from '../src/reconcileLedger.js';

const ENV_ON = { AGENT_REWARDS_ENABLED: 'true', BANK_ENCRYPTION_KEY: 'k'.repeat(32) };
const ENV_OFF = { BANK_ENCRYPTION_KEY: 'k'.repeat(32) };

/** Accounted supply: every coin sitting in a wallet, from the same six buckets the reconcile sums. */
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
    reviewerUid: 'admin_a',
    reviewerAdminRole: 'SUPER_ADMIN',
    targetUid: 'agent_1',
    isAgent: true
  });
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a',
    reviewerAdminRole: 'SUPER_ADMIN',
    targetUid: 'user_1',
    isHost: false
  });
  return store;
}

test('with the flag off nothing is issued, and the refusal is the feature code', async () => {
  const store = await storeWithAgent({ enabled: false });
  const before = supplyOf(store);
  await assert.rejects(
    () => store.issueAgentReward({
      actorUid: 'admin_a', uid: 'agent_1', coins: 100, reasonCode: 'STREAM', idempotencyKey: 'k_off'
    }),
    (err) => err.code === 'FEATURE_DISABLED' && err.statusCode === 503 && err.details?.feature === 'AGENT_REWARDS_ENABLED'
  );
  assert.equal(supplyOf(store), before, 'a refused reward mints nothing');
  assert.equal('agentRewards' in (await store.getWalletSummary('agent_1')), false, 'and the payload does not describe it');
});

test('an issuance is a mint with a reason, and the ledger row points at the issuance that explains it', async () => {
  const store = await storeWithAgent();
  const before = supplyOf(store);
  const issued = await store.issueAgentReward({
    actorUid: 'admin_a',
    uid: 'agent_1',
    coins: 750,
    reasonCode: 'STREAM',
    note: 'three hours on air',
    idempotencyKey: 'k_one'
  });

  assert.equal(issued.duplicate, false);
  assert.equal(issued.issuance.coins, 750);
  assert.equal(issued.issuance.reasonCode, 'STREAM');
  assert.equal(issued.issuance.actorUid, 'admin_a');
  assert.equal(supplyOf(store), before + 750, 'supply moves by exactly the issued amount');

  const summary = await store.getWalletSummary('agent_1');
  const mint = summary.transactions.find((t) => t.entryType === 'PLATFORM_REWARD');
  assert.ok(mint, 'the issuance is a ledger row of its own type, not a transfer between two accounts');
  assert.equal(mint.delta, 750);
  assert.equal(mint.referenceId, issued.issuance.id, 'the row points at the issuance');
  assert.equal(mint.metadata.reasonCode, 'STREAM', 'the reason travels on the row');
  assert.equal(mint.metadata.issuedBy, 'admin_a', 'and so does who paid it');
  assert.equal(mint.metadata.issuanceId, issued.issuance.id);
  assert.equal(mint.metadata.freeCoins, 0, 'a reward for work is not a free daily coin');

  const audit = await store.getAuditLogs({ action: 'AGENT_REWARD_ISSUED', limit: 5 });
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actorUid, 'admin_a');
  assert.equal(audit[0].targetId, 'agent_1');
  assert.equal(audit[0].details.reasonCode, 'STREAM');

  // The books balance after the mint: the same check the admin reconcile route runs.
  const report = reconcileLedgerSnapshot(await store.exportReconciliationSnapshot());
  assert.deepEqual(report.discrepancies, []);
  assert.equal(report.totals.totalMintedCoins, 750, 'the supply arithmetic counts it as minted');
  assert.equal(report.totals.totalAccountedSupply, 750);
});

test('a reward cannot land on an account that is not an agent', async () => {
  const store = await storeWithAgent();
  const before = supplyOf(store);
  await assert.rejects(
    () => store.issueAgentReward({
      actorUid: 'admin_a', uid: 'user_1', coins: 100, reasonCode: 'STREAM', idempotencyKey: 'k_user'
    }),
    (err) => err.code === 'REWARD_TARGET_NOT_AGENT' && err.statusCode === 409
  );
  assert.equal(supplyOf(store), before);
});

test('an unknown reason is refused rather than stored', async () => {
  const store = await storeWithAgent();
  await assert.rejects(
    () => store.issueAgentReward({
      actorUid: 'admin_a', uid: 'agent_1', coins: 10, reasonCode: 'BECAUSE', idempotencyKey: 'k_reason'
    }),
    (err) => err.code === 'INVALID_REWARD_REASON' && err.statusCode === 400
  );
  await assert.rejects(
    () => store.issueAgentReward({
      actorUid: 'admin_a', uid: 'agent_1', coins: 0, reasonCode: 'OTHER', idempotencyKey: 'k_empty'
    }),
    (err) => err.code === 'EMPTY_REWARD' && err.statusCode === 400,
    'a reward that pays nothing is a client bug'
  );
  await assert.rejects(
    () => store.issueAgentReward({
      actorUid: 'admin_a', uid: 'agent_1', coins: 10, reasonCode: 'OTHER'
    }),
    (err) => err.code === 'IDEMPOTENCY_KEY_REQUIRED' && err.statusCode === 400
  );
});

test('a retried reward pays once, and the same key with another amount is refused', async () => {
  const store = await storeWithAgent();
  const before = supplyOf(store);
  const first = await store.issueAgentReward({
    actorUid: 'admin_a', uid: 'agent_1', coins: 500, reasonCode: 'ACTIVITY', idempotencyKey: 'k_retry'
  });
  const second = await store.issueAgentReward({
    actorUid: 'admin_a', uid: 'agent_1', coins: 500, reasonCode: 'ACTIVITY', idempotencyKey: 'k_retry'
  });
  assert.equal(second.duplicate, true);
  assert.equal(second.issuance.id, first.issuance.id);
  assert.equal(supplyOf(store), before + 500, 'the resend minted nothing');

  await assert.rejects(
    () => store.issueAgentReward({
      actorUid: 'admin_a', uid: 'agent_1', coins: 900, reasonCode: 'ACTIVITY', idempotencyKey: 'k_retry'
    }),
    (err) => err.code === 'IDEMPOTENCY_KEY_REUSED' && err.statusCode === 409
  );
  assert.equal(supplyOf(store), before + 500, 'and the refusal changed nothing');
});

test('a gift reward is held by the agent and is not a coin', async () => {
  const store = await storeWithAgent();
  const before = supplyOf(store);
  const issued = await store.issueAgentReward({
    actorUid: 'admin_a',
    uid: 'agent_1',
    giftId: 'gift_rocket',
    giftQuantity: 2,
    reasonCode: 'INVITATION',
    idempotencyKey: 'k_gift'
  });
  assert.equal(issued.grants.length, 2);
  assert.equal(supplyOf(store), before, 'a gift is not a coin and must not move the supply');

  const summary = await store.getWalletSummary('agent_1');
  assert.equal(summary.agentRewards.canTransfer, true);
  assert.equal(summary.agentRewards.heldGiftCount, 2);
  assert.equal(summary.agentRewards.heldGifts[0].giftId, 'gift_rocket');
  assert.equal(summary.agentRewards.heldGifts[0].status, 'HELD');
  assert.equal(summary.transactions.some((t) => t.entryType === 'PLATFORM_REWARD'), false, 'no coin row for a gift-only reward');

  const report = reconcileLedgerSnapshot(await store.exportReconciliationSnapshot());
  assert.deepEqual(report.discrepancies, []);
});

test('an agent payout method is recorded per agent, needs a reason, and holds no account number', async () => {
  const store = await storeWithAgent();
  await assert.rejects(
    () => store.setAgentPayoutMethod({ actorUid: 'admin_a', uid: 'agent_1', method: 'WALLET_CASH' }),
    (err) => err.code === 'PAYOUT_METHOD_REASON_REQUIRED' && err.statusCode === 400
  );
  await assert.rejects(
    () => store.setAgentPayoutMethod({ actorUid: 'admin_a', uid: 'agent_1', method: 'PAYPAL', reason: 'pilot' }),
    (err) => err.code === 'INVALID_PAYOUT_METHOD' && err.statusCode === 400
  );
  await assert.rejects(
    () => store.setAgentPayoutMethod({ actorUid: 'admin_a', uid: 'user_1', method: 'WALLET_CASH', reason: 'pilot' }),
    (err) => err.code === 'PAYOUT_METHOD_TARGET_NOT_AGENT' && err.statusCode === 409
  );
  // Migration 054 took the free-text label and note off this row: a wallet route in this market is
  // a phone number, so those fields were an account identifier under another name. A caller that
  // still sends one gets the method recorded and nothing else.
  const set = await store.setAgentPayoutMethod({
    actorUid: 'admin_a', uid: 'agent_1', method: 'wallet_cash', label: '01000000000', note: 'Vodafone Cash', reason: 'he asked for it'
  });
  assert.equal(set.method, 'WALLET_CASH');
  assert.equal(Object.prototype.hasOwnProperty.call(set, 'label'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(set, 'note'), false);
  const read = await store.getAgentPayoutMethod('agent_1');
  assert.equal(read.method, 'WALLET_CASH');
  assert.equal(read.setBy, 'admin_a');
  assert.equal(JSON.stringify(read).includes('01000000000'), false, 'the number the caller sent is not stored');
  const audit = await store.getAuditLogs({ action: 'AGENT_PAYOUT_METHOD_SET', limit: 5 });
  assert.equal(audit[0].details.method, 'WALLET_CASH');
  assert.equal(audit[0].details.hasLabel, undefined, 'there is no label left to report on');
});
