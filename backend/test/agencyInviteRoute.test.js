// The route, not the store: POST /api/agency/sub-agents must not be able to mint an account.
//
// `recruitSubAgent` is kept as a deprecated path because the split fixtures build their attribution
// through it, and a fixture that was rewritten to make a test pass proves nothing about the code the
// test was written for. Keeping it is only safe if something shows no request can reach it, so this
// drives the real HTTP handler and checks the whole of what a caller gets back.
//
// The other half is the legacy marker: a row this server minted is an attribution record and nothing
// else. Where that is enforced, and where it deliberately is not, is pinned here too - "left alone" is
// a decision about the money, not permission to hand it a new account.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore, isLegacyMintedUid } from '../src/ledgerStore.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const BANK_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

async function startServer() {
  const ledger = new MemoryLedgerStore({
    nowProvider: () => 1_750_000_000_000,
    env: { PAYOUT_SETTLEMENT_HOLD_HOURS: '0', BANK_ENCRYPTION_KEY: BANK_KEY, AGENCIES_ENABLED: 'true' }
  });
  seedLedgerAdminRolesSync(ledger, { admin_1: 'SUPER_ADMIN' });
  const env = {
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    ANDROID_PACKAGE_NAME: 'com.aistudio.ayer.live',
    ADMIN_UIDS: 'admin_1',
    PAYOUTS_ENABLED: 'true',
    AGENCIES_ENABLED: 'true',
    BANK_ENCRYPTION_KEY: BANK_KEY
  };
  const tokenVerifier = async (token) => {
    if (!token.startsWith('u:')) return null;
    const uid = token.slice(2);
    return { uid, name: uid, email: `${uid}@example.com`, isAdmin: uid === 'admin_1' };
  };
  const { server } = createCallServer({ env, ledger, tokenVerifier, playBillingVerifier: async () => null });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        ledger,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

async function api(baseUrl, method, path, token, body = null) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body !== null ? { body: JSON.stringify(body) } : {})
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

async function makeAgent(ledger, uid) {
  await ledger.submitAgeVerification({
    uid, displayName: uid, email: `${uid}@example.com`, dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1
  });
  await ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: uid, decision: 'APPROVED' });
  await ledger.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_1', reviewerAdminRole: 'SUPER_ADMIN', targetUid: uid, isAgent: true, agentCommissionPercent: 20
  });
}

test('POST /api/agency/sub-agents creates a pending invite and mints nothing', async () => {
  const srv = await startServer();
  try {
    await makeAgent(srv.ledger, 'agent_1');
    const usersBefore = srv.ledger.users.size;
    const membershipsBefore = srv.ledger.agencyMemberships.size;

    const res = await api(srv.baseUrl, 'POST', '/api/agency/sub-agents', 'u:agent_1', { inviteePhone: '+201000000123' });

    assert.equal(res.status, 201);
    assert.equal(res.json.invite.state, 'PENDING');
    assert.equal(srv.ledger.users.size, usersBefore, 'no account was created for the invitee');
    assert.equal(srv.ledger.agencyMemberships.size, membershipsBefore, 'no membership was written');
    // The shape a caller could mistake for an account: the old response was `membership.uid`. There is
    // no membership here, and nothing in the body is a uid the app could treat as one.
    assert.equal(res.json.membership, undefined, 'no membership object');
    assert.equal(typeof res.json.invite.acceptedUid, 'object', 'and no accepted account, since none accepted');
    assert.equal([...srv.ledger.users.keys()].some((uid) => isLegacyMintedUid(uid)), false, 'and nothing minted');
  } finally {
    await srv.close();
  }
});

test('POST /api/agency/sub-agents without a contact is refused, not minted', async () => {
  const srv = await startServer();
  try {
    await makeAgent(srv.ledger, 'agent_1');
    // The old body was { subAgentName, country } and it produced an account. That body cannot produce
    // anything now: an offer nobody can be shown to is not an offer.
    const res = await api(srv.baseUrl, 'POST', '/api/agency/sub-agents', 'u:agent_1', { subAgentName: 'Ghost', country: 'SA' });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, 'INVALID_INVITE_CONTACT');
    assert.equal(srv.ledger.agencyInvites.size, 0);
    assert.equal([...srv.ledger.users.keys()].some((uid) => isLegacyMintedUid(uid)), false);
  } finally {
    await srv.close();
  }
});

