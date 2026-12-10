import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

// The gift split behind AGENCIES_ENABLED. Every test here names the flag state in its name and sets
// it in the fixture, because the split's arithmetic depends on it: with the flag off it is the rate
// frozen on the host's membership row and one row; with it on it is the primary's live rate and two
// rows, the primary's cut floored and the agent keeping the remainder.
//
// The flag is the only variable between the first two tests. Same fixture, same gift, same accounts:
// off pays the frozen rate, on pays the live one. A flag-off test on a fixture with no parent would
// prove nothing, so the fixture has a parented agent on purpose.

process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const GIFT = 'gift_rocket';
const GIFT_COST = 600;
const BANK_KEY = 'k'.repeat(32);

async function approve(store, uid) {
  await store.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
}

/**
 * primary -> secondary (recruited) -> host (applied with the secondary's code).
 * The primary is the account whose live rate the split reads when the flag is on, and the account
 * that takes the cut.
 */
async function fixture(agenciesEnabled) {
  const clock = { now: 1_750_000_000_000 };
  const store = new MemoryLedgerStore({
    nowProvider: () => clock.now,
    env: {
      BANK_ENCRYPTION_KEY: BANK_KEY,
      FIRST_PURCHASE_BONUS_PERCENT: '0',
      RANK_GIFT_DISCOUNT_ENABLED: 'false',
      AGENCIES_ENABLED: agenciesEnabled ? 'true' : 'false'
    }
  });
  for (const uid of ['primary', 'host', 'fan']) await approve(store, uid);
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'primary',
    isAgent: true, agentCommissionPercent: 20
  });
  await store.creditPlayPurchase({ uid: 'fan', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 5000, priceUsd: 20, purchaseToken: 'pt_split_1' });
  const recruited = await store.recruitSubAgent({ agentUid: 'primary', subAgentName: 'secondary', country: 'EG' });
  const secondaryUid = recruited.membership.uid;
  const code = (await store.ensureUser({ uid: secondaryUid })).user.referralCode;
  await store.applyForHost({ uid: 'host', agencyName: 'agency one', agentCode: code });
  return { store, clock, secondaryUid };
}

function commissionRows(store, uid) {
  return store.ledger.filter((e) => e.uid === uid && e.entryType === 'AGENT_COMMISSION');
}

test('flag off: a gift to a host with a parented agent pays the frozen rate in one row', async () => {
  const { store, secondaryUid } = await fixture(false);
  await store.sendGiftAtomic({ senderUid: 'fan', recipientUid: 'host', giftId: GIFT, idempotencyKey: 'off_1' });
  const agentRows = commissionRows(store, secondaryUid);
  assert.equal(agentRows.length, 1, 'one commission row, as today');
  assert.equal(agentRows[0].delta, 120, 'the frozen 20% of the gift');
  assert.equal(commissionRows(store, 'primary').length, 0, 'the flag off pays no primary');
});

test('flag on: the same gift pays the live rate and splits it into two rows', async () => {
  const { store, secondaryUid } = await fixture(true);
  await store.sendGiftAtomic({ senderUid: 'fan', recipientUid: 'host', giftId: GIFT, idempotencyKey: 'on_1' });
  const agentRows = commissionRows(store, secondaryUid);
  const primaryRows = commissionRows(store, 'primary');
  assert.equal(agentRows.length, 1);
  assert.equal(primaryRows.length, 1);
  assert.equal(agentRows[0].delta + primaryRows[0].delta, 120, 'the two rows sum to the agent share');
  assert.equal(primaryRows[0].delta, 12, 'the primary takes its 10% cut of the share');
  assert.equal(agentRows[0].delta, 108, 'the agent keeps the remainder');
  assert.equal(agentRows[0].referenceId, 'host', 'the reference is still the host, not the gift');
  assert.equal(primaryRows[0].referenceId, 'host');
  assert.equal(agentRows[0].metadata.commissionRole, 'AGENT');
  assert.equal(primaryRows[0].metadata.commissionRole, 'PRIMARY');
  assert.equal(primaryRows[0].metadata.giftKey, 'on_1');
});

