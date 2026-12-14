// An invite is only an invite if the person it is for finds out.
//
// The invite work that landed as 74ada0ba creates the row and lets the invitee accept it, but nothing
// told the invitee it existed: the row sat there and the flow completed only if the primary said so
// out of band. This pins the delivery half, on the route, through the notification path calls and
// messages already use:
//
//   * a push when the contact is one an existing account has VERIFIED,
//   * nothing at all when no account has proved it holds that contact,
//   * the pending invite surfaced on the sign-in call, which is the only call every account makes,
//   * the primary's list carrying the state of each invite rather than only the pending ones.
//
// The contact is somebody else's personal data. It is used to find the account and it is not in the
// payload: the last assertion in the first test is that the bytes FCM would send do not contain it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { PushService, PUSH_TYPES } from '../src/pushService.js';

process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const BANK_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const INVITEE_PHONE = '+201000000123';
const INVITEE_EMAIL = 'invitee@example.com';
const FCM_HOST = 'fcm.googleapis.com';
const FIRESTORE_HOST = 'firestore.googleapis.com';

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === undefined ? '' : JSON.stringify(body))
  };
}

/**
 * Fake Google endpoints. A device token exists only for the uids the test names, which is what makes
 * "pushed" and "not pushed" two different observations of the same route.
 */
function stubGoogle({ deviceTokens = {} } = {}) {
  const requests = [];
  const fetchImpl = async (url, options = {}) => {
    const entry = {
      url,
      method: options.method || 'GET',
      headers: options.headers || {},
      body: options.body ? JSON.parse(options.body) : null
    };
    requests.push(entry);
    // The host, not a substring of the address: a URL that merely contains the name is not the
    // endpoint, and a stub that accepted one would answer a request this code never makes.
    const host = hostOf(url);
    if (host === FIRESTORE_HOST) {
      const uid = decodeURIComponent(url).match(/users\/([^/]+)\/private_settings\/notifications/)?.[1] || '';
      const token = deviceTokens[uid];
      return jsonResponse(200, { fields: token ? { fcmToken: { stringValue: token } } : {} });
    }
    if (host === FCM_HOST) return jsonResponse(200, { name: 'projects/huh-2026/messages/0:1' });
    return jsonResponse(404, {});
  };
  return {
    fetchImpl,
    requests,
    fcmSends: () => requests.filter((r) => hostOf(r.url) === FCM_HOST)
  };
}

/** The host a request went to, or an empty string when the address is not one. */
function hostOf(url) {
  try {
    return new URL(String(url)).host;
  } catch {
    return '';
  }
}

function buildPush(fetchImpl) {
  return new PushService({
    env: { FIREBASE_PROJECT_ID: 'huh-2026', PUSH_ENABLED: 'true' },
    bridge: {
      isConfigured: () => true,
      getProjectId: () => 'huh-2026',
      getAccessTokenForScope: async (scope) => `access-token:${scope}`
    },
    fetchImpl,
    nowProvider: () => 1_750_000_000_000
  });
}

async function startServer({ deviceTokens = {} } = {}) {
  const ledger = new MemoryLedgerStore({
    nowProvider: () => 1_750_000_000_000,
    env: { PAYOUT_SETTLEMENT_HOLD_HOURS: '0', BANK_ENCRYPTION_KEY: BANK_KEY, AGENCIES_ENABLED: 'true' }
  });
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
  // The token claims are the only thing that makes a contact verified, which is the rule the push
  // follows: a number typed into a profile is not proof that the person holding it is this account.
  const claims = new Map();
  const tokenVerifier = async (token) => {
    if (!token.startsWith('u:')) return null;
    const uid = token.slice(2);
    return { uid, name: uid, email: `${uid}@example.com`, ...(claims.get(uid) || {}) };
  };
  const google = stubGoogle({ deviceTokens });
  const { server } = createCallServer({
    env,
    ledger,
    tokenVerifier,
    playBillingVerifier: async () => null,
    pushService: buildPush(google.fetchImpl)
  });
  const started = await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        ledger,
        google,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
  return {
    ...started,
    /** Make `uid`'s token carry a verified phone, or an unverified one by leaving it out. */
    claimVerifiedPhone: (uid, phone) => claims.set(uid, { phoneNumber: phone, phoneVerified: true }),
    claimVerifiedEmail: (uid, email) => claims.set(uid, { email, emailVerified: true })
  };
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
  await ledger.ensureUser({ uid, displayName: uid, email: `${uid}@example.com` });
  await ledger.submitAgeVerification({
    uid, displayName: uid, email: `${uid}@example.com`, dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1
  });
  await ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: uid, decision: 'APPROVED' });
  await ledger.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_1', reviewerAdminRole: 'SUPER_ADMIN', targetUid: uid, isAgent: true, agentCommissionPercent: 20
  });
}

