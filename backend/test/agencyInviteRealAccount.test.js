// A secondary agent is a real account that accepted an invite, not a uid this server minted.
//
// The defect this file pins: `recruitSubAgent` minted `sub_<10 hex>` and wrote the membership against
// it. Nothing created an auth record, so the account the commission accrued to could never sign in -
// no payout destination, no withdrawal, no notification, no agreement on record. The fix is an invite
// with a state, accepted by the invitee in their own account, with the membership written at accept
// time against the uid that accepted.
//
// Every refusal below is one the accept path has to make, and each names its own code so a client can
// tell "already somebody's agent" from "this offer expired". The last test proves the money split is
// untouched: a real account recruited through the invite pays exactly the rows and deltas the split
// paid for a minted one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, isLegacyMintedUid } from '../src/ledgerStore.js';

process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const BANK_KEY = 'k'.repeat(32);
const INVITEE_PHONE = '+201000000123';
const OTHER_PHONE = '+201000000999';
const PRIMARY_PHONE = '+201111111111';
const DAY_MS = 24 * 60 * 60 * 1000;

function makeStore({ now = 1_750_000_000_000, env = {} } = {}) {
  const clock = { now };
  const store = new MemoryLedgerStore({
    nowProvider: () => clock.now,
    env: {
      BANK_ENCRYPTION_KEY: BANK_KEY,
      FIRST_PURCHASE_BONUS_PERCENT: '0',
      RANK_GIFT_DISCOUNT_ENABLED: 'false',
      AGENCIES_ENABLED: 'true',
      ...env
    }
  });
  return { store, clock };
}

/** A real account: a user row with a verified contact, past the age gate. */
async function realAccount(store, uid, { phone = '', email = '' } = {}) {
  await store.ensureUser({
    uid,
    displayName: uid,
    phoneNumber: phone,
    phoneVerified: Boolean(phone),
    email,
    emailVerified: Boolean(email)
  });
  await store.submitAgeVerification({
    uid, displayName: uid, email: email || `${uid}@e.com`, dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1
  });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
}

async function makeAgent(store, uid) {
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: uid, isAgent: true, agentCommissionPercent: 20
  });
}

async function fixture() {
  const { store, clock } = makeStore();
  await realAccount(store, 'primary', { phone: PRIMARY_PHONE });
  await makeAgent(store, 'primary');
  await realAccount(store, 'invitee', { phone: INVITEE_PHONE });
  return { store, clock };
}

test('an invite creates no account and no membership: nothing is minted', async () => {
  const { store } = await fixture();
  const usersBefore = store.users.size;
  const membershipsBefore = store.agencyMemberships.size;

  const res = await store.createSubAgentInvite({ agentUid: 'primary', inviteePhone: '+201000000555' });

  assert.equal(res.invite.state, 'PENDING');
  assert.equal(res.invite.commissionPercent, 20, 'the rate the primary holds is the rate offered');
  assert.equal(store.users.size, usersBefore, 'no user row for a person who has not signed up');
  assert.equal(store.agencyMemberships.size, membershipsBefore, 'no membership before an acceptance');
  assert.equal(
    [...store.users.keys()].some((uid) => isLegacyMintedUid(uid)),
    false,
    'and no uid this server invented'
  );
});

test('the invite stores only the contact delivering it needs', async () => {
  const { store } = await fixture();
  const { invite } = await store.createSubAgentInvite({ agentUid: 'primary', inviteePhone: INVITEE_PHONE });
  assert.equal(invite.inviteePhone, INVITEE_PHONE);
  assert.equal(invite.inviteeEmail, '');
  // The audit row is the other place this row's content lands, and a second copy of somebody else's
  // number is a second place to delete it.
  const audit = store.auditLogs.find((a) => a.action === 'SUB_AGENT_INVITED' && a.targetId === invite.id);
  assert.ok(audit, 'the offer is audited');
  assert.equal(JSON.stringify(audit.details).includes('201000000123'), false, 'and the number is not in it');
});