test('the invitee accepts over the route and the membership names their own uid', async () => {
  const srv = await startServer();
  try {
    await makeAgent(srv.ledger, 'agent_1');
    await srv.ledger.ensureUser({ uid: 'invitee_1', displayName: 'invitee_1', phoneNumber: '+201000000123', phoneVerified: true });
    await srv.ledger.submitAgeVerification({
      uid: 'invitee_1', displayName: 'invitee_1', email: 'invitee_1@example.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1
    });
    await srv.ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: 'invitee_1', decision: 'APPROVED' });

    const created = await api(srv.baseUrl, 'POST', '/api/agency/invites', 'u:agent_1', { inviteePhone: '+201000000123' });
    assert.equal(created.status, 201);

    const mine = await api(srv.baseUrl, 'GET', '/api/agency/invites/mine', 'u:invitee_1');
    assert.equal(mine.status, 200);
    assert.equal(mine.json.invites.length, 1, 'the invitee sees the offer addressed to their verified number');

    const accepted = await api(srv.baseUrl, 'POST', `/api/agency/invites/${created.json.invite.id}/accept`, 'u:invitee_1');
    assert.equal(accepted.status, 200);
    assert.equal(accepted.json.invite.state, 'ACCEPTED');
    assert.equal(accepted.json.membership.uid, 'invitee_1', 'the membership names the account that accepted');
    assert.equal(srv.ledger.agencyMemberships.get('invitee_1').parentAgentUid, 'agent_1');

    // The primary's own list, over the route it is served from.
    const theirs = await api(srv.baseUrl, 'GET', '/api/agency/invites', 'u:agent_1');
    assert.equal(theirs.status, 200);
    assert.equal(theirs.json.invites[0].state, 'ACCEPTED');
    assert.equal(theirs.json.pendingCount, 0);
  } finally {
    await srv.close();
  }
});

test('a legacy minted row is refused where an account is created, and left alone where money moves', async () => {
  const srv = await startServer();
  try {
    await makeAgent(srv.ledger, 'agent_1');
    const minted = await srv.ledger.recruitSubAgent({ agentUid: 'agent_1', subAgentName: 'legacy one', country: 'EG' });
    const mintedUid = minted.membership.uid;
    assert.equal(isLegacyMintedUid(mintedUid), true);

    // Refused: it cannot become a sub-agent by accepting an offer, even one addressed to it.
    const mintedUser = srv.ledger.users.get(mintedUid);
    mintedUser.phoneNumber = '+201000000777';
    mintedUser.phoneVerified = true;
    mintedUser.ageVerified = true;
    const { invite } = await srv.ledger.createSubAgentInvite({ agentUid: 'agent_1', inviteePhone: '+201000000777' });
    const refused = await api(srv.baseUrl, 'POST', `/api/agency/invites/${invite.id}/accept`, `u:${mintedUid}`);
    assert.equal(refused.status, 409);
    assert.equal(refused.json.error, 'SUB_AGENT_LEGACY_NOT_AN_ACCOUNT');

    // Labelled: the dashboard says the card has no account behind it, so no screen offers to notify,
    // sign in as or pay it.
    const dash = await api(srv.baseUrl, 'GET', '/api/agency/dashboard', 'u:agent_1');
    assert.equal(dash.status, 200);
    const card = dash.json.subAgents.find((s) => s.uid === mintedUid);
    assert.equal(card.legacyMinted, true);

    // Left alone: the split still reads the row and still pays it. That is the brief's "left alone" -
    // the money decision did not change, and a legacy row that is already earning keeps earning.
    await srv.ledger.ensureUser({ uid: 'host_l', displayName: 'host_l' });
    await srv.ledger.submitAgeVerification({
      uid: 'host_l', displayName: 'host_l', email: 'host_l@example.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1
    });
    await srv.ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: 'host_l', decision: 'APPROVED' });
    await srv.ledger.assignHostToSubAgent({ actorUid: 'agent_1', hostUid: 'host_l', subAgentUid: mintedUid });
    await srv.ledger.ensureUser({ uid: 'fan_l', displayName: 'fan_l' });
    await srv.ledger.submitAgeVerification({
      uid: 'fan_l', displayName: 'fan_l', email: 'fan_l@example.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1
    });
    await srv.ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: 'fan_l', decision: 'APPROVED' });
    await srv.ledger.creditPlayPurchase({
      uid: 'fan_l', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 5000, priceUsd: 20, purchaseToken: 'pt_legacy_1'
    });
    await srv.ledger.sendGiftAtomic({ senderUid: 'fan_l', recipientUid: 'host_l', giftId: 'gift_rocket', idempotencyKey: 'legacy_gift_1' });
    const commission = srv.ledger.ledger.filter((e) => e.uid === mintedUid && e.entryType === 'AGENT_COMMISSION');
    assert.equal(commission.length, 1, 'the attribution record still earns, unchanged');
  } finally {
    await srv.close();
  }
});
