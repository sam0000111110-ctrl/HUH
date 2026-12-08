// A top-level agent recruits hosts with their own referral code, so that code has to resolve to a
// membership row the way a sub-agent's does. The row is theirs: role AGENT, no parent, carrying the
// rate their agency earns on the hosts attributed to them.
//
// Because it lives in the same table, it has to be excluded everywhere a sub-agent row is expected:
// it cannot be recruited as a sub-agent, it cannot be re-homed by the attribution route, and it does
// not appear in the agency's sub-agent list or get re-priced as one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

async function storeWithAgent() {
  const store = new MemoryLedgerStore({
    nowProvider: () => 1_750_000_000_000,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), PAYOUT_SETTLEMENT_HOLD_HOURS: '0', FIRST_PURCHASE_BONUS_PERCENT: '0' }
  });
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'agent_1', isAgent: true, agentCommissionPercent: 20
  });
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'agent_2', isAgent: true, agentCommissionPercent: 20
  });
  for (const uid of ['host_1', 'buyer_1']) {
    await store.ensureUser({ uid, displayName: uid, email: `${uid}@e.com` });
    await store.submitAgeVerification({
      uid, displayName: uid, email: `${uid}@e.com`, dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1
    });
    await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
  }
  return { store };
}

test('an agent has a membership row of its own, and their own code attributes a host that pays them', async () => {
  const { store } = await storeWithAgent();

  const own = store.agencyMemberships.get('agent_1');
  assert.equal(own.role, 'AGENT', 'the agent holds a row of its own');
  assert.equal(own.parentAgentUid, null, 'and it has no parent');
  assert.equal(own.commissionPercent, 20, 'it carries the rate the agency earns');

  const agentCode = (await store.ensureUser({ uid: 'agent_1' })).user.referralCode;
  const applied = await store.applyForHost({ uid: 'host_1', agencyName: 'Agency One', agentCode });
  assert.equal(applied.agentCodeOutcome, 'APPLIED', 'the agent\'s own code attributes the host');
  assert.equal((await store.ensureUser({ uid: 'host_1' })).user.subAgentUid, 'agent_1');
  assert.equal(store.agencyMemberships.get('host_1').parentAgentUid, 'agent_1', 'the row the split reads names the agent');

  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'host_1', isHost: true, hostCommissionPercent: 50
  });
  await store.creditPlayPurchase({
    uid: 'buyer_1', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 5000, priceUsd: 20, purchaseToken: 'pt_agent_row'
  });
  const gift = await store.sendGiftAtomic({
    senderUid: 'buyer_1', recipientUid: 'host_1', giftId: 'gift_rocket', idempotencyKey: 'gift_agent_row_1'
  });
  const agentWallet = (await store.getWalletSummary('agent_1')).wallet;
  assert.equal(
    agentWallet.subAgentsEarningsCoins,
    Math.floor((gift.coinsCost * 20) / 100),
    'the gift pays the agent their commission through the row their code created'
  );
});

test('an agent\'s own row cannot be recruited as a sub-agent', async () => {
  const { store } = await storeWithAgent();
  await assert.rejects(
    () => store.recruitSubAgent({ agentUid: 'agent_2', subAgentUid: 'agent_1', subAgentName: 'stolen agency', country: 'EG' }),
    (e) => e.code === 'SUB_AGENT_UID_TAKEN',
    'an existing account, agent row or not, cannot be adopted as a sub-agent'
  );
  assert.equal(store.agencyMemberships.get('agent_1').parentAgentUid, null, 'and its row is untouched');
});

test('an agent\'s own row cannot be re-homed by the attribution route', async () => {
  const { store } = await storeWithAgent();
  const sub = await store.recruitSubAgent({ agentUid: 'agent_2', subAgentName: 'sub two', country: 'EG' });
  await assert.rejects(
    () => store.assignHostToSubAgent({ actorUid: 'agent_2', hostUid: 'agent_1', subAgentUid: sub.membership.uid, isAdmin: true }),
    (e) => e.code === 'NOT_A_HOST',
    'an agent is not a host, so the route that moves hosts refuses it'
  );
  assert.equal(store.agencyMemberships.get('agent_1').parentAgentUid, null, 'the agent row still has no parent');
});

test('an agent\'s own row is not in the sub-agent list and cannot be re-priced as one', async () => {
  const { store } = await storeWithAgent();
  const dashboard = await store.getAgencyDashboard('agent_1');
  assert.equal(
    dashboard.subAgents.some((m) => m.uid === 'agent_1'),
    false,
    'the agency\'s list is its sub-agents, not the agent itself'
  );

  await assert.rejects(
    () => store.setSubAgentCommission({ actorUid: 'agent_1', subAgentUid: 'agent_1', commissionPercent: 90 }),
    (e) => e.code === 'SUB_AGENT_NOT_FOUND',
    're-pricing an agent row is not a sub-agent operation'
  );
  assert.equal(store.agencyMemberships.get('agent_1').commissionPercent, 20, 'the rate is unchanged');
});