test('flag on: a rate change after attribution reaches the next gift', async () => {
  const { store, secondaryUid } = await fixture(true);
  await store.sendGiftAtomic({ senderUid: 'fan', recipientUid: 'host', giftId: GIFT, idempotencyKey: 'rate_1' });
  const before = commissionRows(store, secondaryUid)[0].delta + commissionRows(store, 'primary')[0].delta;
  assert.equal(before, 120, '20% of the gift');

  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'primary',
    agentCommissionPercent: 35
  });
  await store.sendGiftAtomic({ senderUid: 'fan', recipientUid: 'host', giftId: GIFT, idempotencyKey: 'rate_2' });
  // The ledger is newest-first, so the row for a gift is found by its key rather than by position.
  const byKey = (rows, key) => rows.find((e) => e.metadata && e.metadata.giftKey === key);
  const rows = commissionRows(store, secondaryUid);
  const primaryRows = commissionRows(store, 'primary');
  assert.equal(rows.length, 2);
  assert.equal(primaryRows.length, 2);
  const agent2 = byKey(rows, 'rate_2');
  const primary2 = byKey(primaryRows, 'rate_2');
  assert.ok(agent2 && primary2, 'both rows of the second gift carry its key');
  assert.equal(agent2.delta + primary2.delta, 210, 'the second gift pays the new rate: 35% of 600');
  assert.equal(primary2.delta, 21, 'and the cut follows the same rate');
});

test('flag on: a primary with no stored cut takes the shipped 10%, and the default is not a column value', async () => {
  const { store, secondaryUid } = await fixture(true);
  await store.sendGiftAtomic({ senderUid: 'fan', recipientUid: 'host', giftId: GIFT, idempotencyKey: 'def_1' });
  const primaryRows = commissionRows(store, 'primary');
  assert.equal(primaryRows[0].metadata.primaryCutPercent, 10);
  assert.equal(primaryRows[0].delta, Math.floor((120 * 10) / 100));
  assert.equal(commissionRows(store, secondaryUid)[0].delta, 120 - primaryRows[0].delta);
});

test('flag on: the cut floors and the agent keeps the remainder, so the rows never overpay', async () => {
  const { store, secondaryUid } = await fixture(true);
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'primary',
    primaryCutPercent: 33
  });
  await store.sendGiftAtomic({ senderUid: 'fan', recipientUid: 'host', giftId: GIFT, idempotencyKey: 'floor_1' });
  const agentRows = commissionRows(store, secondaryUid);
  const primaryRows = commissionRows(store, 'primary');
  assert.equal(primaryRows[0].delta, 39, 'floor(120 * 33 / 100)');
  assert.equal(agentRows[0].delta, 81, 'the remainder, not floor(120 * 67 / 100)');
  assert.equal(agentRows[0].delta + primaryRows[0].delta, 120);
});

test('flag on: the primary cut is refused outside 0..50 with its own code', async () => {
  const { store } = await fixture(true);
  for (const bad of [-1, 51, 12.5]) {
    await assert.rejects(
      () => store.adminSetUserRolesAndCommission({
        reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'primary',
        primaryCutPercent: bad
      }),
      (err) => err.code === 'INVALID_PRIMARY_CUT',
      `cut ${bad} must be refused`
    );
  }
});

// The ceiling has three moments, because the agent's rate and the host's rate are set on different
// accounts by different people, and attribution is what puts them into the same arithmetic. Each is
// refused where it happens, with its own code, rather than clamped at split time.

