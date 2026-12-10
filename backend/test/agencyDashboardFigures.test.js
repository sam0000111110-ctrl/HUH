// Two figures on the agency dashboard, both of which were answered by the wrong source.
//
// 1. `agentCommissionEarned` is what the ledger paid this membership this month. It was computed
//    after the attribution check, so a sub-agent whose last host moved to another agent answered
//    "no hosts" and, in the same breath, "no commission" - hiding money the ledger had already
//    credited, on the one screen an owner reconciles the agency with. The roster decides the revenue
//    base; it has nothing to say about what was already paid.
//
// 2. The card list is the list of sub-agents, so the hosts an account recruited itself appeared
//    nowhere: an agent whose whole book is its own hosts saw an empty dashboard while the split paid
//    it on every gift those hosts received. `ownHosts` answers the same three figures for the caller.
//
// Both halves run on the memory store and, when AUDIT_PG_URL is set, on the Postgres twin.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLedgerStore, MemoryLedgerStore } from '../src/ledgerStore.js';

const URL = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL ? false : 'no Postgres configured (set AUDIT_PG_URL)';
const env = {
  ...process.env,
  DATABASE_URL: URL,
  FIRST_PURCHASE_BONUS_PERCENT: '0',
  RANK_GIFT_DISCOUNT_ENABLED: 'false',
  PAYOUT_SETTLEMENT_HOLD_HOURS: '0',
  BANK_ENCRYPTION_KEY: 'k'.repeat(32)
};

let seq = 0;
const uid = (p) => `${p}_${process.pid}_${Date.now().toString(36)}_${++seq}`;

async function approve(store, u) {
  await store.ensureUser({ uid: u, displayName: u });
  await store.submitAgeVerification({ uid: u, displayName: u, dob: '1990-01-01', acceptedTermsAt: Date.now(), acceptedPrivacyAt: Date.now() });
  await store.reviewAgeVerification({ reviewerUid: 'figures_admin', targetUid: u, decision: 'APPROVED' });
}

// One store for the whole file: every createLedgerStore runs the migrations again, and a second
// init() on the same database is a needless round trip when the store is stateless between tests.
let pgStore = null;
const postgresStore = async () => {
  if (!pgStore) pgStore = await createLedgerStore(env);
  return pgStore;
};

async function memoryStore() {
  const store = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000, env });
  await store.init();
  return store;
}

/** Everything both halves need: a primary agent, two secondaries, a host, a funded sender. */
async function build(store) {
  const primary = uid('fig_primary');
  const host = uid('fig_host');
  const fan = uid('fig_fan');
  for (const u of [primary, host, fan]) await approve(store, u);
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'figures_admin', reviewerAdminRole: 'SUPER_ADMIN',
    targetUid: primary, isAgent: true, agentCommissionPercent: 20
  });
  await store.creditPlayPurchase({
    uid: fan, packageId: 'com.ayer.pkg', productId: 'coins_pack', coinsCredited: 20000,
    priceUsd: 80, purchaseToken: `tok_${fan}`, orderId: `ord_${fan}`, purchaseState: 1, acknowledged: true
  });
  const first = await store.recruitSubAgent({ agentUid: primary, subAgentName: 'first', country: 'EG' });
  const second = await store.recruitSubAgent({ agentUid: primary, subAgentName: 'second', country: 'EG' });
  const code = (await store.ensureUser({ uid: first.membership.uid })).user.referralCode;
  await store.applyForHost({ uid: host, agencyName: 'figures agency', agentCode: code });
  return { primary, host, fan, sub1: first.membership.uid, sub2: second.membership.uid };
}

const cardFor = async (store, primary, sub) =>
  (await store.getAgencyDashboard(primary)).subAgents.find((s) => s.uid === sub);

// ---- 1. the commission survives the roster ----

test('memory: a sub-agent keeps the commission the ledger paid after its last host moves', async () => {
  const store = await memoryStore();
  const { primary, host, fan, sub1, sub2 } = await build(store);
  for (let i = 0; i < 3; i++) {
    await store.sendGiftAtomic({ senderUid: fan, recipientUid: host, giftId: 'gift_rocket', idempotencyKey: `fig_${i}` });
  }
  const credited = store.ledger
    .filter((e) => e.uid === sub1 && e.entryType === 'AGENT_COMMISSION')
    .reduce((total, e) => total + (Number(e.delta) || 0), 0);
  assert.ok(credited > 0, 'the three gifts paid the sub-agent a commission');

  await store.assignHostToSubAgent({ actorUid: primary, hostUid: host, subAgentUid: sub2 });

  const moved = await cardFor(store, primary, sub1);
  assert.equal(moved.hostsCount, null, 'it has no host now, so there is no revenue base');
  assert.equal(moved.monthlyRevenueCoins, null, 'and no revenue figure either');
  assert.equal(moved.agentCommissionEarned, credited, 'but the money the ledger paid it this month is still its own');
});