test('accepting writes the membership against the real account, at accept time', async () => {
  const { store } = await fixture();
  const { invite } = await store.createSubAgentInvite({ agentUid: 'primary', inviteePhone: INVITEE_PHONE });
  assert.equal(store.agencyMemberships.has('invitee'), false, 'nothing is bound before the accept');

  const accepted = await store.acceptSubAgentInvite({ inviteId: invite.id, uid: 'invitee' });

  assert.equal(accepted.invite.state, 'ACCEPTED');
  assert.equal(accepted.invite.acceptedUid, 'invitee', 'the row records who agreed');
  assert.ok(accepted.invite.decidedAtMs, 'and when');
  const row = store.agencyMemberships.get('invitee');
  assert.equal(row.uid, 'invitee', 'the membership names the account that accepted');
  assert.equal(row.parentAgentUid, 'primary');
  assert.equal(row.commissionPercent, 20);
  assert.equal(row.role, 'SUB_AGENT');
  assert.equal(row.legacyMinted, false, 'a real account is not a legacy row');
  assert.equal(isLegacyMintedUid('invitee'), false);
});

test('refuses a self-invite', async () => {
  const { store } = await fixture();
  await assert.rejects(
    () => store.createSubAgentInvite({ agentUid: 'primary', inviteePhone: PRIMARY_PHONE }),
    (err) => err.code === 'SUB_AGENT_SELF_INVITE' && err.statusCode === 400
  );
  assert.equal(store.agencyInvites.size, 0, 'nothing was written');
});

test('refuses a duplicate pending invite to the same person, and allows one once the first is withdrawn', async () => {
  const { store } = await fixture();
  await store.createSubAgentInvite({ agentUid: 'primary', inviteePhone: INVITEE_PHONE });
  await assert.rejects(
    () => store.createSubAgentInvite({ agentUid: 'primary', inviteePhone: INVITEE_PHONE }),
    (err) => err.code === 'SUB_AGENT_INVITE_DUPLICATE' && err.statusCode === 409
  );

  const { invites } = await store.listSubAgentInvites({ agentUid: 'primary' });
  assert.equal(invites.length, 1, 'the second create wrote nothing');
  await store.cancelSubAgentInvite({ inviteId: invites[0].id, actorUid: 'primary' });
  const again = await store.createSubAgentInvite({ agentUid: 'primary', inviteePhone: INVITEE_PHONE });
  assert.equal(again.invite.state, 'PENDING', 'a withdrawn offer is not a standing one');
});

test('refuses an expired invite, and the row says so afterwards', async () => {
  const { store, clock } = await fixture();
  const { invite } = await store.createSubAgentInvite({ agentUid: 'primary', inviteePhone: INVITEE_PHONE });

  clock.now += 15 * DAY_MS; // one day past the 14-day window

  await assert.rejects(
    () => store.acceptSubAgentInvite({ inviteId: invite.id, uid: 'invitee' }),
    (err) => err.code === 'SUB_AGENT_INVITE_EXPIRED' && err.statusCode === 410
  );
  assert.equal(store.agencyInvites.get(invite.id).state, 'EXPIRED', 'the refusal is written down, not only computed');
  assert.equal(store.agencyMemberships.has('invitee'), false);
  const { invites } = await store.listSubAgentInvites({ agentUid: 'primary' });
  assert.equal(invites[0].state, 'EXPIRED', 'and the inviter sees the same state the accept refused');
  assert.equal(invites[0].acceptedUid, null);
});

