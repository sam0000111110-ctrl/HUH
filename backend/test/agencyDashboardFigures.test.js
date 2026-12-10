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
import crypto from 'node:crypto';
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
  // The raw membership rate is a string on purpose. The card normalizes it with Number(), and a
  // fixture where the raw value already equals the normalized one cannot tell which of the two the
  // card read - the assertion would pass even with the normalization removed.
  store.agencyMemberships.get(sub1).commissionPercent = '20';
  for (let i = 0; i < 3; i++) {
    await store.sendGiftAtomic({ senderUid: fan, recipientUid: host, giftId: 'gift_car', idempotencyKey: `fig_${i}` });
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
  assert.equal(moved.commissionPercent, 20, 'and the rate is the normalized number both paths report, not the raw field');
});

test('postgres: a sub-agent keeps the commission the ledger paid after its last host moves', { skip }, async () => {
  const store = await postgresStore();
  const { primary, host, fan, sub1, sub2 } = await build(store);
  for (let i = 0; i < 3; i++) {
    await store.sendGiftAtomic({ senderUid: fan, recipientUid: host, giftId: 'gift_car', idempotencyKey: `figpg_${i}_${sub1}` });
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
  for (const i of [1, 2, 3]) {
    await store.sendGiftAtomic({ senderUid: fan, recipientUid: host, giftId: 'gift_car', idempotencyKey: `fig_solo_${i}` });
  }
  const earnedThisMonth = (await store.getWalletSummary(host)).wallet.hostEarningsCoins;
  // Two things the month figure must not follow, so that the equality below cannot pass for a card
  // that reports the wallet balance: money paid out (a withdrawal leaves the month's revenue alone
  // and lowers the balance) and money that arrived last month (in the balance, not in this month).
  // Fixture note: this writes into store.ledger and the wallet directly, because there is no public
  // call that places a row in a past month under a fixed clock. It pins the ledger entry shape as
  // part of this test; a change to that shape breaks this fixture before it breaks the card.
  const withdrawn = Math.floor(earnedThisMonth / 2);
  const { wallet: hostWallet } = store._ensureUserSync({ uid: host });
  hostWallet.hostEarningsCoins -= withdrawn;
  store.ledger.push({
    uid: host, entryType: 'WITHDRAWAL', bucket: 'HOST_EARNINGS', delta: -withdrawn,
    createdAtMs: store.now(), idempotencyKey: `fig_solo_wd_${host}`
  });
  store.ledger.push({
    uid: host, entryType: 'GIFT_RECEIVE', bucket: 'HOST_EARNINGS', delta: 777,
    createdAtMs: store.now() - 40 * 24 * 60 * 60 * 1000, idempotencyKey: `fig_solo_old_${host}`
  });

  const dash = await store.getAgencyDashboard(agent);
  const balanceNow = (await store.getWalletSummary(host)).wallet.hostEarningsCoins;
  const commissionPaid = store.ledger
    .filter((e) => e.uid === agent && e.entryType === 'AGENT_COMMISSION')
    .reduce((total, e) => total + (Number(e.delta) || 0), 0);
  assert.equal(dash.subAgents.length, 0, 'it has no sub-agents, which is why the list was empty');
  assert.notEqual(balanceNow, earnedThisMonth, 'the withdrawal moved the balance');
  assert.deepEqual(dash.ownHosts, {
    hostsCount: 1,
    monthlyRevenueCoins: earnedThisMonth,
    agentCommissionEarned: commissionPaid
  }, 'the figure is the month the hosts earned it, not the balance and not the older entry');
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
  for (const i of [1, 2, 3]) {
    await store.sendGiftAtomic({ senderUid: fan, recipientUid: host, giftId: 'gift_car', idempotencyKey: `fig_solo_pg_${i}_${agent}` });
  }
  const earnedThisMonth = (await store.getWalletSummary(host)).wallet.hostEarningsCoins;
  // Same two divergences as the memory half: a withdrawal (balance down, this month's revenue
  // unchanged) and a row from last month (in the balance, not in this month's revenue).
  // Fixture note: these rows carry balance_after 0 and metadata '{}'. That is enough for the
  // queries this test exercises and it is not a faithful production row - do not copy the shape.
  const withdrawn = Math.floor(earnedThisMonth / 2);
  await store.pool.query(
    `UPDATE wallet_accounts SET host_earnings_coins = host_earnings_coins - $2,
       host_earnings_withdrawable_coins = GREATEST(0, host_earnings_withdrawable_coins - $2) WHERE uid = $1`,
    [host, withdrawn]
  );
  await store.pool.query(
    `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
     VALUES ($1,$2,'WITHDRAWAL','HOST_EARNINGS',$5,0,$3,$4,'fig withdrawal','{}', NOW())`,
    [crypto.randomUUID(), host, `fig_solo_wd_pg_${host}`, host, -withdrawn]
  );
  await store.pool.query(
    `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
     VALUES ($1,$2,'GIFT_RECEIVE','HOST_EARNINGS',777,0,$3,$4,'old month gift','{}', NOW() - INTERVAL '40 days')`,
    [crypto.randomUUID(), host, `fig_solo_old_pg_${host}`, host]
  );

  const dash = await store.getAgencyDashboard(agent);
  const balanceNow = (await store.getWalletSummary(host)).wallet.hostEarningsCoins;
  const commissionPaid = Number((await store.pool.query(
    `SELECT COALESCE(SUM(delta), 0)::bigint AS n FROM ledger_entries WHERE uid = $1 AND entry_type = 'AGENT_COMMISSION'`,
    [agent]
  )).rows[0].n);
  assert.equal(dash.subAgents.length, 0, 'it has no sub-agents, which is why the list was empty');
  assert.notEqual(balanceNow, earnedThisMonth, 'the withdrawal moved the balance');
  assert.deepEqual(dash.ownHosts, {
    hostsCount: 1,
    monthlyRevenueCoins: earnedThisMonth,
    agentCommissionEarned: commissionPaid
  }, 'the figure is the month the hosts earned it, not the balance and not the older entry');
});
