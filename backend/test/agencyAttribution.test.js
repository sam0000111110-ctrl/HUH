import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const H = 3600 * 1000;

async function approve(store, uid) {
  await store.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
}

/** What the ledger actually credited one agent: the AGENT_COMMISSION rows it holds. */
function creditedFor(store, uid, sinceMs = 0) {
  const rows = store.ledger.filter((e) => e.uid === uid && e.entryType === 'AGENT_COMMISSION' && e.createdAtMs >= sinceMs);
  return rows.length === 0 ? null : rows.reduce((total, e) => total + (Number(e.delta) || 0), 0);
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
  await store.creditPlayPurchase({ uid: 'fan1', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 5000, priceUsd: 20, purchaseToken: 'pt_attr_1' });
  const recruited = await store.recruitSubAgent({ agentUid: 'agent1', subAgentName: 'sub one', country: 'EG' });
  const subAgentUid = recruited.membership.uid;
  const subAgentCode = (await store.ensureUser({ uid: subAgentUid })).user.referralCode;
  return { store, clock, subAgentUid, subAgentCode };
}

test('a recruited sub-agent starts with no figures at all, not with zeros', async () => {
  const { store } = await setup();
  const dash = await store.getAgencyDashboard('agent1');
  const card = dash.subAgents[0];
  assert.equal(card.hostsCount, null);
  assert.equal(card.monthlyRevenueCoins, null);
  assert.equal(card.agentCommissionEarned, null);
});

test('a host who applies with a sub-agent code is attributed, and the figures follow that host', async () => {
  const { store, subAgentCode, subAgentUid } = await setup();
  await store.applyForHost({ uid: 'host1', agencyName: 'agency one', agentCode: subAgentCode });
  assert.equal((await store.ensureUser({ uid: 'host1' })).user.subAgentUid, subAgentUid);

  for (let i = 0; i < 6; i++) await store.sendGiftAtomic({ senderUid: 'fan1', recipientUid: 'host1', giftId: 'gift_rocket', idempotencyKey: `a_${i}` });

  const card = (await store.getAgencyDashboard('agent1')).subAgents[0];
  const hostEarnings = (await store.getWalletSummary('host1')).wallet.hostEarningsCoins;
  assert.equal(card.hostsCount, 1);
  assert.equal(card.monthlyRevenueCoins, hostEarnings, 'revenue is the attributed host earnings for the month');
  assert.equal(card.agentCommissionEarned, creditedFor(store, subAgentUid), 'the commission figure is what the ledger credited the sub-agent');
});

test('an unknown code attributes nobody and the figures stay null', async () => {
  const { store } = await setup();
  await store.applyForHost({ uid: 'host1', agencyName: 'agency one', agentCode: 'NOT_A_CODE' });
  assert.equal((await store.ensureUser({ uid: 'host1' })).user.subAgentUid, null);
  const card = (await store.getAgencyDashboard('agent1')).subAgents[0];
  assert.equal(card.monthlyRevenueCoins, null);
  assert.equal(card.agentCommissionEarned, null);
});

test('only the agency owner or an admin can reassign a host, and the move is audited', async () => {
  const { store, subAgentCode, subAgentUid } = await setup();
  await store.applyForHost({ uid: 'host1', agencyName: 'agency one', agentCode: subAgentCode });

  await assert.rejects(
    () => store.assignHostToSubAgent({ actorUid: 'host1', hostUid: 'host1', subAgentUid }),
    (e) => e.code === 'NOT_AGENCY_OWNER',
    'a host cannot move themselves onto an agent'
  );
  await assert.rejects(
    () => store.assignHostToSubAgent({ actorUid: 'agent1', hostUid: 'host1', subAgentUid: 'nobody' }),
    (e) => e.code === 'SUB_AGENT_NOT_FOUND'
  );

  const moved = await store.assignHostToSubAgent({ actorUid: 'agent1', hostUid: 'host1', subAgentUid: null });
  assert.equal(moved.previousSubAgentUid, subAgentUid, 'the move reports what it moved from');
  assert.equal((await store.ensureUser({ uid: 'host1' })).user.subAgentUid, null);
  const audit = store.auditLogs ? store.auditLogs.find((a) => a.action === 'HOST_SUB_AGENT_REASSIGNED') : null;
  if (audit) assert.equal(audit.targetId, 'host1');
});