test("refuses a rate above this agency's ceiling, and names both rates it compared", async () => {
  const { store } = await fixture();
  // No host under this agency yet, so the economy default stands in: 100 - 15 floor - 50 = 35.
  await assert.rejects(
    () => store.createSubAgentInvite({ agentUid: 'primary', inviteePhone: INVITEE_PHONE, commissionPercent: 40 }),
    (err) => err.code === 'AGENT_RATE_EXCEEDS_HOST_CEILING'
      && err.details.ceiling === 35 && err.details.maxHostRate === 50
  );
  const atCeiling = await store.createSubAgentInvite({ agentUid: 'primary', inviteePhone: INVITEE_PHONE, commissionPercent: 35 });
  assert.equal(atCeiling.invite.commissionPercent, 35, 'the ceiling itself is allowed');
});

test('refuses the accept when the ceiling moved below the rate that was offered', async () => {
  const { store } = await fixture();
  const { invite } = await store.createSubAgentInvite({ agentUid: 'primary', inviteePhone: INVITEE_PHONE, commissionPercent: 35 });
  // A host at 60% arrives under this agency after the offer went out, which moves the ceiling to 25.
  // The row is written directly because that is how the state is reached: attribution refuses this
  // pair now (moment three), and a row that predates the check is what a live agency actually holds.
  await realAccount(store, 'host_x', {});
  store.users.get('host_x').hostCommissionPercent = 60;
  store.agencyMemberships.set('host_x', {
    id: 'host_x', uid: 'host_x', agencyId: 'ag_primary', parentAgentUid: 'primary', role: 'HOST', commissionPercent: 0
  });

  await assert.rejects(
    () => store.acceptSubAgentInvite({ inviteId: invite.id, uid: 'invitee' }),
    (err) => err.code === 'SUB_AGENT_INVITE_RATE_TOO_HIGH'
      && err.details.commissionPercent === 35 && err.details.ceiling === 25
  );
  assert.equal(store.agencyMemberships.has('invitee'), false, 'a rate the split would clip is refused, not accepted and clipped');
});

test('refuses an account that already has a parent', async () => {
  const { store } = await fixture();
  const { invite } = await store.createSubAgentInvite({ agentUid: 'primary', inviteePhone: INVITEE_PHONE });
  // The invitee becomes a host under this agency while the offer stands.
  const code = (await store.ensureUser({ uid: 'primary' })).user.referralCode;
  const applied = await store.applyForHost({ uid: 'invitee', agencyName: 'agency one', agentCode: code });
  assert.equal(applied.agentCodeOutcome, 'APPLIED');

  await assert.rejects(
    () => store.acceptSubAgentInvite({ inviteId: invite.id, uid: 'invitee' }),
    (err) => err.code === 'SUB_AGENT_ALREADY_PARENTED' && err.details.parentAgentUid === 'primary'
  );
  assert.equal(store.agencyMemberships.get('invitee').role, 'HOST', 'the row it already had is untouched');
});

test('refuses an account that already runs its own agency', async () => {
  const { store } = await fixture();
  await realAccount(store, 'agent_2', { phone: OTHER_PHONE });
  await makeAgent(store, 'agent_2');
  const { invite } = await store.createSubAgentInvite({ agentUid: 'primary', inviteePhone: OTHER_PHONE });

  await assert.rejects(
    () => store.acceptSubAgentInvite({ inviteId: invite.id, uid: 'agent_2' }),
    (err) => err.code === 'SUB_AGENT_ALREADY_AN_AGENT' && err.details.role === 'AGENT'
  );
});

test('refuses an account the invite was not addressed to', async () => {
  const { store } = await fixture();
  await realAccount(store, 'stranger', { phone: OTHER_PHONE });
  const { invite } = await store.createSubAgentInvite({ agentUid: 'primary', inviteePhone: INVITEE_PHONE });

  await assert.rejects(
    () => store.acceptSubAgentInvite({ inviteId: invite.id, uid: 'stranger' }),
    (err) => err.code === 'SUB_AGENT_INVITE_NOT_ADDRESSED' && err.statusCode === 403
  );
  assert.equal(store.agencyMemberships.has('stranger'), false);
});