/** A real account, past the age gate, so an accept is about the invite and not about the gate. */
async function makeAdult(ledger, uid, { phone = '', email = '' } = {}) {
  await ledger.ensureUser({
    uid, displayName: uid, phoneNumber: phone, phoneVerified: Boolean(phone), email, emailVerified: Boolean(email)
  });
  await ledger.submitAgeVerification({
    uid, displayName: uid, email: email || `${uid}@example.com`, dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1
  });
  await ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: uid, decision: 'APPROVED' });
}

test('an invite to a contact a verified account holds is pushed to that account', async () => {
  const srv = await startServer({ deviceTokens: { invitee_1: 'device-token-invitee' } });
  try {
    await makeAgent(srv.ledger, 'agent_1');
    // The invitee signs in first, with a phone the token proves they hold.
    srv.claimVerifiedPhone('invitee_1', INVITEE_PHONE);
    const signedIn = await api(srv.baseUrl, 'POST', '/api/auth/sync', 'u:invitee_1', { displayName: 'Invitee' });
    assert.equal(signedIn.status, 200);
    assert.equal(srv.ledger.users.get('invitee_1').phoneVerified, true);

    const created = await api(srv.baseUrl, 'POST', '/api/agency/invites', 'u:agent_1', { inviteePhone: INVITEE_PHONE });
    assert.equal(created.status, 201);
    assert.equal(created.json.invite.state, 'PENDING');

    const sends = srv.google.fcmSends();
    assert.equal(sends.length, 1, 'exactly one notification, and only to the account that holds the contact');
    const message = sends[0].body.message;
    assert.equal(message.data.type, PUSH_TYPES.AGENCY_INVITE);
    assert.equal(message.data.recipient_uid, 'invitee_1');
    assert.equal(message.data.invite_id, created.json.invite.id);
    assert.equal(message.data.inviter_name, 'agent_1');
    assert.equal(message.data.commission_percent, '20');
    assert.equal(message.token, 'device-token-invitee');

    // The contact is somebody else's personal data: the notification must not carry it back.
    const sent = JSON.stringify(sends[0].body);
    assert.equal(sent.includes('201000000123'), false, 'the phone number is not in the notification');
    assert.equal(sent.includes(INVITEE_PHONE), false);
  } finally {
    await srv.close();
  }
});

test('an invite to a contact nobody has proved is created and not pushed', async () => {
  const srv = await startServer({ deviceTokens: { unverified_1: 'device-token-unverified' } });
  try {
    await makeAgent(srv.ledger, 'agent_1');
    // The number is on an account, but nothing proved the account holds it: the token carried no
    // phone claim, so the value came from a request body and is stored unverified.
    await api(srv.baseUrl, 'POST', '/api/auth/sync', 'u:unverified_1', {
      displayName: 'Unverified',
      phoneNumber: INVITEE_PHONE
    });
    assert.equal(srv.ledger.users.get('unverified_1').phoneVerified, false);

    const created = await api(srv.baseUrl, 'POST', '/api/agency/invites', 'u:agent_1', { inviteePhone: INVITEE_PHONE });
    assert.equal(created.status, 201, 'the offer stands whether or not it can be delivered');
    assert.equal(srv.ledger.agencyInvites.size, 1);
    assert.equal(srv.google.fcmSends().length, 0, 'an unproved contact is not an account to notify');

    // And an invite to a number no account has at all is the same: no send.
    const unknown = await api(srv.baseUrl, 'POST', '/api/agency/invites', 'u:agent_1', { inviteePhone: '+201000000999' });
    assert.equal(unknown.status, 201);
    assert.equal(srv.google.fcmSends().length, 0);
  } finally {
    await srv.close();
  }
});

