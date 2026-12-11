// These tests exercise payout flow, not the settlement hold (covered in paymentsSettlementHold.test.js).
process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import {
  MemoryLedgerStore,
  PostgresLedgerStore,
  normalizeDigits,
  computeExactAgeFromDob
} from '../src/ledgerStore.js';
import { RealtimeBroadcastAndMatchEngine } from '../src/realtimeEngine.js';
import { ModerationService, MODERATION_STATUS } from '../src/moderationService.js';
import { FirebaseAdminBridge } from '../src/firebaseAdminBridge.js';
import { ensureTestReviewer, seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

// A real 1x1 PNG: the sample route now refuses a payload that is not an image.
const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC';

// This file pins exact purchase balances and gift splits, so it runs with the new
// economy levers off (first-purchase bonus, rank gift discount). Each has its own test.
// The bonus itself is covered by firstPurchaseBonus.test.js.
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

function startWp4Server({
  nowMsRef = { value: 1_760_000_000_000 }, // 2025-10-09
  extraEnv = {},
  customTokens = {},
  moderationProvider = null,
  ageVerificationProvider = null
} = {}) {
  const bridgeCalls = [];
  const closedRooms = [];
  const ledger = new MemoryLedgerStore({
  // Authority lives in the ledger, so the fixture puts the admin role there rather than on
  // a token: the token claim is a mirror of this, not the source of it.
    nowProvider: () => nowMsRef.value,
    env: { PAYOUT_SETTLEMENT_HOLD_HOURS: '0', BANK_ENCRYPTION_KEY: 'wp4-test-bank-key' },
    ageVerificationProvider
  });
  seedLedgerAdminRolesSync(ledger, {
    super_admin_1: 'SUPER_ADMIN'
  });
  const firebaseAdminBridge = new FirebaseAdminBridge({
    env: { FIREBASE_PROJECT_ID: 'ayer-wp4-test', ...extraEnv },
    nowProvider: () => nowMsRef.value,
    customTransport: async (action, payload) => {
      bridgeCalls.push({ action, payload });
      if (action === 'accounts:lookup') {
        // Identity Toolkit answers with the account it found; the bridge merges over its claims.
        // An empty answer means the account is unreadable, and then nothing is written at all.
        return { configured: true, ok: true, data: { users: [{ localId: payload.localId }] } };
      }
      return { configured: true, ok: true, payload };
    }
  });
  const env = {
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    ANDROID_PACKAGE_NAME: 'com.aistudio.ayer.live',
    ADMIN_UIDS: 'super_admin_1',
    ADMIN_ROLE_MAP: 'fin_admin:FINANCE_ADMIN,mod_admin:MODERATION_ADMIN,agency_mgr:AGENCY_MANAGER',
    PAYOUTS_ENABLED: 'true',
    MISSION_REWARDS_ENABLED: 'true',
    PAID_MEDIA_ENABLED: 'true',
    AGENCIES_ENABLED: 'true',
    ...extraEnv
  };
  const tokenVerifier = async (token) => {
    if (customTokens[token]) return customTokens[token];
    if (!token.startsWith('u:')) return null;
    const uid = token.slice(2);
    return {
      uid,
      name: uid,
      email: `${uid}@ayer.test`,
      isAdmin: uid === 'super_admin_1'
    };
  };

  // The gate reads the admin role from the ledger; ADMIN_UIDS and ADMIN_ROLE_MAP only name who may adopt one.
  seedLedgerAdminRolesSync(ledger, {
    super_admin_1: 'SUPER_ADMIN',
    fin_admin: 'FINANCE_ADMIN',
    mod_admin: 'MODERATION_ADMIN',
    agency_mgr: 'AGENCY_MANAGER',
    ops_ahmed: 'MODERATION_ADMIN'
  });
  const { server, realtimeEngine, callEngine } = createCallServer({
    env,
    ledger,
    tokenVerifier,
    firebaseAdminBridge,
    moderationProvider,
    ageVerificationProvider
  });
  realtimeEngine.now = () => nowMsRef.value;
  realtimeEngine.roomCloser = async (roomName) => {
    closedRooms.push(roomName);
    return { ok: true };
  };
  callEngine.roomCloser = async (roomName) => {
    closedRooms.push(roomName);
    return { ok: true };
  };

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        ledger,
        realtimeEngine,
        callEngine,
        bridgeCalls,
        closedRooms,
        nowMsRef,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

async function api(baseUrl, method, path, token = null, body = null, extraHeaders = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...extraHeaders
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {})
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

async function approveAdult(ledger, uid) {
  await ledger.submitAgeVerification({
    uid,
    displayName: uid,
    email: `${uid}@ayer.test`,
    dob: '1994-05-10',
    acceptedTermsAt: 1000,
    acceptedPrivacyAt: 1000
  });
  await ledger.reviewAgeVerification({ reviewerUid: 'super_admin_1', targetUid: uid, decision: 'APPROVED' });
}

test('WP-4 B1: Server DOB calculation, Arabic/Persian digits, recoverable underage lock, IDV hook & universal +18 gate', async () => {
  assert.equal(normalizeDigits('١٩٩٥-٠٨-١٤'), '1995-08-14');
  assert.equal(normalizeDigits('۲۰۱۲-۰۱-۰۵'), '2012-01-05');

  const refNow = Date.UTC(2026, 4, 10); // 2026-05-10
  assert.equal(computeExactAgeFromDob('٢٠٠٨-٠٥-١٠', refNow).ageYears, 18);
  assert.equal(computeExactAgeFromDob('٢٠٠٨-٠٥-١٠', refNow).isAdult, true);
  assert.equal(computeExactAgeFromDob('٢٠٠٨-٠٥-١١', refNow).ageYears, 17);
  assert.equal(computeExactAgeFromDob('٢٠٠٨-٠٥-١١', refNow).isAdult, false);

  // Realtime engine direct guard must reject missing or <18 age (no || 21 fallback)
  const rtDirect = new RealtimeBroadcastAndMatchEngine();
  assert.throws(
    () => rtDirect.joinMatchQueue({ uid: 'no_age', userAge: 0 }),
    (err) => err.code === 'AGE_VERIFICATION_REQUIRED'
  );
  assert.throws(
    () => rtDirect.joinMatchQueue({ uid: 'minor', userAge: 17 }),
    (err) => err.code === 'AGE_VERIFICATION_REQUIRED'
  );

  const autoIdvProvider = {
    async verify({ uid, ageYears }) {
      if (uid === 'auto_adult') {
        return { status: 'APPROVED', provider: 'mock_idv_provider' };
      }
      assert.ok(ageYears >= 18);
      return { status: 'PENDING_REVIEW', provider: 'manual_admin_review' };
    }
  };

  const srv = await startWp4Server({
    nowMsRef: { value: refNow },
    ageVerificationProvider: autoIdvProvider
  });

  try {
    await srv.ledger.creditPlayPurchase({
      uid: 'unverified_user',
      packageId: 'pkg_100',
      productId: 'ayer_coins_100',
      coinsCredited: 110,
      priceUsd: 0.99,
      purchaseToken: 'pt_unverified_1'
    });

    // 1. Universal +18 gate blocks all sensitive actions for unverified user
    for (const [method, path, body] of [
      ['POST', '/api/match/join', { chatType: 'VIDEO' }],
      ['POST', '/api/streams', { title: 'بث غير موثق' }],
      ['POST', '/api/calls/initiate', { calleeId: 'other', callType: 'AUDIO' }],
      ['POST', '/api/wallet/spend', { amount: 5, entryType: 'MATCH_SPEND', idempotencyKey: 'sp_unv' }],
      ['POST', '/api/wallet/gift', { recipientUid: 'host_target', giftId: 'gift_rose', idempotencyKey: 'g_unv' }],
      ['POST', '/api/host/apply', { agencyName: 'وكالة' }],
      ['POST', '/api/payouts/request', { amountCoins: 500, bankAccountHolder: 'A', bankName: 'B', ibanOrAccount: 'SA123' }]
    ]) {
      const blocked = await api(srv.baseUrl, method, path, 'u:unverified_user', body);
      assert.equal(blocked.status, 403, `${method} ${path} must return 403`);
      assert.equal(blocked.json.error, 'AGE_VERIFICATION_REQUIRED', `${method} ${path} error mismatch`);
    }

    // 2. Tampered client ageYears=30 with Arabic underage DOB ('٢٠١١-٠٢-١٠') triggers permanent lock + device lock
    const underageAttempt = await api(
      srv.baseUrl,
      'POST',
      '/api/age-verification/submit',
      'u:minor_uid',
      {
        dob: '٢٠١١-٠٢-١٠',
        ageYears: 30,
        acceptedTermsAt: refNow,
        acceptedPrivacyAt: refNow
      },
      { 'X-Device-Id': 'device_minor_shared_1' }
    );
    assert.equal(underageAttempt.status, 403);
    assert.equal(underageAttempt.json.error, 'UNDERAGE_FORBIDDEN');

    const minorSummary = await api(srv.baseUrl, 'GET', '/api/wallet/summary', 'u:minor_uid');
    assert.equal(minorSummary.json.user.underageLocked, true);
    assert.equal(minorSummary.json.user.ageVerificationStatus, 'REJECTED_UNDERAGE');

    // Audit log recorded UNDERAGE_ATTEMPT_LOCKED
    const underageAudits = await srv.ledger.getAuditLogs({ action: 'UNDERAGE_ATTEMPT_LOCKED', targetId: 'minor_uid' });
    assert.equal(underageAudits.length, 1);

    // A corrected adult date is the way back, and it is the same person's account: the lock is not
    // permanent and the correction carries no penalty (Sam, 20:29: "لو عدل السن صح يقدر يكمل تسجيل").
    // This replaced an assertion that the same uid was refused with UNDERAGE_LOCKED - that was the
    // bug, not the rule.
    const sameUidCorrection = await api(
      srv.baseUrl,
      'POST',
      '/api/age-verification/submit',
      'u:minor_uid',
      { dob: '1990-01-01', ageYears: 36, acceptedTermsAt: refNow, acceptedPrivacyAt: refNow }
    );
    assert.equal(sameUidCorrection.status, 201, 'the corrected date continues the signup');
    const correctedSummary = await api(srv.baseUrl, 'GET', '/api/wallet/summary', 'u:minor_uid');
    assert.equal(correctedSummary.json.user.underageLocked, false, 'and the lock is gone');

    // A different account on the same device is not blocked by someone else's birth-date error: the
    // device lock belongs to an admin ban and to the report threshold, never to this.
    const sameDeviceAltUid = await api(
      srv.baseUrl,
      'POST',
      '/api/age-verification/submit',
      'u:alt_account_same_phone',
      { dob: '1990-01-01', ageYears: 36, acceptedTermsAt: refNow, acceptedPrivacyAt: refNow },
      { 'X-Device-Id': 'device_minor_shared_1' }
    );
    assert.equal(sameDeviceAltUid.status, 201, 'a shared phone is not punished for another account');

    // 3. Adult Persian/Arabic DOB ignores client's tampered ageYears=12 and auto-approves via external IDV hook + syncs Firebase claim
    const adultAuto = await api(
      srv.baseUrl,
      'POST',
      '/api/age-verification/submit',
      'u:auto_adult',
      {
        dob: '۱۹۹۵-۰۳-۲۰',
        ageYears: 12,
        acceptedTermsAt: refNow,
        acceptedPrivacyAt: refNow
      },
      { 'X-Device-Id': 'device_adult_1' }
    );
    assert.equal(adultAuto.status, 201);
    assert.equal(adultAuto.json.submission.dob, '1995-03-20');
    assert.equal(adultAuto.json.submission.ageYears, 31);
    assert.equal(adultAuto.json.submission.status, 'APPROVED');
    assert.equal(adultAuto.json.submission.provider, 'mock_idv_provider');
    assert.ok(
      srv.bridgeCalls.some(
        (c) => c.payload.localId === 'auto_adult' && JSON.parse(c.payload.customAttributes || '{}').ageVerified === true
      )
    );

    // Approved adult can now start stream, whereas unverified_user cannot join stream
    const streamRes = await api(srv.baseUrl, 'POST', '/api/streams', 'u:auto_adult', { title: 'بث موثق' });
    assert.equal(streamRes.status, 201);

    const joinBlocked = await api(srv.baseUrl, 'POST', `/api/streams/${streamRes.json.stream.id}/join`, 'u:unverified_user');
    assert.equal(joinBlocked.status, 403);
    assert.equal(joinBlocked.json.error, 'AGE_VERIFICATION_REQUIRED');
  } finally {
    await srv.close();
  }
});

test('WP-4 B2: Suspend & Ban terminate live streams/calls/match queues, revoke Firebase tokens, and block all API access immediately', async () => {
  const srv = await startWp4Server({
    customTokens: {
      jwt_banned: { uid: 'claim_banned_uid', name: 'ClaimBanned', email: 'cb@ayer.test', claimStatus: 'BANNED' }
    }
  });

  try {
    // 0. JWT claimStatus = BANNED fails closed immediately
    const claimBlocked = await api(srv.baseUrl, 'GET', '/api/wallet/summary', 'jwt_banned');
    assert.equal(claimBlocked.status, 403);
    assert.equal(claimBlocked.json.error, 'ACCOUNT_BANNED');

    // Setup active adult host + active adult caller with live stream AND active match/call
    await approveAdult(srv.ledger, 'bad_host');
    await approveAdult(srv.ledger, 'waiting_user');
    await srv.ledger.creditPlayPurchase({
      uid: 'waiting_user',
      packageId: 'pkg_100',
      productId: 'ayer_coins_100',
      coinsCredited: 50,
      priceUsd: 0.99,
      purchaseToken: 'pt_wait_u'
    });

    const streamRes = await api(srv.baseUrl, 'POST', '/api/streams', 'u:bad_host', { title: 'بث سيُحظر' });
    assert.equal(streamRes.status, 201);
    const streamId = streamRes.json.stream.id;

    // waiting_user enters match queue (holds 3 coins) AND has a call
    const matchRes = await api(srv.baseUrl, 'POST', '/api/match/join', 'u:waiting_user', { chatType: 'VIDEO' });
    assert.equal(matchRes.status, 200);
    assert.equal(matchRes.json.wallet.heldCoins, 3);

    const callRes = await api(srv.baseUrl, 'POST', '/api/calls/initiate', 'u:waiting_user', {
      calleeId: 'bad_host',
      callType: 'AUDIO'
    });
    assert.equal(callRes.status, 201);

    // 1. MODERATION_ADMIN suspends bad_host -> stream terminates + Firebase disabled & tokens revoked
    const suspRes = await api(srv.baseUrl, 'POST', '/api/admin/users/bad_host/status', 'u:mod_admin', {
      status: 'SUSPENDED',
      reason: 'مخالفة شروط البث'
    });
    assert.equal(suspRes.status, 200);
    assert.equal(suspRes.json.user.status, 'SUSPENDED');
    assert.deepEqual(suspRes.json.terminatedSessions.endedStreamIds, [streamId]);

    // Stream no longer live
    assert.equal(srv.realtimeEngine.getStream(streamId), null);

    // Firebase bridge called with banned/status claims AND disableUser + validSince
    assert.ok(
      srv.bridgeCalls.some(
        (c) => c.payload.localId === 'bad_host' && c.payload.disableUser === true && Boolean(c.payload.validSince)
      )
    );

    // Suspended user blocked from summary, streams, match, etc.
    const blockedAfterSusp = await api(srv.baseUrl, 'GET', '/api/wallet/summary', 'u:bad_host');
    assert.equal(blockedAfterSusp.status, 403);
    assert.equal(blockedAfterSusp.json.error, 'ACCOUNT_SUSPENDED');

    // 2. Reactivate bad_host -> allowed again & disableUser=false sent to Firebase
    const reactivate = await api(srv.baseUrl, 'POST', '/api/admin/users/bad_host/status', 'u:mod_admin', {
      status: 'ACTIVE',
      reason: 'انتهاء فترة التعليق'
    });
    assert.equal(reactivate.status, 200);
    assert.equal(reactivate.json.user.status, 'ACTIVE');
    assert.ok(srv.bridgeCalls.some((c) => c.payload.localId === 'bad_host' && c.payload.disableUser === false));
    assert.equal((await api(srv.baseUrl, 'GET', '/api/wallet/summary', 'u:bad_host')).status, 200);

    // 3. Ban waiting_user via moderation report (BAN_USER) -> releases match hold, ends active call, revokes tokens
    const rep = await api(srv.baseUrl, 'POST', '/api/reports', 'u:bad_host', {
      reportType: 'CALL_ABUSE',
      targetUserId: 'waiting_user',
      reason: 'إساءة في المكالمة'
    });
    assert.equal(rep.status, 201);

    const banViaRep = await api(srv.baseUrl, 'POST', `/api/admin/reports/${rep.json.report.id}/resolve`, 'u:mod_admin', {
      status: 'RESOLVED',
      actionTaken: 'BAN_USER'
    });
    assert.equal(banViaRep.status, 200);

    // Held coins were cleanly refunded on queue termination, and user is now BANNED
    const bannedUserSummary = await srv.ledger.getWalletSummary('waiting_user', 10);
    assert.equal(bannedUserSummary.user.status, 'BANNED');
    assert.equal(bannedUserSummary.wallet.heldCoins, 0);
    assert.equal(bannedUserSummary.wallet.pointsBalance, 50);

    const callAfterBan = srv.callEngine.calls.get(callRes.json.call.callId);
    assert.ok(callAfterBan.status !== 'DIALING' && callAfterBan.status !== 'ACTIVE');

    const blockedAfterBan = await api(srv.baseUrl, 'GET', '/api/streams', 'u:waiting_user');
    assert.equal(blockedAfterBan.status, 403);
    assert.equal(blockedAfterBan.json.error, 'ACCOUNT_BANNED');
  } finally {
    await srv.close();
  }
});

test('WP-4 B3: 4-Role RBAC matrix (SUPER_ADMIN, FINANCE_ADMIN, MODERATION_ADMIN, AGENCY_MANAGER) and hardened x-admin-key', async () => {
  const srv = await startWp4Server({
    extraEnv: {
      ADMIN_API_KEY: 'super_secret_admin_key_12345',
      ADMIN_KEY_ALLOWED_IPS: '127.0.0.1,::1',
      // H21: the role comes only from this map now, so the operator who is meant to act here
      // has to be in it. `ops_nomap` is allowlisted for the key but deliberately absent from
      // the map, to prove that being allowed to use the key no longer implies a role.
      ADMIN_CONSOLE_ACTOR_UIDS: 'ops_ahmed,ops_nomap',
      ADMIN_ROLE_MAP: 'fin_admin:FINANCE_ADMIN,mod_admin:MODERATION_ADMIN,agency_mgr:AGENCY_MANAGER,ops_ahmed:MODERATION_ADMIN'
    }
  });

  try {
    // 1. FINANCE_ADMIN: allowed payouts/economy read/billing void/calls, blocked on economy write, age reviews, status, admin roles
    assert.equal((await api(srv.baseUrl, 'GET', '/api/admin/payouts', 'u:fin_admin')).status, 200);
    assert.equal((await api(srv.baseUrl, 'GET', '/api/admin/economy/config', 'u:fin_admin')).status, 200);
    assert.equal((await api(srv.baseUrl, 'GET', '/api/admin/calls/monitoring', 'u:fin_admin')).status, 200);

    const finWriteEcon = await api(srv.baseUrl, 'PUT', '/api/admin/economy/config', 'u:fin_admin', { hostCommissionPercent: 55 });
    assert.equal(finWriteEcon.status, 403);
    assert.equal(finWriteEcon.json.error, 'FORBIDDEN_ROLE_SCOPE');

    const finBan = await api(srv.baseUrl, 'POST', '/api/admin/users/someone/status', 'u:fin_admin', { status: 'BANNED' });
    assert.equal(finBan.status, 403);
    assert.equal(finBan.json.error, 'FORBIDDEN_ROLE_SCOPE');

    const finHostApps = await api(srv.baseUrl, 'GET', '/api/admin/host-applications', 'u:fin_admin');
    assert.equal(finHostApps.status, 403);
    assert.equal(finHostApps.json.error, 'FORBIDDEN_ROLE_SCOPE');

    // 2. MODERATION_ADMIN: allowed age reviews, reports, status, samples; blocked on payouts & agency & admin roles
    assert.equal((await api(srv.baseUrl, 'GET', '/api/admin/age-verifications', 'u:mod_admin')).status, 200);
    assert.equal((await api(srv.baseUrl, 'GET', '/api/admin/reports', 'u:mod_admin')).status, 200);
    assert.equal((await api(srv.baseUrl, 'GET', '/api/admin/moderation/samples', 'u:mod_admin')).status, 200);

    const modPayout = await api(srv.baseUrl, 'GET', '/api/admin/payouts', 'u:mod_admin');
    assert.equal(modPayout.status, 403);
    assert.equal(modPayout.json.error, 'FORBIDDEN_ROLE_SCOPE');

    const modRoleEscalation = await api(srv.baseUrl, 'POST', '/api/admin/users/mod_admin/roles', 'u:mod_admin', {
      adminRole: 'SUPER_ADMIN'
    });
    assert.equal(modRoleEscalation.status, 403);
    assert.equal(modRoleEscalation.json.error, 'FORBIDDEN_ROLE_SCOPE');

    // 3. AGENCY_MANAGER: allowed host applications & agency role promotion, blocked on payouts/status/admin escalation
    await approveAdult(srv.ledger, 'applicant_1');
    await api(srv.baseUrl, 'POST', '/api/host/apply', 'u:applicant_1', { agencyName: 'وكالة الخليج' });

    const apps = await api(srv.baseUrl, 'GET', '/api/admin/host-applications?status=PENDING', 'u:agency_mgr');
    assert.equal(apps.status, 200);
    assert.equal(apps.json.applications.length, 1);
    assert.equal(apps.json.applications[0].uid, 'applicant_1');

    const appApprove = await api(srv.baseUrl, 'POST', '/api/admin/host-applications/applicant_1/review', 'u:agency_mgr', {
      decision: 'APPROVED',
      hostCommissionPercent: 55
    });
    assert.equal(appApprove.status, 200);
    assert.equal(appApprove.json.user.isHost, true);
    assert.equal(appApprove.json.user.hostCommissionPercent, 55);

    // The old matrix asserted 200 here: an agency manager pricing an agent that belongs to no
    // agency of theirs. A commission rate is a money term of another agency's contract, and the
    // role matrix gives AGENCY_MANAGER no money capability, so the cross-agency case is refused
    // now - the permission alone was never the control.
    const mgrCrossAgency = await api(srv.baseUrl, 'POST', '/api/admin/users/agent_mgr_test/roles', 'u:agency_mgr', {
      isAgent: true,
      agentCommissionPercent: 22
    });
    assert.equal(mgrCrossAgency.status, 403);
    assert.equal(mgrCrossAgency.json.error, 'FORBIDDEN_AGENCY_SCOPE');

    // And the legitimate flow still stands: the same call on an agent inside the reviewer's own
    // agency is allowed. The membership is seeded directly because no route moves a user between
    // agencies, which is itself the reason the check has to read it.
    srv.ledger._ensureUserSync({ uid: 'agency_mgr' }).user.agencyId = 'ag_agency_mgr';
    srv.ledger._ensureUserSync({ uid: 'own_agent_1' }).user.agencyId = 'ag_agency_mgr';
    const mgrOwnAgent = await api(srv.baseUrl, 'POST', '/api/admin/users/own_agent_1/roles', 'u:agency_mgr', {
      isAgent: true,
      agentCommissionPercent: 22
    });
    assert.equal(mgrOwnAgent.status, 200);
    assert.equal(mgrOwnAgent.json.user.agentCommissionPercent, 22);

    const mgrEscalate = await api(srv.baseUrl, 'POST', '/api/admin/users/agency_mgr/roles', 'u:agency_mgr', {
      isAdmin: true,
      adminRole: 'SUPER_ADMIN'
    });
    assert.equal(mgrEscalate.status, 403);
    assert.equal(mgrEscalate.json.error, 'FORBIDDEN_ROLE_SCOPE');

    // 4. SUPER_ADMIN can assign adminRole and mutate economy config + read audit logs
    // new_mod is an account that exists: a role change names one, and no longer mints one, so the
    // fixture creates it the way the console would have it - read the target, then write the role.
    await srv.ledger.ensureUser({ uid: 'new_mod', displayName: 'New mod', email: 'new_mod@huh.app' });
    const assignFin = await api(srv.baseUrl, 'POST', '/api/admin/users/new_mod/roles', 'u:super_admin_1', {
      adminRole: 'MODERATION_ADMIN'
    });
    assert.equal(assignFin.status, 200);
    assert.equal(assignFin.json.user.adminRole, 'MODERATION_ADMIN');
    assert.equal(assignFin.json.user.isAdmin, true);

    assert.equal((await api(srv.baseUrl, 'PUT', '/api/admin/economy/config', 'u:super_admin_1', { hostCommissionPercent: 55 })).status, 200);
    const auditLogsRes = await api(srv.baseUrl, 'GET', '/api/admin/audit-logs?limit=10', 'u:super_admin_1');
    assert.equal(auditLogsRes.status, 200);
    assert.ok(auditLogsRes.json.logs.length >= 2);

    // 5. Hardened x-admin-key tests
    // 5a. Shared or missing actor UID rejected (401 MISSING_ADMIN_ACTOR_UID)
    for (const badActor of ['', 'admin_console', 'system']) {
      const missingActorRes = await api(srv.baseUrl, 'GET', '/api/admin/audit-logs', null, null, {
        'x-admin-key': 'super_secret_admin_key_12345',
        ...(badActor ? { 'x-admin-actor-uid': badActor } : {})
      });
      assert.equal(missingActorRes.status, 401);
      assert.equal(missingActorRes.json.error, 'MISSING_ADMIN_ACTOR_UID');
    }

    // 5b. Unlisted actor UID rejected (403 FORBIDDEN_ADMIN_ACTOR)
    const unlistedActor = await api(srv.baseUrl, 'GET', '/api/admin/audit-logs', null, null, {
      'x-admin-key': 'super_secret_admin_key_12345',
      'x-admin-actor-uid': 'rogue_operator'
    });
    assert.equal(unlistedActor.status, 403);
    assert.equal(unlistedActor.json.error, 'FORBIDDEN_ADMIN_ACTOR');

    // 5c. Valid individual actor on allowlisted localhost IP succeeds and attributes actorUid properly
    const validKeyOp = await api(srv.baseUrl, 'POST', '/api/admin/users/flagged_1/status', null, {
      status: 'SUSPENDED',
      reason: 'تشغيل إداري موثق'
    }, {
      'x-admin-key': 'super_secret_admin_key_12345',
      'x-admin-actor-uid': 'ops_ahmed',
      'x-admin-actor-role': 'MODERATION_ADMIN'
    });
    assert.equal(validKeyOp.status, 200);
    const keyAudits = await srv.ledger.getAuditLogs({ action: 'USER_STATUS_UPDATED', targetId: 'flagged_1' });
    assert.equal(keyAudits[0].actorUid, 'ops_ahmed');

    // 5d. Allowlisted for the key but not named in the role map: refused, and the refusal is
    // audited. The header cannot supply the missing role.
    const unmappedActor = await api(srv.baseUrl, 'GET', '/api/admin/audit-logs', null, null, {
      'x-admin-key': 'super_secret_admin_key_12345',
      'x-admin-actor-uid': 'ops_nomap',
      'x-admin-actor-role': 'SUPER_ADMIN'
    });
    assert.equal(unmappedActor.status, 403);
    assert.equal(unmappedActor.json.error, 'ADMIN_ACTOR_ROLE_UNMAPPED');
    const refusalAudits = await srv.ledger.getAuditLogs({ action: 'ADMIN_ACTOR_ROLE_UNMAPPED' });
    assert.equal(refusalAudits[0].actorUid, 'ops_nomap');
  } finally {
    await srv.close();
  }

  // 6. x-admin-key MUST be disabled in NODE_ENV=production AND blocked from non-allowlisted IPs
  const prodSrv = await startWp4Server({
    extraEnv: {
      NODE_ENV: 'production',
      ADMIN_API_KEY: 'super_secret_admin_key_12345',
      ADMIN_KEY_ALLOWED_IPS: '127.0.0.1'
    }
  });
  try {
    const prodBlocked = await api(prodSrv.baseUrl, 'GET', '/api/admin/audit-logs', null, null, {
      'x-admin-key': 'super_secret_admin_key_12345',
      'x-admin-actor-uid': 'ops_ahmed'
    });
    assert.equal(prodBlocked.status, 403);
    assert.equal(prodBlocked.json.error, 'ADMIN_KEY_DISABLED_IN_PRODUCTION');
  } finally {
    await prodSrv.close();
  }

  const ipRestrictedSrv = await startWp4Server({
    extraEnv: {
      ADMIN_API_KEY: 'super_secret_admin_key_12345',
      ADMIN_KEY_ALLOWED_IPS: '10.20.30.40' // Localhost 127.0.0.1 is NOT allowlisted
    }
  });
  try {
    const ipBlocked = await api(ipRestrictedSrv.baseUrl, 'GET', '/api/admin/audit-logs', null, null, {
      'x-admin-key': 'super_secret_admin_key_12345',
      'x-admin-actor-uid': 'ops_ahmed'
    });
    assert.equal(ipBlocked.status, 403);
    assert.equal(ipBlocked.json.error, 'FORBIDDEN_ADMIN_IP');
  } finally {
    await ipRestrictedSrv.close();
  }
});

test('WP-4 B4: Automated moderation sampling auto-stops violating stream, enforces daily cap fallback, and supports emergency-stop', async () => {
  // Custom mock Vision provider simulating SafeSearch VERY_LIKELY vs CLEAN
  let nextVerdict = MODERATION_STATUS.CLEAN;
  const mockProvider = {
    name: 'mock_vision_safesearch',
    estimatedCostPerSampleUsd: 0.002,
    async inspect() {
      if (nextVerdict === MODERATION_STATUS.BLOCKED) {
        return {
          verdict: MODERATION_STATUS.BLOCKED,
          riskScore: 0.96,
          labels: ['adult:VERY_LIKELY'],
          details: 'mock_safesearch_blocked'
        };
      }
      if (nextVerdict === MODERATION_STATUS.FLAGGED) {
        return {
          verdict: MODERATION_STATUS.FLAGGED,
          riskScore: 0.65,
          labels: ['racy:LIKELY'],
          details: 'mock_safesearch_flagged'
        };
      }
      return { verdict: MODERATION_STATUS.CLEAN, riskScore: 0.05, labels: [], details: 'clean' };
    }
  };

  const srv = await startWp4Server({
    extraEnv: {
      MODERATION_DAILY_BUDGET_USD: '0.004', // Allows 2 samples @ $0.002, 3rd hits cap -> manual fallback!
      MODERATION_DAILY_MAX_SAMPLES: '10'
    },
    moderationProvider: mockProvider
  });

  try {
    await approveAdult(srv.ledger, 'stream_host_1');
    await approveAdult(srv.ledger, 'viewer_rep_1');

    // Start Stream 1
    const s1 = await api(srv.baseUrl, 'POST', '/api/streams', 'u:stream_host_1', { title: 'بث مراقبة آلية' });
    assert.equal(s1.status, 201);
    const streamId1 = s1.json.stream.id;

    // Sample 1: FLAGGED -> queued for manual review, stream stays active ($0.002 spent)
    nextVerdict = MODERATION_STATUS.FLAGGED;
    const sample1 = await api(srv.baseUrl, 'POST', '/api/moderation/samples', 'u:stream_host_1', {
      streamId: streamId1,
      sampleType: 'STREAM_FRAME',
      imageBase64: PNG_1X1
    });
    assert.equal(sample1.status, 201);
    assert.equal(sample1.json.sample.status, 'FLAGGED');
    assert.equal(sample1.json.streamEnded, false);
    assert.ok(srv.realtimeEngine.getStream(streamId1));

    // Frames for one stream are paced by the server now (45s), so the second frame has to be a
    // later one; the verdicts and the spend are what this test is about.
    srv.nowMsRef.value += 46_000;

    // Sample 2: BLOCKED -> auto-terminates Stream 1 + creates AUTO_MODERATION_BLOCK report ($0.004 spent)
    nextVerdict = MODERATION_STATUS.BLOCKED;
    const sample2 = await api(srv.baseUrl, 'POST', '/api/moderation/samples', 'u:stream_host_1', {
      streamId: streamId1,
      sampleType: 'STREAM_FRAME',
      imageBase64: PNG_1X1
    });
    assert.equal(sample2.status, 201);
    assert.equal(sample2.json.sample.status, 'BLOCKED');
    assert.equal(sample2.json.streamEnded, true);
    assert.equal(srv.realtimeEngine.getStream(streamId1), null);
    assert.ok(srv.closedRooms.includes(s1.json.stream.roomName));

    // Sample 3: Daily budget cap ($0.004) reached -> fail-safe manual_fallback (PENDING_MANUAL_REVIEW)
    nextVerdict = MODERATION_STATUS.CLEAN;
    const sample3 = await api(srv.baseUrl, 'POST', '/api/moderation/samples', 'u:stream_host_1', {
      sampleType: 'CHAT_TEXT',
      textContent: 'مرحبا بالجميع'
    });
    assert.equal(sample3.status, 201);
    assert.equal(sample3.json.sample.provider, 'manual_fallback');
    assert.equal(sample3.json.sample.status, 'PENDING_MANUAL_REVIEW');
    assert.equal(sample3.json.fallbackReason, 'DAILY_MODERATION_BUDGET_OR_SAMPLE_CAP_REACHED');

    // Admin views moderation queue & reviews sample 1 as CONFIRMED
    const queue = await api(srv.baseUrl, 'GET', '/api/admin/moderation/samples?status=QUEUE', 'u:mod_admin');
    assert.equal(queue.status, 200);
    assert.equal(queue.json.samples.length, 3);

    const reviewSample = await api(
      srv.baseUrl,
      'POST',
      `/api/admin/moderation/samples/${sample1.json.sample.id}/review`,
      'u:mod_admin',
      { decision: 'CONFIRMED', note: 'مخالفة مؤكدة' }
    );
    assert.equal(reviewSample.status, 200);
    assert.equal(reviewSample.json.sample.status, 'REVIEWED_CONFIRMED');

    // Start Stream 2 -> Viewer triggers Emergency Stop -> stream stops immediately + report + blocked sample recorded
    const s2 = await api(srv.baseUrl, 'POST', '/api/streams', 'u:stream_host_1', { title: 'بث طوارئ' });
    assert.equal(s2.status, 201);
    const streamId2 = s2.json.stream.id;

    // The viewer must actually be in the stream: an emergency stop is a viewer
    // action, not a remote kill switch for strangers.
    const joined2 = await api(srv.baseUrl, 'POST', `/api/streams/${streamId2}/join`, 'u:viewer_rep_1', {
      viewerName: 'Reporter'
    });
    assert.equal(joined2.status, 200, JSON.stringify(joined2.json));

    const emergStop = await api(
      srv.baseUrl,
      'POST',
      `/api/streams/${streamId2}/emergency-stop`,
      'u:viewer_rep_1',
      { reason: 'تهديد أو محتوى +18 مخالف' }
    );
    assert.equal(emergStop.status, 200);
    assert.equal(emergStop.json.ok, true);
    assert.equal(emergStop.json.streamEnded, true);
    assert.equal(emergStop.json.action, 'STREAM_EMERGENCY_STOPPED');
    assert.equal(emergStop.json.report.reportType, 'EMERGENCY_STREAM_STOP');
    assert.equal(emergStop.json.sample.status, 'BLOCKED');
    assert.equal(srv.realtimeEngine.getStream(streamId2), null);
  } finally {
    await srv.close();
  }
});

test('WP-4 PostgresLedgerStore SQL parity: underage device lock, user status, host applications, RBAC role edits, and moderation samples', async () => {
  const db = {
    users: new Map(),
    wallets: new Map(),
    ageVerifications: new Map(),
    underageDeviceLocks: new Map(),
    moderationSamples: new Map(),
    moderationDailyUsage: new Map(),
    moderationDailyUsageByUser: new Map(),
    audits: []
  };

  const exec = {
    async query(sql, params = []) {
      const q = sql.replace(/\s+/g, ' ').trim();
      if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') return { rowCount: 0, rows: [] };

      if (q.startsWith('INSERT INTO users')) {
        const [uid, display_name, email, referral_code, is_admin, admin_role] = params;
        if (!db.users.has(uid)) {
          db.users.set(uid, {
            uid, display_name, email, photo_url: null, bio: '', country: '', country_code: '',
            gender: '', dob: null, age_years: 0, age_verified: false, age_verification_status: 'UNVERIFIED',
            status: 'ACTIVE', status_reason: null, underage_locked: false, underage_locked_reason: null, underage_locked_at: null,
            is_admin: Boolean(is_admin), admin_role: admin_role || 'NONE',
            is_agent: false, is_host: false, host_status: 'NONE',
            agent_commission_percent: 20, host_commission_percent: 50,
            agency_id: '', agency_name: '', referral_code,
            profile_visibility: 'PUBLIC', direct_message_permission: 'EVERYONE',
            accepted_terms_at: null, accepted_privacy_at: null, deleted_at: null
          });
        }
        return { rowCount: 1, rows: [] };
      }
      if (q.startsWith('INSERT INTO wallet_accounts')) {
        const [uid] = params;
        if (!db.wallets.has(uid)) {
          db.wallets.set(uid, {
            uid, points_balance: 0, debt_coins: 0, held_coins: 0, host_earnings_coins: 0,
            sub_agents_earnings_coins: 0, reserved_payout_coins: 0, platform_revenue_coins: 0,
            total_accumulated_points: 0, total_points_spent: 0, last_daily_claim_ms: 0
          });
        }
        return { rowCount: 1, rows: [] };
      }
      if (q.startsWith('SELECT * FROM users WHERE uid = $1')) {
        const u = db.users.get(params[0]);
        return { rowCount: u ? 1 : 0, rows: u ? [{ ...u }] : [] };
      }
      if (q.startsWith('SELECT * FROM wallet_accounts WHERE uid = $1')) {
        const w = db.wallets.get(params[0]);
        return { rowCount: w ? 1 : 0, rows: w ? [{ ...w }] : [] };
      }
      if (q.startsWith('SELECT 1 FROM underage_device_locks WHERE device_hash = $1')) {
        return { rowCount: db.underageDeviceLocks.has(params[0]) ? 1 : 0, rows: db.underageDeviceLocks.has(params[0]) ? [{ '?column?': 1 }] : [] };
      }
      if (q.startsWith('UPDATE users SET underage_locked = TRUE')) {
        const [lockedAt, dob, ageYears, uid] = params;
        const u = db.users.get(uid);
        u.underage_locked = true; u.underage_locked_reason = 'UNDERAGE_SUBMISSION'; u.underage_locked_at = lockedAt;
        u.age_verified = false; u.age_verification_status = 'REJECTED_UNDERAGE'; u.dob = dob; u.age_years = ageYears;
        return { rowCount: 1, rows: [] };
      }
      if (q.startsWith('INSERT INTO underage_device_locks')) {
        const [device_hash, uid, dob_submitted] = params;
        db.underageDeviceLocks.set(device_hash, { device_hash, uid, dob_submitted });
        return { rowCount: 1, rows: [] };
      }
      if (q.startsWith('UPDATE users SET dob = $1, age_years = $2')) {
        const [dob, ageYears, termsAt, privacyAt, verified, status, uid] = params;
        const u = db.users.get(uid);
        u.dob = dob; u.age_years = ageYears; u.accepted_terms_at = termsAt; u.accepted_privacy_at = privacyAt;
        u.age_verified = verified; u.age_verification_status = status;
        return { rowCount: 1, rows: [] };
      }
      if (q.startsWith('SELECT status, submitted_at, reviewed_at FROM age_verifications')) {
        const [uid] = params;
        const row = db.ageVerifications.get(uid);
        if (!row) return { rowCount: 0, rows: [] };
        return { rowCount: 1, rows: [{ status: row.status, submitted_at: row.submitted_at, reviewed_at: row.reviewed_at }] };
      }
      if (q.startsWith('INSERT INTO age_verifications')) {
        const [uid, display_name, email, dob, age_years, status, reviewer_uid, rejection_reason, accepted_terms_at, accepted_privacy_at, reviewed_at] = params;
        const row = { uid, display_name, email, dob, age_years, status, reviewer_uid, rejection_reason, accepted_terms_at, accepted_privacy_at, submitted_at: new Date().toISOString(), reviewed_at };
        db.ageVerifications.set(uid, row);
        return { rowCount: 1, rows: [{ ...row }] };
      }
      if (q.startsWith('UPDATE users SET status = $1')) {
        const [status, status_reason, status_updated_at, status_updated_by, uid] = params;
        const u = db.users.get(uid);
        u.status = status; u.status_reason = status_reason; u.status_updated_at = status_updated_at; u.status_updated_by = status_updated_by;
        return { rowCount: 1, rows: [{ ...u }] };
      }
      if (q.startsWith('UPDATE users SET host_status = CASE WHEN is_host = FALSE')) {
        const [agencyName, uid] = params;
        const u = db.users.get(uid);
        if (!u.is_host && u.host_status !== 'APPROVED') u.host_status = 'PENDING';
        if (agencyName) u.agency_name = agencyName;
        return { rowCount: 1, rows: [{ ...u }] };
      }
      if (q.startsWith('SELECT * FROM users WHERE deleted_at IS NULL AND host_status = $1')) {
        const rows = [...db.users.values()].filter((u) => !u.deleted_at && u.host_status === params[0]);
        return { rowCount: rows.length, rows };
      }
      if (q.startsWith('UPDATE users SET is_host = $1, host_status = $2')) {
        const [is_host, host_status, host_commission_percent, uid] = params;
        const u = db.users.get(uid);
        u.is_host = is_host; u.host_status = host_status;
        if (host_commission_percent !== null) u.host_commission_percent = host_commission_percent;
        return { rowCount: 1, rows: [{ ...u }] };
      }
      if (q.startsWith('SELECT * FROM moderation_daily_usage_by_user WHERE day_key = $1 AND user_uid = $2')) {
        const r = db.moderationDailyUsageByUser.get(`${params[0]}:${params[1]}`);
        return { rowCount: r ? 1 : 0, rows: r ? [{ ...r }] : [] };
      }
      if (q.startsWith('SELECT * FROM moderation_daily_usage WHERE day_key = $1')) {
        const r = db.moderationDailyUsage.get(params[0]);
        return { rowCount: r ? 1 : 0, rows: r ? [{ ...r }] : [] };
      }
      if (q.startsWith('INSERT INTO moderation_samples')) {
        const [id, stream_id, user_uid, sample_type, provider, status, risk_score, labels_json, estimated_cost_usd, action_taken, details] = params;
        const row = { id, stream_id, user_uid, sample_type, provider, status, risk_score, labels_json, estimated_cost_usd, action_taken, details, reviewer_uid: null, created_at: new Date().toISOString(), reviewed_at: null };
        db.moderationSamples.set(id, row);
        return { rowCount: 1, rows: [{ ...row }] };
      }
      if (q.startsWith('INSERT INTO moderation_daily_usage_by_user')) {
        const [day_key, user_uid, cost] = params;
        const key = `${day_key}:${user_uid}`;
        const cur = db.moderationDailyUsageByUser.get(key) || { day_key, user_uid, sample_count: 0, estimated_cost_usd: 0 };
        cur.sample_count += 1; cur.estimated_cost_usd += Number(cost || 0);
        db.moderationDailyUsageByUser.set(key, cur);
        return { rowCount: 1, rows: [] };
      }
      if (q.startsWith('INSERT INTO moderation_daily_usage')) {
        const [day_key, cost] = params;
        const cur = db.moderationDailyUsage.get(day_key) || { day_key, sample_count: 0, estimated_cost_usd: 0 };
        cur.sample_count += 1; cur.estimated_cost_usd += Number(cost || 0);
        db.moderationDailyUsage.set(day_key, cur);
        return { rowCount: 1, rows: [] };
      }
      if (q.startsWith("SELECT * FROM moderation_samples WHERE status IN ('PENDING_MANUAL_REVIEW'")) {
        const rows = [...db.moderationSamples.values()].filter((s) => ['PENDING_MANUAL_REVIEW', 'FLAGGED', 'BLOCKED'].includes(s.status));
        return { rowCount: rows.length, rows };
      }
      if (q.startsWith('UPDATE moderation_samples SET status = $1')) {
        const [status, reviewer_uid, noteSuffix, id] = params;
        const s = db.moderationSamples.get(id);
        if (!s) return { rowCount: 0, rows: [] };
        s.status = status; s.reviewer_uid = reviewer_uid; s.details = `${s.details}${noteSuffix}`.trim(); s.reviewed_at = new Date().toISOString();
        return { rowCount: 1, rows: [{ ...s }] };
      }
      // The correction clears the birth-date lock in the row that refused them, in the same
      // transaction: the shim records the clear on the same user object the other queries read.
      if (q.startsWith('UPDATE users SET underage_locked = FALSE')) {
        const u = db.users.get(params[0]);
        if (u) { u.underage_locked = false; u.underage_locked_reason = null; u.underage_locked_at = null; }
        return { rowCount: u ? 1 : 0, rows: [] };
      }
      if (q.startsWith('INSERT INTO audit_logs')) {
        db.audits.push({ actor_uid: params[0], action: params[1] || q, target_id: params[1] });
        return { rowCount: 1, rows: [] };
      }
      // The correction limiter counts refused attempts from the audit rows the refusal writes. This
      // shim only has to answer the query shape; the real count runs against PostgreSQL in
      // postgres-money, through the same SQL.
      if (q.startsWith("SELECT created_at FROM audit_logs WHERE action = 'UNDERAGE_ATTEMPT_LOCKED'")) {
        const rows = db.audits
          .filter((a) => a.action === 'UNDERAGE_ATTEMPT_LOCKED')
          .map((a) => ({ created_at: new Date(clock).toISOString() }));
        return { rowCount: rows.length, rows };
      }
      // The provider-attempt bound counts its own action on its own short window, filtered by account.
      if (q.startsWith("SELECT created_at FROM audit_logs WHERE action = 'AGE_PROVIDER_ATTEMPT'")) {
        const rows = db.audits
          .filter((a2) => a2.action === 'AGE_PROVIDER_ATTEMPT' && a2.target_id === params[0])
          .map(() => ({ created_at: new Date(clock).toISOString() }));
        return { rowCount: rows.length, rows };
      }
      // The real SQL for these two runs against PostgreSQL in auditAdversarialMoney.test.js; this shim
      // only has to keep the query order the store expects.
      if (q.startsWith('SELECT pg_advisory_xact_lock')) return { rowCount: 1, rows: [] };
      if (q.startsWith('SELECT 1 FROM users WHERE uid = $1 FOR UPDATE')) return { rowCount: 1, rows: [{ locked: 1 }] };
      if (q.startsWith('SELECT 1 FROM users WHERE uid = $1 AND deleted_at IS NULL')) return { rowCount: 1, rows: [{ exists: 1 }] };
      // The commission split review reads the published floor inside its own transaction, so the
      // harness answers with the row migration 002 creates as migrations 017 and 018 leave it.
      if (q.startsWith('SELECT * FROM economy_config WHERE id = 1')) {
        return {
          rowCount: 1,
          rows: [{
            id: 1,
            host_commission_percent: 50,
            agent_commission_percent: 20,
            platform_commission_percent: 30,
            min_platform_percent: 15,
            coins_per_usd: 250,
            min_payout_coins: 500,
            payout_hold_hours: null,
            daily_free_reward_cap_coins: 30
          }]
        };
      }
      throw new Error(`Unhandled WP-4 PG SQL: ${q}`);
    },
    release() {}
  };

  let clock = Date.UTC(2026, 4, 10);
  const pgStore = new PostgresLedgerStore({
    pool: { query: (s, p) => exec.query(s, p), connect: async () => exec },
    nowProvider: () => clock,
    ageVerificationProvider: {
      async verify() {
        return { status: 'APPROVED', provider: 'pg_idv' };
      }
    }
  });

  // Underage refusal in PG, and the two halves of the correction rule on this store: a corrected adult
  // date continues the signup, and a different account on the same device is not blocked by it.
  await assert.rejects(
    () => pgStore.submitAgeVerification({
      uid: 'pg_minor', dob: '٢٠١٢-٠١-٠١', acceptedTermsAt: clock, acceptedPrivacyAt: clock, deviceId: 'pg_dev_1'
    }),
    (err) => err.code === 'UNDERAGE_FORBIDDEN'
  );
  const corrected = await pgStore.submitAgeVerification({
    uid: 'pg_minor', dob: '1990-01-01', acceptedTermsAt: clock, acceptedPrivacyAt: clock, deviceId: 'pg_dev_1'
  });
  // Accepted, which is itself the proof the lock cleared: the gate refuses a locked account before it
  // ever reads the date, so a 201 here means the clear happened in the same transaction.
  assert.equal(corrected.status, 'APPROVED', 'the corrected date is accepted on the Postgres path too');

  const altOnSameDevice = await pgStore.submitAgeVerification({
    uid: 'pg_alt_on_same_dev', dob: '1990-01-01', acceptedTermsAt: clock, acceptedPrivacyAt: clock, deviceId: 'pg_dev_1'
  });
  assert.equal(altOnSameDevice.status, 'APPROVED', 'a shared device is not locked by another account\u2019s typo');

  // Adult verified + host app + agency manager review in PG
  const adult = await pgStore.submitAgeVerification({
    uid: 'pg_host_1', dob: '1994-05-10', acceptedTermsAt: clock, acceptedPrivacyAt: clock, deviceId: 'pg_dev_2'
  });
  assert.equal(adult.status, 'APPROVED');
  await pgStore.applyForHost({ uid: 'pg_host_1', agencyName: 'وكالة PG' });
  assert.equal((await pgStore.listHostApplications('PENDING')).length, 1);
  const reviewedHost = await pgStore.reviewHostApplication({
    reviewerUid: 'agency_mgr', targetUid: 'pg_host_1', decision: 'APPROVED', hostCommissionPercent: 60
  });
  assert.equal(reviewedHost.user.isHost, true);

  // Status update + moderation sample in PG
  // The reviewer is read, not created: a status change by an account that does not exist is refused.
  await ensureTestReviewer(pgStore, 'mod_admin');
  const susp = await pgStore.setUserStatus({ reviewerUid: 'mod_admin', targetUid: 'pg_host_1', status: 'SUSPENDED', reason: 'اختبار' });
  assert.equal(susp.user.status, 'SUSPENDED');

  const sample = await pgStore.createModerationSample({
    streamId: 'pg_s_1',
    userUid: 'pg_host_1',
    provider: 'vision_safesearch',
    status: 'FLAGGED',
    riskScore: 0.78,
    labels: ['racy:LIKELY'],
    estimatedCostUsd: 0.0015,
    dayKey: '2026-05-10'
  });
  assert.equal(sample.status, 'FLAGGED');
  assert.equal((await pgStore.getModerationDailyUsage('2026-05-10')).sampleCount, 1);
  assert.equal((await pgStore.listModerationSamples('QUEUE')).length, 1);
  const revSample = await pgStore.reviewModerationSample({ reviewerUid: 'mod_admin', sampleId: sample.id, decision: 'APPROVED' });
  assert.equal(revSample.status, 'REVIEWED_APPROVED');
});