test('refuses an account that has not proved it owns the contact the offer was sent to', async () => {
  const { store } = await fixture();
  // The same number, on an account that never verified it.
  await store.ensureUser({ uid: 'unverified', displayName: 'unverified', phoneNumber: INVITEE_PHONE, phoneVerified: false });
  await store.submitAgeVerification({
    uid: 'unverified', displayName: 'unverified', email: 'unverified@e.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1
  });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'unverified', decision: 'APPROVED' });

  const { invite } = await store.createSubAgentInvite({ agentUid: 'primary', inviteePhone: INVITEE_PHONE });
  await assert.rejects(
    () => store.acceptSubAgentInvite({ inviteId: invite.id, uid: 'unverified' }),
    (err) => err.code === 'SUB_AGENT_INVITE_NOT_ADDRESSED'
  );
  assert.deepEqual(
    (await store.listMySubAgentInvites({ uid: 'unverified' })).invites,
    [],
    'and the list does not offer it to them either'
  );
});

test('refuses an account that has not passed the age gate anyone who earns passes', async () => {
  const { store } = await fixture();
  await store.ensureUser({ uid: 'not_yet', displayName: 'not_yet', phoneNumber: OTHER_PHONE, phoneVerified: true });
  const { invite } = await store.createSubAgentInvite({ agentUid: 'primary', inviteePhone: OTHER_PHONE });

  await assert.rejects(
    () => store.acceptSubAgentInvite({ inviteId: invite.id, uid: 'not_yet' }),
    (err) => err.code === 'AGE_VERIFICATION_REQUIRED' && err.statusCode === 403
  );
  assert.equal(store.agencyMemberships.has('not_yet'), false, 'nothing can accrue to an unverified account');
});

test('a minted row is an attribution record, not an account', async () => {
  const { store } = await fixture();
  const minted = await store.recruitSubAgent({ agentUid: 'primary', subAgentName: 'legacy one', country: 'EG' });
  const mintedUid = minted.membership.uid;
  assert.equal(isLegacyMintedUid(mintedUid), true, 'the deprecated path still writes the old shape');

  const card = (await store.getAgencyDashboard('primary')).subAgents.find((s) => s.uid === mintedUid);
  assert.equal(card.legacyMinted, true, 'the dashboard says there is no account behind it');
  assert.equal(isLegacyMintedUid('invitee'), false, 'and a real account is not flagged');

  // Even addressed to it, a minted row cannot be the thing that accepts an offer.
  const mintedUser = store.users.get(mintedUid);
  mintedUser.phoneNumber = OTHER_PHONE;
  mintedUser.phoneVerified = true;
  mintedUser.ageVerified = true;
  const { invite } = await store.createSubAgentInvite({ agentUid: 'primary', inviteePhone: OTHER_PHONE });
  await assert.rejects(
    () => store.acceptSubAgentInvite({ inviteId: invite.id, uid: mintedUid }),
    (err) => err.code === 'SUB_AGENT_LEGACY_NOT_AN_ACCOUNT' && err.statusCode === 409
  );
});

test('declining belongs to the invitee alone, and a declined offer cannot be accepted', async () => {
  const { store } = await fixture();
  await realAccount(store, 'stranger', { phone: OTHER_PHONE });
  const { invite } = await store.createSubAgentInvite({ agentUid: 'primary', inviteePhone: INVITEE_PHONE });

  await assert.rejects(
    () => store.declineSubAgentInvite({ inviteId: invite.id, uid: 'stranger' }),
    (err) => err.code === 'SUB_AGENT_INVITE_NOT_ADDRESSED'
  );
  const declined = await store.declineSubAgentInvite({ inviteId: invite.id, uid: 'invitee' });
  assert.equal(declined.invite.state, 'DECLINED');
  await assert.rejects(
    () => store.acceptSubAgentInvite({ inviteId: invite.id, uid: 'invitee' }),
    (err) => err.code === 'SUB_AGENT_INVITE_NOT_PENDING' && err.details.state === 'DECLINED'
  );
  assert.equal(store.agencyMemberships.has('invitee'), false);
});