test('the create answer says whether the invite was delivered or only stored', async () => {
  const srv = await startServer({ deviceTokens: { invitee_1: 'device-token-invitee' } });
  try {
    await makeAgent(srv.ledger, 'agent_1');
    srv.claimVerifiedPhone('invitee_1', INVITEE_PHONE);
    await api(srv.baseUrl, 'POST', '/api/auth/sync', 'u:invitee_1', { displayName: 'Invitee' });

    // The one case where "the invite went to X" is true: a push reached a device.
    const delivered = await api(srv.baseUrl, 'POST', '/api/agency/invites', 'u:agent_1', { inviteePhone: INVITEE_PHONE });
    assert.equal(delivered.status, 201);
    assert.equal(delivered.json.delivery?.delivered, true, 'a notification reached a device, and the answer says so');
    assert.equal(delivered.json.delivery?.reasonCode, 'DELIVERED');

    // The common case, and the one the app used to lie about: no account has verified this contact,
    // and there is no SMS and no email anywhere in this backend, so nothing was sent.
    const stored = await api(srv.baseUrl, 'POST', '/api/agency/invites', 'u:agent_1', { inviteePhone: '+201000000999' });
    assert.equal(stored.status, 201, 'the offer stands whether or not it reached anyone');
    assert.equal(stored.json.delivery?.delivered, false, 'nothing was sent, and the answer says so');
    assert.equal(stored.json.delivery?.reasonCode, 'NO_VERIFIED_ACCOUNT');

    // And delivery is not the same question as "does the account exist": an account that proved the
    // contact but has no device to notify is a third case, and it is also not delivered.
    srv.claimVerifiedPhone('invitee_2', '+201000000555');
    await api(srv.baseUrl, 'POST', '/api/auth/sync', 'u:invitee_2', { displayName: 'NoDevice' });
    const noDevice = await api(srv.baseUrl, 'POST', '/api/agency/invites', 'u:agent_1', { inviteePhone: '+201000000555' });
    assert.equal(noDevice.status, 201);
    assert.equal(noDevice.json.delivery?.delivered, false, 'the account exists, but no notification went out');
    assert.equal(noDevice.json.delivery?.reasonCode, 'NO_DEVICE_TOKEN');
  } finally {
    await srv.close();
  }
});

test('an email invite reaches a verified address and carries no address in the payload', async () => {
  const srv = await startServer({ deviceTokens: { invitee_email: 'device-token-email' } });
  try {
    await makeAgent(srv.ledger, 'agent_1');
    srv.claimVerifiedEmail('invitee_email', INVITEE_EMAIL);
    await api(srv.baseUrl, 'POST', '/api/auth/sync', 'u:invitee_email', { displayName: 'Invitee' });
    assert.equal(srv.ledger.users.get('invitee_email').emailVerified, true);

    const created = await api(srv.baseUrl, 'POST', '/api/agency/invites', 'u:agent_1', { inviteeEmail: INVITEE_EMAIL });
    assert.equal(created.status, 201);

    const sends = srv.google.fcmSends();
    assert.equal(sends.length, 1);
    assert.equal(sends[0].body.message.data.recipient_uid, 'invitee_email');
    assert.equal(JSON.stringify(sends[0].body).includes(INVITEE_EMAIL), false, 'the address is not in the notification');
  } finally {
    await srv.close();
  }
});

test('a verified account with no device still gets an invite that stands', async () => {
  const srv = await startServer({ deviceTokens: {} });
  try {
    await makeAgent(srv.ledger, 'agent_1');
    srv.claimVerifiedPhone('invitee_1', INVITEE_PHONE);
    await api(srv.baseUrl, 'POST', '/api/auth/sync', 'u:invitee_1', { displayName: 'Invitee' });

    const created = await api(srv.baseUrl, 'POST', '/api/agency/invites', 'u:agent_1', { inviteePhone: INVITEE_PHONE });
    assert.equal(created.status, 201, 'a phone with no device token does not fail the offer');
    assert.equal(srv.google.fcmSends().length, 0);
    // The invite is still there for the invitee to find on their next sign-in.
    const mine = await api(srv.baseUrl, 'GET', '/api/agency/invites/mine', 'u:invitee_1');
    assert.equal(mine.json.invites.length, 1);
  } finally {
    await srv.close();
  }
});