test('moment one: an agent rate above its hosts\' ceiling is refused where it is set', async () => {
  const { store } = await fixture(true);
  // The primary's own host rate is lowered first, so the pair check (two rates on ONE account) is
  // happy and the refusal below can only come from the ceiling that compares two accounts.
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'primary', hostCommissionPercent: 10
  });
  // The host under this agent's SECONDARY is moved to 60, which the admin path allows at an agent
  // rate of 20. The ceiling must then come from the whole subtree (60 -> 25), not from the direct
  // children: a direct-children scan would find no hosts here and fall back to the default 50.
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'host', hostCommissionPercent: 60
  });
  await assert.rejects(
    () => store.adminSetUserRolesAndCommission({
      reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'primary', agentCommissionPercent: 50
    }),
    (err) => err.code === 'AGENT_RATE_EXCEEDS_HOST_CEILING' && err.details.ceiling === 25
      && err.details.maxHostRate === 60
  );
  // At the ceiling it is accepted, and the split pays it without clipping. The host goes back to 50
  // first, so the ceiling is 35 again and the pair is a legal one.
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'host', hostCommissionPercent: 50
  });
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'primary', agentCommissionPercent: 35
  });
  await store.sendGiftAtomic({ senderUid: 'fan', recipientUid: 'host', giftId: GIFT, idempotencyKey: 'ceil_1' });
  const rows = store.ledger.filter((e) => e.entryType === 'AGENT_COMMISSION' && e.metadata && e.metadata.giftKey === 'ceil_1');
  assert.equal(rows.reduce((t, e) => t + e.delta, 0), 210, '35% of the gift, paid in full');
});

test('moment two: a host rate that would clip its agent is refused where it is set', async () => {
  const { store } = await fixture(true);
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'primary', agentCommissionPercent: 35
  });
  // 100 - 15 floor - 35 agent = 50 for the host.
  await assert.rejects(
    () => store.adminSetUserRolesAndCommission({
      reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'host', hostCommissionPercent: 60
    }),
    (err) => err.code === 'HOST_RATE_EXCEEDS_AGENT_CEILING' && err.details.ceiling === 50
      && err.details.agentRate === 35
  );
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'host', hostCommissionPercent: 50
  });
});

test('moment three: attribution is refused when the pair would clip, naming both rates', async () => {
  const { store } = await fixture(true);
  // A host at 60 who is not attributed yet: moment two cannot see an agent, so this is allowed.
  await approve(store, 'host2');
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'host2', isHost: true, hostCommissionPercent: 60
  });
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'primary', agentCommissionPercent: 35
  });
  const secondary = [...store.agencyMemberships.values()].find((m) => m.parentAgentUid === 'primary');
  await assert.rejects(
    () => store.assignHostToSubAgent({ actorUid: 'primary', hostUid: 'host2', subAgentUid: secondary.uid }),
    (err) => err.code === 'ATTRIBUTION_RATES_CLIP' && err.details.hostRate === 60
      && err.details.agentRate === 35 && err.details.ceiling === 25
  );
  assert.equal(store.users.get('host2').subAgentUid, null, 'nothing was attributed');
});

// A HOST hangs below a HOST through the real route: `applyForHost` resolves any user with a
// membership row, whatever its role, so a host who applies with another host's code is attributed
// under that host. The Postgres CTE walks every row and filters the role only at the end; the
// memory walk used to stop at a HOST and count it, so the same admin call was accepted here and
// refused there, and the store that accepted is the one whose guard exists to stop the clip.
test('a host attributed under a host is inside the ceiling in the memory store', async () => {
  const { store } = await fixture(true);
  await approve(store, 'hostB');
  // hostB is priced at 60 while it has no membership row, so moment two has no agent to compare
  // with and the pair on this one account is legal.
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'hostB', isHost: true, hostCommissionPercent: 60
  });
  const hostACode = (await store.ensureUser({ uid: 'host' })).user.referralCode;
  const applied = await store.applyForHost({ uid: 'hostB', agencyName: 'agency two', agentCode: hostACode });
  assert.equal(applied.agentCodeOutcome, 'APPLIED', 'the host code attributed hostB under hostA');
  assert.equal(store.agencyMemberships.get('hostB').parentAgentUid, 'host', 'hostB hangs below a HOST');
  // The primary's own host rate is lowered so the pair check on ONE account is happy, and the
  // refusal below can only come from the ceiling that walks the subtree.
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'primary', hostCommissionPercent: 10
  });
  // The subtree reads 50 (hostA) and 60 (hostB), so the ceiling is 25. A walk that stopped at hostA
  // read only 50, called the ceiling 35, and accepted this rate.
  await assert.rejects(
    () => store.adminSetUserRolesAndCommission({
      reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'primary', agentCommissionPercent: 30
    }),
    (err) => err.code === 'AGENT_RATE_EXCEEDS_HOST_CEILING' && err.details.maxHostRate === 60
      && err.details.ceiling === 25
  );
});