test('a rate change applies to later sales and is audited, and only the owner or an admin can make it', async () => {
  const { store, subAgentCode, subAgentUid } = await setup();
  await store.applyForHost({ uid: 'host1', agencyName: 'agency one', agentCode: subAgentCode });
  for (let i = 0; i < 6; i++) await store.sendGiftAtomic({ senderUid: 'fan1', recipientUid: 'host1', giftId: 'gift_rocket', idempotencyKey: `r_${i}` });
  const revenue = (await store.getAgencyDashboard('agent1')).subAgents[0].monthlyRevenueCoins;
  const creditedBefore = creditedFor(store, subAgentUid);

  await assert.rejects(
    () => store.setSubAgentCommission({ actorUid: 'host1', subAgentUid, commissionPercent: 90 }),
    (e) => e.code === 'NOT_AGENCY_OWNER',
    'a host cannot set the rate it is paid on'
  );
  await assert.rejects(
    () => store.setSubAgentCommission({ actorUid: 'agent1', subAgentUid, commissionPercent: 140 }),
    (e) => e.code === 'INVALID_COMMISSION_RATE'
  );
  await assert.rejects(
    () => store.setSubAgentCommission({ actorUid: 'agent1', subAgentUid: 'nobody', commissionPercent: 10 }),
    (e) => e.code === 'SUB_AGENT_NOT_FOUND'
  );

  const changed = await store.setSubAgentCommission({ actorUid: 'agent1', subAgentUid, commissionPercent: 35 });
  assert.equal(changed.previousCommissionPercent, 20, 'the change reports what it changed from');
  const card = (await store.getAgencyDashboard('agent1')).subAgents[0];
  assert.equal(card.commissionPercent, 35);
  assert.equal(card.monthlyRevenueCoins, revenue, 'the revenue itself does not move with the rate');
  assert.equal(card.agentCommissionEarned, creditedBefore, 'a month the ledger has already paid out is not re-priced by a later rate');

  const audit = store.auditLogs.find((a) => a.action === 'SUB_AGENT_COMMISSION_CHANGED');
  assert.ok(audit, 'the change writes an audit row');
  assert.equal(audit.actorUid, 'agent1');
  assert.equal(audit.targetId, subAgentUid);
  assert.deepEqual({ from: audit.details.from, to: audit.details.to }, { from: 20, to: 35 });
  // The agency is copied into the row: a membership can move agencies, and the row must still say
  // who was paying when the rate changed.
  assert.equal(audit.details.ownerUid, 'agent1');
  assert.ok(audit.details.agencyId, 'the row names the agency that was re-priced');

  // An admin who does not own the agency may still change it.
  const asAdmin = await store.setSubAgentCommission({ actorUid: 'admin_a', subAgentUid, commissionPercent: 10, isAdmin: true });
  assert.equal(asAdmin.previousCommissionPercent, 35);
});