test('signing up with the invited contact surfaces the pending invite', async () => {
  const srv = await startServer({ deviceTokens: {} });
  try {
    await makeAgent(srv.ledger, 'agent_1');
    // The invite exists before the account does: this is the sign-up case, not the sign-in one.
    const created = await api(srv.baseUrl, 'POST', '/api/agency/invites', 'u:agent_1', { inviteePhone: INVITEE_PHONE });
    assert.equal(created.status, 201);

    // First sign-in, verified phone, nothing opened, nothing asked for.
    srv.claimVerifiedPhone('newcomer', INVITEE_PHONE);
    const synced = await api(srv.baseUrl, 'POST', '/api/auth/sync', 'u:newcomer', { displayName: 'Newcomer' });
    assert.equal(synced.status, 200);
    const surfaced = synced.json.pendingAgencyInvites;
    assert.equal(Array.isArray(surfaced), true);
    assert.equal(surfaced.length, 1, 'the invite is in the sign-in answer itself');
    assert.equal(surfaced[0].id, created.json.invite.id);
    assert.equal(surfaced[0].state, 'PENDING');
    assert.equal(surfaced[0].commissionPercent, 20);
    assert.equal(surfaced[0].invitingAgencyName, 'وكالة agent_1', 'and who is asking, which is the point');
    assert.equal(surfaced[0].inviterName, 'agent_1');

    // Signing in again says the same thing while the offer stands.
    const again = await api(srv.baseUrl, 'POST', '/api/auth/sync', 'u:newcomer', { displayName: 'Newcomer' });
    assert.equal(again.json.pendingAgencyInvites.length, 1);

    // An account with no invite of its own gets an empty list, not a missing field.
    const stranger = await api(srv.baseUrl, 'POST', '/api/auth/sync', 'u:stranger', { displayName: 'Stranger' });
    assert.deepEqual(stranger.json.pendingAgencyInvites, []);
  } finally {
    await srv.close();
  }
});

test('the primary sees the state of every invite it sent, not only the pending ones', async () => {
  const srv = await startServer({ deviceTokens: {} });
  try {
    await makeAgent(srv.ledger, 'agent_1');
    await makeAdult(srv.ledger, 'accepter', { phone: '+201000000001' });
    await makeAdult(srv.ledger, 'decliner', { phone: '+201000000002' });

    const toAccept = await api(srv.baseUrl, 'POST', '/api/agency/invites', 'u:agent_1', { inviteePhone: '+201000000001' });
    const toDecline = await api(srv.baseUrl, 'POST', '/api/agency/invites', 'u:agent_1', { inviteePhone: '+201000000002' });
    const toCancel = await api(srv.baseUrl, 'POST', '/api/agency/invites', 'u:agent_1', { inviteePhone: '+201000000003' });
    assert.equal(toAccept.status, 201);
    assert.equal(toDecline.status, 201);
    assert.equal(toCancel.status, 201);

    const accepted = await api(srv.baseUrl, 'POST', `/api/agency/invites/${toAccept.json.invite.id}/accept`, 'u:accepter');
    assert.equal(accepted.status, 200);
    const declined = await api(srv.baseUrl, 'POST', `/api/agency/invites/${toDecline.json.invite.id}/decline`, 'u:decliner');
    assert.equal(declined.status, 200);
    const cancelled = await api(srv.baseUrl, 'POST', `/api/agency/invites/${toCancel.json.invite.id}/cancel`, 'u:agent_1');
    assert.equal(cancelled.status, 200);

    const list = await api(srv.baseUrl, 'GET', '/api/agency/invites', 'u:agent_1');
    assert.equal(list.status, 200);
    const byId = new Map(list.json.invites.map((i) => [i.id, i.state]));
    assert.equal(byId.get(toAccept.json.invite.id), 'ACCEPTED', 'the offer that became a member says so');
    assert.equal(byId.get(toDecline.json.invite.id), 'DECLINED');
    assert.equal(byId.get(toCancel.json.invite.id), 'CANCELLED');
    assert.equal(list.json.pendingCount, 0, 'and the count of what is still standing is what it says');
    assert.equal(list.json.invites.length, 3, 'nothing is dropped from the list for having been decided');
  } finally {
    await srv.close();
  }
});

