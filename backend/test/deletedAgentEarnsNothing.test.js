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
  const store = new MemoryLedgerStore({
    nowProvider: () => 1_750_000_000_000,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), FIRST_PURCHASE_BONUS_PERCENT: '0', RANK_GIFT_DISCOUNT_ENABLED: 'false' }
  });
  for (const uid of ['agent1', 'host1', 'fan1']) await approve(store, uid);
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'agent1', isAgent: true, agentCommissionPercent: 20 });
  await store.creditPlayPurchase({ uid: 'fan1', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 5000, priceUsd: 20, purchaseToken: 'pt_deleted_agent_1' });
  const recruited = await store.recruitSubAgent({ agentUid: 'agent1', subAgentName: 'sub one', country: 'EG' });
  const subAgentUid = recruited.membership.uid;
  const subAgentCode = (await store.ensureUser({ uid: subAgentUid })).user.referralCode;
  await store.applyForHost({ uid: 'host1', agencyName: 'agency one', agentCode: subAgentCode });
  return { store, subAgentUid };
}

// Commission is paid to the agent's account. An agent who deleted their account cannot be paid:
// the coins would leave the host's sale and reach nobody. The host's share must not change, so the
// agent's cut goes where it goes when there is no agent at all - the platform.
test('a deleted agent earns no commission and the host\'s share is unchanged', async () => {
  const { store, subAgentUid } = await setup();
  await store.sendGiftAtomic({ senderUid: 'fan1', recipientUid: 'host1', giftId: 'gift_rocket', idempotencyKey: 'before_1' });
  const hostBefore = (await store.getWalletSummary('host1')).wallet.hostEarningsCoins;
  const agentBefore = (await store.getWalletSummary(subAgentUid)).wallet.subAgentsEarningsCoins;
  assert.ok(agentBefore > 0, 'the live agent was paid a commission');

  await store.deleteUserAccount({ uid: subAgentUid });
  const platformBefore = store.wallets.get('platform_treasury')?.platformRevenueCoins ?? null;
  await store.sendGiftAtomic({ senderUid: 'fan1', recipientUid: 'host1', giftId: 'gift_rocket', idempotencyKey: 'after_1' });

  const hostAfter = (await store.getWalletSummary('host1')).wallet.hostEarningsCoins;
  const agentAfter = (await store.getWalletSummary(subAgentUid)).wallet.subAgentsEarningsCoins;
  assert.equal(hostAfter - hostBefore, hostBefore, 'the host is paid the same on the second sale');
  assert.equal(agentAfter, agentBefore, 'the deleted agent is credited nothing');
  const commissionRows = store.ledger.filter((e) => e.entryType === 'AGENT_COMMISSION' && e.uid === subAgentUid);
  assert.equal(commissionRows.length, 1, 'only the sale made while the agent existed paid a commission');
  if (platformBefore !== null) {
    const platformAfter = store.wallets.get('platform_treasury')?.platformRevenueCoins ?? null;
    assert.ok(platformAfter > platformBefore, 'the agent\'s cut went to the platform, not nowhere');
  }
});