// The card's rate label has to be the rate the split pays. With the flag on and a primary above the
// agent, that is the primary's live rate, not the copy frozen on the membership row when the agent
// was recruited: a rate change after attribution moves the money, and the label used to stay behind.
test('flag on: the card reports the rate the split paid, not the frozen one', async () => {
  const { store, secondaryUid } = await fixture(true);
  assert.equal(store.agencyMemberships.get(secondaryUid).commissionPercent, 20, 'the row froze 20 at recruitment');
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'primary', agentCommissionPercent: 35
  });
  await store.sendGiftAtomic({ senderUid: 'fan', recipientUid: 'host', giftId: GIFT, idempotencyKey: 'card_1' });
  const paid = commissionRows(store, secondaryUid).concat(commissionRows(store, 'primary'))
    .filter((e) => e.metadata && e.metadata.giftKey === 'card_1')
    .reduce((total, e) => total + e.delta, 0);
  assert.equal(paid, 210, 'the ledger paid 35% of the gift');
  const card = (await store.getAgencyDashboard('primary')).subAgents.find((s) => s.uid === secondaryUid);
  assert.equal(card.commissionPercent, 35, 'the card reports the rate the ledger paid');
  assert.notEqual(card.commissionPercent, 20, 'and not the frozen row');
  assert.equal(paid / GIFT_COST * 100, card.commissionPercent, 'label and payment are the same number');
});

// The same three moments against real Postgres. Skipped unless a database is configured; the CI
// postgres-money job is where they run.
const PG_URL = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const pgSkip = PG_URL ? false : 'no Postgres configured (set AUDIT_PG_URL)';

async function pgAgencyFixture() {
  const { createLedgerStore } = await import('../src/ledgerStore.js');
  const store = await createLedgerStore({
    ...process.env,
    DATABASE_URL: PG_URL,
    NODE_ENV: 'test',
    BANK_ENCRYPTION_KEY: BANK_KEY,
    PAYOUT_SETTLEMENT_HOLD_HOURS: '0',
    AGENCIES_ENABLED: 'true'
  });
  const tag = `ag_split_${process.pid}_${Date.now().toString(36)}`;
  const primary = `${tag}_primary`;
  const host = `${tag}_host`;
  const host2 = `${tag}_host2`;
  await store.ensureUser({ uid: primary, displayName: primary });
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: primary, isAgent: true, agentCommissionPercent: 20 });
  const recruited = await store.recruitSubAgent({ agentUid: primary, subAgentName: 'pg secondary', country: 'EG' });
  const secondary = recruited.membership.uid;
  for (const uid of [host, host2]) {
    await store.ensureUser({ uid, displayName: uid });
    await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: uid, isHost: true, hostCommissionPercent: 50 });
  }
  return { store, primary, secondary, host, host2 };
}

test('Postgres moment one: an agent rate above its hosts\' ceiling is refused', { skip: pgSkip }, async () => {
  const { store, primary, secondary, host } = await pgAgencyFixture();
  await store.assignHostToSubAgent({ actorUid: primary, hostUid: host, subAgentUid: secondary });
  await store.pool.query(`UPDATE users SET host_commission_percent = 60 WHERE uid = $1`, [host]);
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: primary, hostCommissionPercent: 10 });
  await assert.rejects(
    () => store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: primary, agentCommissionPercent: 50 }),
    (err) => err.code === 'AGENT_RATE_EXCEEDS_HOST_CEILING' && err.details.ceiling === 25
  );
  await store.close?.();
});

test('Postgres moment two: a host rate that would clip its agent is refused', { skip: pgSkip }, async () => {
  const { store, primary, secondary, host } = await pgAgencyFixture();
  await store.assignHostToSubAgent({ actorUid: primary, hostUid: host, subAgentUid: secondary });
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: primary, agentCommissionPercent: 35 });
  await assert.rejects(
    () => store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: host, hostCommissionPercent: 60 }),
    (err) => err.code === 'HOST_RATE_EXCEEDS_AGENT_CEILING' && err.details.ceiling === 50
  );
  await store.close?.();
});

