import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

async function approve(store, uid) {
  await store.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
}

async function setup() {
  const clock = { now: 1_750_000_000_000 };
  const store = new MemoryLedgerStore({
    nowProvider: () => clock.now,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), FIRST_PURCHASE_BONUS_PERCENT: '0', RANK_GIFT_DISCOUNT_ENABLED: 'false' }
  });
  await approve(store, 'agent1');
  await approve(store, 'host1');
  await approve(store, 'fan1');
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'agent1', isAgent: true, agentCommissionPercent: 20 });
  await store.creditPlayPurchase({ uid: 'fan1', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 5000, priceUsd: 20, purchaseToken: 'pt_credited_1' });
  const recruited = await store.recruitSubAgent({ agentUid: 'agent1', subAgentName: 'sub one', country: 'EG' });
  const subAgentUid = recruited.membership.uid;
  const subAgentCode = (await store.ensureUser({ uid: subAgentUid })).user.referralCode;
  return { store, clock, subAgentUid, subAgentCode };
}

// A dashboard figure is a promise about money. What the agent was paid is in the ledger as its own
// entries, and that is what the card has to show: the rate can change after the sales were made, a
// sale can be refunded, and a commission is skipped when the agent's account is gone. Multiplying
// the current rate by the month's revenue answers a different question - what the rate would pay
// today - and shows the agent a number the ledger never credited.
test('the agency card shows what the ledger credited, not the rate applied to the month', async () => {
  const { store, subAgentUid, subAgentCode } = await setup();
  await store.applyForHost({ uid: 'host1', agencyName: 'agency one', agentCode: subAgentCode });
  for (let i = 0; i < 6; i++) {
    await store.sendGiftAtomic({ senderUid: 'fan1', recipientUid: 'host1', giftId: 'gift_rocket', idempotencyKey: `credit_${i}` });
  }
  const credited = store.ledger
    .filter((e) => e.uid === subAgentUid && e.entryType === 'AGENT_COMMISSION')
    .reduce((total, e) => total + (Number(e.delta) || 0), 0);
  assert.ok(credited > 0, 'the sale paid the sub-agent a commission');

  // The agency re-prices its sub-agent after those sales. The month's revenue does not change and
  // neither does what was paid out; only the rate does.
  await store.setSubAgentCommission({ actorUid: 'agent1', subAgentUid, commissionPercent: 50 });

  const dash = await store.getAgencyDashboard('agent1');
  const card = dash.subAgents.find((s) => s.uid === subAgentUid);
  assert.ok(card.monthlyRevenueCoins > 0, JSON.stringify(card));
  assert.equal(card.agentCommissionEarned, credited, 'the card shows the credited amount');
  const rateAppliedToMonth = Math.floor((card.monthlyRevenueCoins * 50) / 100);
  assert.notEqual(card.agentCommissionEarned, rateAppliedToMonth, 'and not the current rate applied to the month');
});

test('a sub-agent with no commission entries has no figure, not a computed one', async () => {
  const { store, subAgentUid, subAgentCode } = await setup();
  await store.applyForHost({ uid: 'host1', agencyName: 'agency one', agentCode: subAgentCode });
  const dash = await store.getAgencyDashboard('agent1');
  const card = dash.subAgents.find((s) => s.uid === subAgentUid);
  assert.equal(card.agentCommissionEarned, null, 'nothing was credited, so there is no number to show');
});