test('only the agency that sent an offer may withdraw it', async () => {
  const { store } = await fixture();
  await realAccount(store, 'agent_2', { phone: OTHER_PHONE });
  await makeAgent(store, 'agent_2');
  const { invite } = await store.createSubAgentInvite({ agentUid: 'primary', inviteePhone: INVITEE_PHONE });

  await assert.rejects(
    () => store.cancelSubAgentInvite({ inviteId: invite.id, actorUid: 'agent_2' }),
    (err) => err.code === 'NOT_AGENCY_OWNER' && err.statusCode === 403
  );
  assert.equal(store.agencyInvites.get(invite.id).state, 'PENDING', 'nothing moved');
  const cancelled = await store.cancelSubAgentInvite({ inviteId: invite.id, actorUid: 'primary' });
  assert.equal(cancelled.invite.state, 'CANCELLED');
  await assert.rejects(
    () => store.acceptSubAgentInvite({ inviteId: invite.id, uid: 'invitee' }),
    (err) => err.code === 'SUB_AGENT_INVITE_NOT_PENDING' && err.details.state === 'CANCELLED'
  );
});

test("the invitee's list shows the standing offers addressed to a contact they verified", async () => {
  const { store } = await fixture();
  await store.createSubAgentInvite({ agentUid: 'primary', inviteePhone: INVITEE_PHONE });

  const mine = await store.listMySubAgentInvites({ uid: 'invitee' });
  assert.equal(mine.invites.length, 1);
  assert.equal(mine.invites[0].state, 'PENDING');
  assert.equal(mine.invites[0].invitingAgencyName.length > 0, true, 'the invitee can see which agency is asking');
  assert.equal(mine.invites[0].inviterName, 'primary');

  await store.declineSubAgentInvite({ inviteId: mine.invites[0].id, uid: 'invitee' });
  assert.deepEqual((await store.listMySubAgentInvites({ uid: 'invitee' })).invites, [], 'a decided offer is not offered again');
});

test('the dashboard carries the offers still standing', async () => {
  const { store } = await fixture();
  await store.createSubAgentInvite({ agentUid: 'primary', inviteePhone: INVITEE_PHONE });
  const dash = await store.getAgencyDashboard('primary');
  assert.equal(dash.invites.length, 1);
  assert.equal(dash.invites[0].state, 'PENDING');
  assert.deepEqual(dash.subAgents, [], 'an offer is not a sub-agent until it is accepted');
});

// The one thing that must not change: the money. A real account recruited through an invite is paid by
// exactly the rows and deltas a minted one was, because the split reads the membership row and the
// membership row is the only thing this work touches.
test('a real accepted account is paid by the same split, with the same numbers', async () => {
  const { store } = await fixture();
  await realAccount(store, 'host', {});
  await realAccount(store, 'fan', {});
  await store.creditPlayPurchase({
    uid: 'fan', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 5000, priceUsd: 20, purchaseToken: 'pt_invite_split_1'
  });

  const { invite } = await store.createSubAgentInvite({ agentUid: 'primary', inviteePhone: INVITEE_PHONE });
  await store.acceptSubAgentInvite({ inviteId: invite.id, uid: 'invitee' });
  const code = (await store.ensureUser({ uid: 'invitee' })).user.referralCode;
  const applied = await store.applyForHost({ uid: 'host', agencyName: 'agency one', agentCode: code });
  assert.equal(applied.agentCodeOutcome, 'APPLIED', "the accepted account's own code attributes a host");

  await store.sendGiftAtomic({ senderUid: 'fan', recipientUid: 'host', giftId: 'gift_rocket', idempotencyKey: 'invite_split_1' });

  const agentRows = store.ledger.filter((e) => e.uid === 'invitee' && e.entryType === 'AGENT_COMMISSION');
  const primaryRows = store.ledger.filter((e) => e.uid === 'primary' && e.entryType === 'AGENT_COMMISSION');
  assert.equal(agentRows.length, 1, 'one commission row to the agent');
  assert.equal(primaryRows.length, 1, 'and one to the primary');
  assert.equal(agentRows[0].delta + primaryRows[0].delta, 120, '20% of the 600-coin gift, split as before');
  assert.equal(primaryRows[0].delta, 12, "the primary's 10% cut");
  assert.equal(agentRows[0].delta, 108, 'the agent keeps the remainder');
  assert.equal(agentRows[0].referenceId, 'host');
  assert.equal(agentRows[0].metadata.commissionRole, 'AGENT');
  assert.equal(primaryRows[0].metadata.commissionRole, 'PRIMARY');
});

