// A sub-agent is an identity the agency creates, not an existing account it adopts.
//
// POST /api/agency/sub-agents took an optional subAgentUid. The store then ran
// INSERT INTO users ... ON CONFLICT (uid) DO UPDATE SET display_name=..., country=... and an
// agency_memberships upsert keyed on the same uid. So an agent naming somebody else's uid renamed
// that person's profile and moved their membership under the caller's agency, which decides where
// their commission goes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

function makeStore() {
  return new MemoryLedgerStore({
    nowProvider: () => 1_750_000_000_000,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), FIRST_PURCHASE_BONUS_PERCENT: '0', RANK_GIFT_DISCOUNT_ENABLED: 'false' }
  });
}

async function approveAdult(store, uid) {
  await store.submitAgeVerification({
    uid, displayName: uid, email: `${uid}@e.com`, dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1
  });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
}

async function makeAgent(store, uid) {
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: uid, isAgent: true, agentCommissionPercent: 20
  });
}

test('an existing account cannot be recruited as a sub-agent, and is not renamed', async () => {
  const store = makeStore();
  await makeAgent(store, 'agent_1');
  const victim = await store.ensureUser({ uid: 'victim_1', displayName: 'Sam Adam' });

  await assert.rejects(
    () => store.recruitSubAgent({ agentUid: 'agent_1', subAgentUid: 'victim_1', subAgentName: 'renamed by the caller', country: 'EG' }),
    (e) => e.code === 'SUB_AGENT_UID_TAKEN' && e.statusCode === 409
  );

  const after = await store.ensureUser({ uid: 'victim_1' });
  assert.equal(after.user.displayName, 'Sam Adam', 'the profile keeps the name its owner set');
  assert.equal(after.user.displayName === 'renamed by the caller', false);
  assert.equal(victim.user.displayName, 'Sam Adam');
  assert.equal(store.agencyMemberships.has('victim_1'), false, 'no membership row was created for an existing account');
});

test('an existing membership cannot be re-homed by recruiting its uid', async () => {
  const store = makeStore();
  await makeAgent(store, 'agent_1');
  await makeAgent(store, 'agent_2');
  const recruited = await store.recruitSubAgent({ agentUid: 'agent_1', subAgentName: 'sub one', country: 'EG' });
  const subUid = recruited.membership.uid;

  await assert.rejects(
    () => store.recruitSubAgent({ agentUid: 'agent_2', subAgentUid: subUid, subAgentName: 'stolen', country: 'EG' }),
    (e) => e.code === 'SUB_AGENT_UID_TAKEN'
  );
  assert.equal(store.agencyMemberships.get(subUid).parentAgentUid, 'agent_1', 'the sub-agent still belongs to the agency that recruited it');
});

test('a sub-agent with no uid given is still created and counted', async () => {
  const store = makeStore();
  await makeAgent(store, 'agent_1');
  const first = await store.recruitSubAgent({ agentUid: 'agent_1', subAgentName: 'sub one', country: 'EG' });
  assert.match(first.membership.uid, /^sub_/);
  assert.equal(first.subAgentsCount, 1);
  const second = await store.recruitSubAgent({ agentUid: 'agent_1', subAgentName: 'sub two', country: 'EG' });
  assert.equal(second.subAgentsCount, 2);
});

// The write that makes an agent's promise true: a host recruited by a code earns that agent
// commission when the host is paid. Before this, `applyForHost` set `users.subAgentUid` and nothing
// else, and the gift split reads `agency_memberships`, so the agent was paid nothing.
test('a host attributed by a code pays the recruiting agent commission', async () => {
  const store = makeStore();
  await approveAdult(store, 'agent_1');
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'agent_1', isAgent: true, agentCommissionPercent: 20 });
  const recruited = await store.recruitSubAgent({ agentUid: 'agent_1', subAgentName: 'sub one', country: 'EG' });
  const subUid = recruited.membership.uid;
  const subCode = (await store.ensureUser({ uid: subUid })).user.referralCode;

  await approveAdult(store, 'host_1');
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'host_1', isHost: true, hostCommissionPercent: 50 });
  const applied = await store.applyForHost({ uid: 'host_1', agencyName: 'agency one', agentCode: subCode });
  assert.equal(applied.agentCodeOutcome, 'APPLIED');
  assert.equal(store.agencyMemberships.get('host_1').role, 'HOST', 'the host has an attribution row');
  assert.equal(store.agencyMemberships.get('host_1').parentAgentUid, subUid);

  await approveAdult(store, 'fan_1');
  await store.creditPlayPurchase({ uid: 'fan_1', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 5000, priceUsd: 20, purchaseToken: 'pt_hijack_1' });
  const before = (await store.getWalletSummary(subUid)).wallet.subAgentsEarningsCoins;
  await store.sendGiftAtomic({ senderUid: 'fan_1', recipientUid: 'host_1', giftId: 'gift_rocket', idempotencyKey: 'gift_after_attribution' });
  const after = (await store.getWalletSummary(subUid)).wallet.subAgentsEarningsCoins;
  assert.ok(after > before, `the agent earned commission (${before} -> ${after})`);
});

test('a second code applied later does not take the attribution from the first agent', async () => {
  const store = makeStore();
  await approveAdult(store, 'agent_1');
  await approveAdult(store, 'agent_2');
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'agent_1', isAgent: true, agentCommissionPercent: 20 });
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'agent_2', isAgent: true, agentCommissionPercent: 20 });
  const first = (await store.recruitSubAgent({ agentUid: 'agent_1', subAgentName: 'sub one', country: 'EG' })).membership.uid;
  const second = (await store.recruitSubAgent({ agentUid: 'agent_2', subAgentName: 'sub two', country: 'EG' })).membership.uid;
  const firstCode = (await store.ensureUser({ uid: first })).user.referralCode;
  const secondCode = (await store.ensureUser({ uid: second })).user.referralCode;

  await approveAdult(store, 'host_1');
  await store.applyForHost({ uid: 'host_1', agencyName: 'agency one', agentCode: firstCode });
  const again = await store.applyForHost({ uid: 'host_1', agencyName: 'agency one', agentCode: secondCode });
  assert.equal(again.agentCodeOutcome, 'KEPT_EXISTING');
  assert.equal(store.agencyMemberships.get('host_1').parentAgentUid, first, 'the first agent keeps the host');
});

test('a sub-agent who becomes a host keeps the role and the rate their agency set', async () => {
  const store = makeStore();
  await approveAdult(store, 'agent_1');
  await approveAdult(store, 'agent_2');
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'agent_1', isAgent: true, agentCommissionPercent: 20 });
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'agent_2', isAgent: true, agentCommissionPercent: 20 });
  const sub = (await store.recruitSubAgent({ agentUid: 'agent_1', subAgentName: 'sub one', country: 'EG' })).membership.uid;
  await store.setSubAgentCommission({ actorUid: 'agent_1', subAgentUid: sub, commissionPercent: 35 });
  const other = (await store.recruitSubAgent({ agentUid: 'agent_2', subAgentName: 'sub two', country: 'EG' })).membership.uid;
  const otherCode = (await store.ensureUser({ uid: other })).user.referralCode;

  await approveAdult(store, sub);
  await store.applyForHost({ uid: sub, agencyName: 'agency two', agentCode: otherCode });
  const row = store.agencyMemberships.get(sub);
  assert.equal(row.role, 'SUB_AGENT', 'becoming a host is not a demotion');
  assert.equal(row.commissionPercent, 35, 'the rate their agency set is untouched');
  assert.equal(row.parentAgentUid, 'agent_1', 'and they still belong to the agency that recruited them');
});