test('Postgres moment three: attribution is refused when the pair would clip', { skip: pgSkip }, async () => {
  const { store, primary, secondary, host2 } = await pgAgencyFixture();
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: host2, hostCommissionPercent: 60 });
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: primary, agentCommissionPercent: 35 });
  await assert.rejects(
    () => store.assignHostToSubAgent({ actorUid: primary, hostUid: host2, subAgentUid: secondary }),
    (err) => err.code === 'ATTRIBUTION_RATES_CLIP' && err.details.hostRate === 60
      && err.details.agentRate === 35 && err.details.ceiling === 25
  );
  const row = await store.pool.query(`SELECT sub_agent_uid FROM users WHERE uid = $1`, [host2]);
  assert.equal(row.rows[0].sub_agent_uid, null, 'nothing was attributed');
  await store.close?.();
});

test('Postgres: a host attributed under a host is inside the ceiling', { skip: pgSkip }, async () => {
  const { store, primary, secondary, host, host2 } = await pgAgencyFixture();
  await store.assignHostToSubAgent({ actorUid: primary, hostUid: host, subAgentUid: secondary });
  // The row is written directly because what this pins is the walk, not the attribution route: the
  // memory twin proves `applyForHost` builds exactly this shape. host2 hangs below host, which is a
  // HOST, and the CTE has to descend through it.
  await store.pool.query(
    `INSERT INTO agency_memberships (uid, agency_id, role, parent_agent_uid, commission_percent)
     SELECT $1, agency_id, 'HOST', $2, 0 FROM agency_memberships WHERE uid = $2`,
    [host2, host]
  );
  await store.pool.query(`UPDATE users SET host_commission_percent = 60 WHERE uid = $1`, [host2]);
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: primary, hostCommissionPercent: 10 });
  await assert.rejects(
    () => store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: primary, agentCommissionPercent: 30 }),
    (err) => err.code === 'AGENT_RATE_EXCEEDS_HOST_CEILING' && err.details.maxHostRate === 60
      && err.details.ceiling === 25
  );
  await store.close?.();
});

test('Postgres: the dashboard reports the live rate, not the frozen row', { skip: pgSkip }, async () => {
  const { store, primary, secondary } = await pgAgencyFixture();
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: primary, agentCommissionPercent: 35 });
  const dash = await store.getAgencyDashboard(primary);
  const card = dash.subAgents.find((s) => s.uid === secondary);
  assert.equal(card.commissionPercent, 35, 'the card reports the primary live rate the split pays');
  const frozen = await store.pool.query(`SELECT commission_percent FROM agency_memberships WHERE uid = $1`, [secondary]);
  assert.notEqual(Number(frozen.rows[0].commission_percent), 35, 'the frozen row is still what it was');
  await store.close?.();
});

test('a pair that clips was paid at the ceiling and recorded, not refused and not silent', async () => {
  const { store, secondaryUid } = await fixture(true);
  // A pair written before the three checks existed: the agent's rate goes to 50 while the host sits
  // at 50, which the admin path refuses now. Writing it directly is the only way to reach this state.
  store.users.get('primary').agentCommissionPercent = 50;
  const sent = await store.sendGiftAtomic({ senderUid: 'fan', recipientUid: 'host', giftId: GIFT, idempotencyKey: 'legacy_1' });
  assert.ok(sent, 'the buyer s gift is never refused for two agents rates');

  const rows = commissionRows(store, secondaryUid).concat(commissionRows(store, 'primary'))
    .filter((e) => e.metadata && e.metadata.giftKey === 'legacy_1');
  assert.equal(rows.reduce((t, e) => t + e.delta, 0), 210, 'paid at the ceiling s 35%, not the requested 50%');
  const clipped = store.auditLogs.filter((e) => e.action === 'AGENCY_RATE_CLIPPED' && e.details.giftKey === undefined
    && e.details.hostUid === 'host');
  assert.equal(clipped.length, 1, 'the clip is recorded once');
  assert.equal(clipped[0].details.agentRateRequested, 50);
  assert.equal(clipped[0].details.agentRateApplied, 35);
  assert.equal(rows[0].metadata.clipped, true);
});