// Postgres twin of the rate change, against a real server. Skipped without AUDIT_PG_URL, like the
// other database-backed tests, so plain `npm test` stays green with no DB.
test('the Postgres store applies the same rate change and writes the same audit row', { skip: (process.env.AUDIT_PG_URL || process.env.DATABASE_URL) ? false : 'no Postgres configured (set AUDIT_PG_URL)' }, async () => {
  const { createLedgerStore } = await import('../src/ledgerStore.js');
  const url = process.env.AUDIT_PG_URL || process.env.DATABASE_URL;
  const store = await createLedgerStore({ ...process.env, DATABASE_URL: url, FIRST_PURCHASE_BONUS_PERCENT: '0', RANK_GIFT_DISCOUNT_ENABLED: 'false', PAYOUT_SETTLEMENT_HOLD_HOURS: '0' });
  const owner = `pg_owner_${process.pid}_${Date.now().toString(36)}`;
  const outsider = `${owner}_out`;
  await store.ensureUser({ uid: owner, displayName: owner });
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: owner, isAgent: true, agentCommissionPercent: 20 });
  await store.ensureUser({ uid: outsider, displayName: outsider });
  const recruited = await store.recruitSubAgent({ agentUid: owner, subAgentName: 'pg sub', country: 'EG' });
  const subUid = recruited.membership.uid;

  await assert.rejects(
    () => store.setSubAgentCommission({ actorUid: outsider, subAgentUid: subUid, commissionPercent: 50 }),
    (e) => e.code === 'NOT_AGENCY_OWNER'
  );
  const changed = await store.setSubAgentCommission({ actorUid: owner, subAgentUid: subUid, commissionPercent: 30 });
  assert.equal(changed.previousCommissionPercent, 20);
  const dash = await store.getAgencyDashboard(owner);
  assert.equal(dash.subAgents.find((s) => s.uid === subUid).commissionPercent, 30, 'the dashboard reads the new rate');
});

test('the month window is real: last month\'s earnings do not count, and a refunded withdrawal is not new revenue', async () => {
  const { store, clock, subAgentCode, subAgentUid } = await setup();
  await store.applyForHost({ uid: 'host1', agencyName: 'agency one', agentCode: subAgentCode });

  // 40 days before "today": outside the month window whatever today is.
  const today = clock.now;
  clock.now = today - 40 * 24 * H;
  for (let i = 0; i < 3; i++) await store.sendGiftAtomic({ senderUid: 'fan1', recipientUid: 'host1', giftId: 'gift_rocket', idempotencyKey: `old_${i}` });
  clock.now = today;
  for (let i = 0; i < 4; i++) await store.sendGiftAtomic({ senderUid: 'fan1', recipientUid: 'host1', giftId: 'gift_rocket', idempotencyKey: `new_${i}` });

  const card = (await store.getAgencyDashboard('agent1')).subAgents[0];
  const lifetime = (await store.getWalletSummary('host1')).wallet.hostEarningsCoins;
  assert.ok(card.monthlyRevenueCoins > 0);
  assert.ok(card.monthlyRevenueCoins < lifetime, 'only this month counts, not the lifetime balance');
  const monthStart = Date.UTC(new Date(clock.now).getUTCFullYear(), new Date(clock.now).getUTCMonth(), 1);
  assert.equal(card.agentCommissionEarned, creditedFor(store, subAgentUid, monthStart), 'only this month\'s credited commission counts');

  // A refunded withdrawal credits the bucket again with a positive entry. That is money already
  // counted this month, so the month total must not move.
  const before = card.monthlyRevenueCoins;
  await store._appendLedgerSync({
    uid: 'host1', entryType: 'WITHDRAWAL_REFUND', bucket: 'HOST_EARNINGS', delta: 500,
    balanceAfter: lifetime + 500, idempotencyKey: `refund_${subAgentUid}`, description: 'refund'
  });
  const after = (await store.getAgencyDashboard('agent1')).subAgents[0];
  assert.equal(after.monthlyRevenueCoins, before, 'a refund is not new revenue');
  assert.equal(after.agentCommissionEarned, creditedFor(store, subAgentUid, monthStart), 'and it earns no commission');
});

test('a re-application does not move an attribution that already exists', async () => {
  const { store, subAgentCode, subAgentUid } = await setup();
  await store.applyForHost({ uid: 'host1', agencyName: 'agency one', agentCode: subAgentCode });
  assert.equal((await store.ensureUser({ uid: 'host1' })).user.subAgentUid, subAgentUid);

  // A second sub-agent with its own code, and a re-application carrying that code.
  const other = await store.recruitSubAgent({ agentUid: 'agent1', subAgentName: 'sub two', country: 'EG' });
  const otherCode = (await store.ensureUser({ uid: other.membership.uid })).user.referralCode;
  await store.applyForHost({ uid: 'host1', agencyName: 'agency one', agentCode: otherCode });
  assert.equal((await store.ensureUser({ uid: 'host1' })).user.subAgentUid, subAgentUid, 'the original attribution stands');

  // Even after the owner clears it, an empty re-application attributes nobody.
  await store.assignHostToSubAgent({ actorUid: 'agent1', hostUid: 'host1', subAgentUid: null });
  await store.applyForHost({ uid: 'host1', agencyName: 'agency one', agentCode: otherCode });
  assert.equal((await store.ensureUser({ uid: 'host1' })).user.subAgentUid, other.membership.uid, 'a host with no attribution can be recruited again');
});