test('an invite addressed to an email is accepted by the account that verified that email', async () => {
  const { store } = await fixture();
  await realAccount(store, 'emailer', { email: 'Invitee@Example.com' });

  const { invite } = await store.createSubAgentInvite({ agentUid: 'primary', inviteeEmail: 'invitee@example.com' });
  assert.equal(invite.inviteeEmail, 'invitee@example.com', 'the address is stored the way the match compares it');
  assert.equal(invite.inviteePhone, '', 'and the unused contact is empty, not a second copy');

  const mine = await store.listMySubAgentInvites({ uid: 'emailer' });
  assert.equal(mine.invites.length, 1, 'an address is as good as a number once it is verified');

  const accepted = await store.acceptSubAgentInvite({ inviteId: invite.id, uid: 'emailer' });
  assert.equal(accepted.invite.state, 'ACCEPTED');
  assert.equal(store.agencyMemberships.get('emailer').parentAgentUid, 'primary');
});

test('an offer with no reachable contact is refused, so nothing is stored about nobody', async () => {
  const { store } = await fixture();
  for (const bad of [{}, { inviteePhone: '123' }, { inviteeEmail: 'not-an-email' }]) {
    await assert.rejects(
      () => store.createSubAgentInvite({ agentUid: 'primary', ...bad }),
      (err) => err.code === 'INVALID_INVITE_CONTACT' && err.statusCode === 400,
      `refused for ${JSON.stringify(bad)}`
    );
  }
  assert.equal(store.agencyInvites.size, 0, 'and none of them was written');
});

test('the open-offer cap is a bound on the endpoint, not a product decision', async () => {
  const { store } = await fixture();
  for (let i = 0; i < 50; i += 1) {
    await store.createSubAgentInvite({ agentUid: 'primary', inviteePhone: `+2010000${String(10000 + i)}` });
  }
  await assert.rejects(
    () => store.createSubAgentInvite({ agentUid: 'primary', inviteePhone: '+201999999999' }),
    (err) => err.code === 'SUB_AGENT_INVITE_LIMIT' && err.details.limit === 50 && err.statusCode === 429
  );
});

// -----------------------------------------------------------------------------------------------
// The same contract against real Postgres. Skipped unless a database is configured; the CI
// postgres-money job is where these run.
// -----------------------------------------------------------------------------------------------
const PG_URL = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const pgSkip = PG_URL ? false : 'no Postgres configured (set AUDIT_PG_URL)';

async function pgStore() {
  const { createLedgerStore } = await import('../src/ledgerStore.js');
  const store = await createLedgerStore({
    ...process.env,
    DATABASE_URL: PG_URL,
    NODE_ENV: 'test',
    BANK_ENCRYPTION_KEY: BANK_KEY,
    PAYOUT_SETTLEMENT_HOLD_HOURS: '0',
    AGENCIES_ENABLED: 'true'
  });
  return store;
}

async function pgRealAccount(store, uid, { phone = '' } = {}) {
  await store.ensureUser({ uid, displayName: uid, phoneNumber: phone, phoneVerified: Boolean(phone) });
  await store.submitAgeVerification({
    uid, displayName: uid, email: `${uid}@e.com`, dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1
  });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
}