test('postgres: a sub-agent keeps the commission the ledger paid after its last host moves', { skip }, async () => {
  const store = await postgresStore();
  const { primary, host, fan, sub1, sub2 } = await build(store);
  for (let i = 0; i < 3; i++) {
    await store.sendGiftAtomic({ senderUid: fan, recipientUid: host, giftId: 'gift_rocket', idempotencyKey: `figpg_${i}_${sub1}` });
  }
  const rows = await store.pool.query(
    `SELECT COALESCE(SUM(delta), 0)::bigint AS credited FROM ledger_entries
      WHERE uid = $1 AND entry_type = 'AGENT_COMMISSION'`, [sub1]
  );
  const credited = Number(rows.rows[0].credited);
  assert.ok(credited > 0, 'the three gifts paid the sub-agent a commission');

  await store.assignHostToSubAgent({ actorUid: primary, hostUid: host, subAgentUid: sub2 });

  const moved = await cardFor(store, primary, sub1);
  assert.equal(moved.hostsCount, null, 'it has no host now, so there is no revenue base');
  assert.equal(moved.monthlyRevenueCoins, null, 'and no revenue figure either');
  assert.equal(moved.agentCommissionEarned, credited, 'but the money the ledger paid it this month is still its own');
});

// ---- 2. the caller's own hosts are on its dashboard ----

test('memory: an agent sees the hosts it recruited itself', async () => {
  const store = await memoryStore();
  const agent = uid('fig_solo');
  const host = uid('fig_solo_host');
  const fan = uid('fig_solo_fan');
  for (const u of [agent, host, fan]) await approve(store, u);
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'figures_admin', reviewerAdminRole: 'SUPER_ADMIN',
    targetUid: agent, isAgent: true, agentCommissionPercent: 20
  });
  await store.creditPlayPurchase({
    uid: fan, packageId: 'com.ayer.pkg', productId: 'coins_pack', coinsCredited: 20000,
    priceUsd: 80, purchaseToken: `tok_${fan}`, orderId: `ord_${fan}`, purchaseState: 1, acknowledged: true
  });
  const code = (await store.ensureUser({ uid: agent })).user.referralCode;
  await store.applyForHost({ uid: host, agencyName: 'own book', agentCode: code });
  const gift = await store.sendGiftAtomic({ senderUid: fan, recipientUid: host, giftId: 'gift_rocket', idempotencyKey: 'fig_solo_1' });
  const hostEarnings = (await store.getWalletSummary(host)).wallet.hostEarningsCoins;

  const dash = await store.getAgencyDashboard(agent);
  assert.equal(dash.subAgents.length, 0, 'it has no sub-agents, which is why the list was empty');
  assert.deepEqual(dash.ownHosts, {
    hostsCount: 1,
    monthlyRevenueCoins: hostEarnings,
    agentCommissionEarned: gift.agentCommissionAdded
  });
});

test('postgres: an agent sees the hosts it recruited itself', { skip }, async () => {
  const store = await postgresStore();
  const agent = uid('fig_solo');
  const host = uid('fig_solo_host');
  const fan = uid('fig_solo_fan');
  for (const u of [agent, host, fan]) await approve(store, u);
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'figures_admin', reviewerAdminRole: 'SUPER_ADMIN',
    targetUid: agent, isAgent: true, agentCommissionPercent: 20
  });
  await store.creditPlayPurchase({
    uid: fan, packageId: 'com.ayer.pkg', productId: 'coins_pack', coinsCredited: 20000,
    priceUsd: 80, purchaseToken: `tok_${fan}`, orderId: `ord_${fan}`, purchaseState: 1, acknowledged: true
  });
  const code = (await store.ensureUser({ uid: agent })).user.referralCode;
  await store.applyForHost({ uid: host, agencyName: 'own book', agentCode: code });
  const gift = await store.sendGiftAtomic({ senderUid: fan, recipientUid: host, giftId: 'gift_rocket', idempotencyKey: `fig_solo_pg_${agent}` });
  const hostEarnings = (await store.getWalletSummary(host)).wallet.hostEarningsCoins;

  const dash = await store.getAgencyDashboard(agent);
  assert.equal(dash.subAgents.length, 0, 'it has no sub-agents, which is why the list was empty');
  assert.deepEqual(dash.ownHosts, {
    hostsCount: 1,
    monthlyRevenueCoins: hostEarnings,
    agentCommissionEarned: gift.agentCommissionAdded
  });
});