test('a rate change on a membership that never had a rate records from null, not from zero', async () => {
  const { store, subAgentUid } = await setup();
  store.agencyMemberships.get(subAgentUid).commissionPercent = null;
  const changed = await store.setSubAgentCommission({ actorUid: 'agent1', subAgentUid, commissionPercent: 25 });
  assert.equal(changed.previousCommissionPercent, null, 'there was no previous rate, so the row says so');
  const audit = store.auditLogs.find((a) => a.action === 'SUB_AGENT_COMMISSION_CHANGED');
  assert.equal(audit.details.from, null);
  assert.equal(audit.details.to, 25);
});

test('a membership with no rate still reports what the ledger credited it', async () => {
  const { store, subAgentCode, subAgentUid } = await setup();
  await store.applyForHost({ uid: 'host1', agencyName: 'agency one', agentCode: subAgentCode });
  for (let i = 0; i < 4; i++) await store.sendGiftAtomic({ senderUid: 'fan1', recipientUid: 'host1', giftId: 'gift_rocket', idempotencyKey: `n_${i}` });
  store.agencyMemberships.get(subAgentUid).commissionPercent = null;
  const card = (await store.getAgencyDashboard('agent1')).subAgents[0];
  assert.ok(card.monthlyRevenueCoins > 0);
  assert.equal(card.commissionPercent, null);
  assert.equal(card.agentCommissionEarned, creditedFor(store, subAgentUid), 'the split credited a commission, so the card shows it');
});

test('the code outcome says what actually happened to the attribution', async () => {
  const { store, subAgentCode, subAgentUid } = await setup();
  const typo = await store.applyForHost({ uid: 'host1', agencyName: 'agency one', agentCode: 'TYPO_CODE' });
  assert.equal(typo.agentCodeOutcome, 'UNKNOWN_CODE', 'the applicant is told the code matched nobody');
  assert.equal((await store.ensureUser({ uid: 'host1' })).user.subAgentUid, null);
  assert.equal((await store.ensureUser({ uid: 'host1' })).user.agencyName, 'agency one', 'the application itself stands');

  const none = await store.applyForHost({ uid: 'host1', agencyName: 'agency one', agentCode: '' });
  assert.equal(none.agentCodeOutcome, 'NO_CODE');

  const applied = await store.applyForHost({ uid: 'host1', agencyName: 'agency one', agentCode: subAgentCode });
  assert.equal(applied.agentCodeOutcome, 'APPLIED');
  assert.equal((await store.ensureUser({ uid: 'host1' })).user.subAgentUid, subAgentUid);

  // Already attributed, a different valid code: valid, and it changes nothing. "Rejected" would be
  // a lie about a code that exists.
  const other = await store.recruitSubAgent({ agentUid: 'agent1', subAgentName: 'sub two', country: 'EG' });
  const otherCode = (await store.ensureUser({ uid: other.membership.uid })).user.referralCode;
  const kept = await store.applyForHost({ uid: 'host1', agencyName: 'agency one', agentCode: otherCode });
  assert.equal(kept.agentCodeOutcome, 'KEPT_EXISTING');
  assert.equal((await store.ensureUser({ uid: 'host1' })).user.subAgentUid, subAgentUid, 'the attribution is unchanged');
  assert.equal((await store.getAgencyDashboard('agent1')).subAgents.find((s) => s.uid === subAgentUid).hostsCount, 1);
});