test('an expired invite reads as expired to the primary and is gone from the invitee', async () => {
  const srv = await startServer({ deviceTokens: {} });
  try {
    await makeAgent(srv.ledger, 'agent_1');
    const created = await api(srv.baseUrl, 'POST', '/api/agency/invites', 'u:agent_1', { inviteePhone: INVITEE_PHONE });
    assert.equal(created.status, 201);

    // Move the invite past its window by writing the row's own expiry, which is the state the clock
    // produces: the read that notices it records the decision.
    const invite = srv.ledger.agencyInvites.get(created.json.invite.id);
    invite.expiresAtMs = 1_700_000_000_000;

    const list = await api(srv.baseUrl, 'GET', '/api/agency/invites', 'u:agent_1');
    assert.equal(list.json.invites[0].state, 'EXPIRED');
    assert.equal(list.json.pendingCount, 0);

    srv.claimVerifiedPhone('late', INVITEE_PHONE);
    const synced = await api(srv.baseUrl, 'POST', '/api/auth/sync', 'u:late', { displayName: 'Late' });
    assert.deepEqual(synced.json.pendingAgencyInvites, [], 'an expired offer is not surfaced as something to accept');
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------------------------------------
// The Postgres twin of the lookup. It is written and skipped here, and the postgres-money job is
// what runs it: 74ada0ba's first CI run found a defect that existed in exactly one of the two stores,
// and only a real database could show which. The same method, the same assertions, both stores.
// ---------------------------------------------------------------------------------------------
const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skipPg = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

let pgPoolRef = null;
let pgSchemaOnce = null;

test('Postgres finds a verified contact the same way, and nothing else', { skip: skipPg, timeout: 180_000 }, async () => {
  const pg = (await import('pg')).default;
  const { PostgresLedgerStore } = await import('../src/ledgerStore.js');
  const { runMigrations } = await import('../src/migrator.js');
  if (!pgPoolRef) pgPoolRef = new pg.Pool({ connectionString: URL_DB, max: 1 });
  if (!pgSchemaOnce) pgSchemaOnce = runMigrations(pgPoolRef);
  await pgSchemaOnce;

  const store = new PostgresLedgerStore({
    pool: pgPoolRef,
    env: { NODE_ENV: 'test', BANK_ENCRYPTION_KEY: 'k'.repeat(32), AGENCIES_ENABLED: 'true' }
  });
  const tag = Math.random().toString(36).slice(2, 8);
  const verified = `inv_ok_${tag}`;
  const unverified = `inv_unv_${tag}`;
  const byEmail = `inv_mail_${tag}`;
  const gone = `inv_gone_${tag}`;

  await store.ensureUser({ uid: verified, displayName: verified, phoneNumber: '+201000000123', phoneVerified: true });
  await store.ensureUser({ uid: unverified, displayName: unverified, phoneNumber: '+201000000123', phoneVerified: false });
  await store.ensureUser({ uid: byEmail, displayName: byEmail, email: 'Match@Example.com', emailVerified: true });
  await store.ensureUser({ uid: gone, displayName: gone, phoneNumber: '+201000000777', phoneVerified: true });
  await pgPoolRef.query(`UPDATE users SET deleted_at = $1 WHERE uid = $2`, [Date.now(), gone]);

  const found = await store.findVerifiedAccountByContact({ phone: '+201000000123' });
  assert.equal(found?.uid, verified, 'the verified holder of the number, never the unverified one');

  // `00` is how the same number is written in much of the world, and normalizeInvitePhone strips it.
  const asDoubleZero = await store.findVerifiedAccountByContact({ phone: '00201000000123' });
  assert.equal(asDoubleZero?.uid, verified);

  const emailMatch = await store.findVerifiedAccountByContact({ email: 'match@example.com' });
  assert.equal(emailMatch?.uid, byEmail, 'an address matches whatever case it was typed in');

  const deleted = await store.findVerifiedAccountByContact({ phone: '+201000000777' });
  assert.equal(deleted, null, 'a deleted account is not an account to notify');

  const nobody = await store.findVerifiedAccountByContact({ phone: '+201999999999' });
  assert.equal(nobody, null);

  // The wallet row is written by `ensureUser` and holds the foreign key into users, so it goes first:
  // this is the test's own cleanup, and nothing in the product code deletes a users row.
  await pgPoolRef.query(`DELETE FROM wallet_accounts WHERE uid = ANY($1::text[])`, [[verified, unverified, byEmail, gone]]);
  await pgPoolRef.query(`DELETE FROM users WHERE uid = ANY($1::text[])`, [[verified, unverified, byEmail, gone]]);
});

test.after(async () => {
  if (pgPoolRef) await pgPoolRef.end().catch(() => {});
});
