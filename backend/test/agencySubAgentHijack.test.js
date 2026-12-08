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