async function pgFixture() {
  const store = await pgStore();
  const tag = `ag_inv_${process.pid}_${Date.now().toString(36)}`;
  const primary = `${tag}_primary`;
  const invitee = `${tag}_invitee`;
  const primaryPhone = `+2010${Math.floor(Math.random() * 9000000 + 1000000)}`;
  const inviteePhone = `+2011${Math.floor(Math.random() * 9000000 + 1000000)}`;
  await pgRealAccount(store, primary, { phone: primaryPhone });
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: primary, isAgent: true, agentCommissionPercent: 20
  });
  await pgRealAccount(store, invitee, { phone: inviteePhone });
  return { store, primary, invitee, primaryPhone, inviteePhone };
}

test('Postgres: an invite mints nothing, and the accept writes the membership for the real uid', { skip: pgSkip }, async () => {
  const { store, primary, invitee, inviteePhone } = await pgFixture();
  const before = await store.pool.query(`SELECT COUNT(*)::int AS n FROM users WHERE uid LIKE 'sub\\_%'`);
  const { invite } = await store.createSubAgentInvite({ agentUid: primary, inviteePhone });
  assert.equal(invite.state, 'PENDING');
  const after = await store.pool.query(`SELECT COUNT(*)::int AS n FROM users WHERE uid LIKE 'sub\\_%'`);
  assert.equal(after.rows[0].n, before.rows[0].n, 'no minted uid was written');
  const noRow = await store.pool.query(`SELECT 1 FROM agency_memberships WHERE uid = $1`, [invitee]);
  assert.equal(noRow.rowCount, 0, 'no membership before an acceptance');

  const accepted = await store.acceptSubAgentInvite({ inviteId: invite.id, uid: invitee });
  assert.equal(accepted.invite.state, 'ACCEPTED');
  const row = await store.pool.query(`SELECT * FROM agency_memberships WHERE uid = $1`, [invitee]);
  assert.equal(row.rowCount, 1);
  assert.equal(row.rows[0].parent_agent_uid, primary);
  assert.equal(Number(row.rows[0].commission_percent), 20);
  const stored = await store.pool.query(`SELECT state, accepted_uid FROM agency_invites WHERE id = $1`, [invite.id]);
  assert.equal(stored.rows[0].state, 'ACCEPTED');
  assert.equal(stored.rows[0].accepted_uid, invitee, 'the row names the account that agreed');
  await store.close?.();
});

test('Postgres: the refusals hold, each with its own code', { skip: pgSkip }, async () => {
  const { store, primary, invitee, inviteePhone } = await pgFixture();
  const { invite } = await store.createSubAgentInvite({ agentUid: primary, inviteePhone });

  // duplicate
  await assert.rejects(
    () => store.createSubAgentInvite({ agentUid: primary, inviteePhone }),
    (err) => err.code === 'SUB_AGENT_INVITE_DUPLICATE'
  );
  // rate above the ceiling
  await assert.rejects(
    () => store.createSubAgentInvite({ agentUid: primary, inviteePhone: '+201000000777', commissionPercent: 40 }),
    (err) => err.code === 'AGENT_RATE_EXCEEDS_HOST_CEILING'
  );
  // not the account it was addressed to
  const other = await store.pool.query(`SELECT uid FROM users WHERE phone_number = $1`, [inviteePhone]);
  assert.equal(other.rows[0].uid, invitee);
  const stranger = `${primary}_stranger`;
  await pgRealAccount(store, stranger, { phone: '+201000000888' });
  await assert.rejects(
    () => store.acceptSubAgentInvite({ inviteId: invite.id, uid: stranger }),
    (err) => err.code === 'SUB_AGENT_INVITE_NOT_ADDRESSED'
  );
  // expired
  await store.pool.query(`UPDATE agency_invites SET expires_at = NOW() - INTERVAL '1 day' WHERE id = $1`, [invite.id]);
  await assert.rejects(
    () => store.acceptSubAgentInvite({ inviteId: invite.id, uid: invitee }),
    (err) => err.code === 'SUB_AGENT_INVITE_EXPIRED'
  );
  const state = await store.pool.query(`SELECT state FROM agency_invites WHERE id = $1`, [invite.id]);
  assert.equal(state.rows[0].state, 'EXPIRED', 'the refusal is written down');
  await store.close?.();
});

test('Postgres: an account that already has a parent is refused', { skip: pgSkip }, async () => {
  const { store, primary, invitee, inviteePhone } = await pgFixture();
  const { invite } = await store.createSubAgentInvite({ agentUid: primary, inviteePhone });
  await store.pool.query(
    `INSERT INTO agency_memberships (uid, agency_id, role, parent_agent_uid, commission_percent)
     SELECT $1, agency_id, 'HOST', $2, 0 FROM agency_memberships WHERE uid = $2`,
    [invitee, primary]
  ).catch(async () => {
    // The primary's own AGENT row is what the agency id comes from; create it if the admin path has
    // not written one yet.
    await store.pool.query(
      `INSERT INTO agency_memberships (uid, agency_id, role, parent_agent_uid, commission_percent)
       VALUES ($1, $2, 'HOST', $3, 0)`,
      [invitee, `ag_${primary.slice(0, 8)}`, primary]
    );
  });
  await assert.rejects(
    () => store.acceptSubAgentInvite({ inviteId: invite.id, uid: invitee }),
    (err) => err.code === 'SUB_AGENT_ALREADY_PARENTED'
  );
  await store.close?.();
});

test('Postgres: a real accepted account is paid by the same split', { skip: pgSkip }, async () => {
  const { store, primary, invitee, inviteePhone } = await pgFixture();
  const host = `${primary}_host`;
  const fan = `${primary}_fan`;
  await pgRealAccount(store, host, {});
  await pgRealAccount(store, fan, {});
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: host, isHost: true, hostCommissionPercent: 50
  });
  const { invite } = await store.createSubAgentInvite({ agentUid: primary, inviteePhone });
  await store.acceptSubAgentInvite({ inviteId: invite.id, uid: invitee });
  await store.assignHostToSubAgent({ actorUid: primary, hostUid: host, subAgentUid: invitee });
  await store.creditPlayPurchase({
    uid: fan, packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 5000, priceUsd: 20,
    purchaseToken: `pt_pg_inv_${Date.now().toString(36)}`
  });
  // `gift_car` (300 coins) rather than the rocket: giftCatalogReplaceGuard.test.js counts the gifts
  // that point at `gift_rocket` across the whole database, so a second rocket here would break a
  // test that has nothing to do with this one. 20% of 300 is 60, split 6 and 54.
  await store.sendGiftAtomic({ senderUid: fan, recipientUid: host, giftId: 'gift_car', idempotencyKey: `pg_inv_${Date.now().toString(36)}` });

  const rows = await store.pool.query(
    `SELECT uid, delta FROM ledger_entries WHERE entry_type = 'AGENT_COMMISSION' AND uid = ANY($1::text[])`,
    [[invitee, primary]]
  );
  const agent = rows.rows.filter((r) => r.uid === invitee);
  const primaryRows = rows.rows.filter((r) => r.uid === primary);
  assert.equal(agent.length, 1, 'one commission row to the agent');
  assert.equal(primaryRows.length, 1, 'and one to the primary');
  assert.equal(Number(agent[0].delta) + Number(primaryRows[0].delta), 60, '20% of the 300-coin gift');
  assert.equal(Number(primaryRows[0].delta), 6, "the primary's 10% cut");
  assert.equal(Number(agent[0].delta), 54, 'the agent keeps the remainder');
  await store.close?.();
});
