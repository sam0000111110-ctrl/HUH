// The VIP monthly subscription. Two things are load-bearing here and both are money:
// the allowance is granted once per paid period (Google re-delivers renewals, clients retry
// the same token), and nothing is granted when Google says the subscription is not paid for.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import {
  SUBSCRIPTION_PLANS,
  SUBSCRIPTION_PLAN_ID,
  buildSubscriptionView,
  parsePlaySubscription,
  resolveSubscriptionPlan,
  subscriptionsEnabled
} from '../src/subscriptions.js';
import { BOOST_DURATION_MS } from '../src/boost.js';

const PLAN = SUBSCRIPTION_PLANS[SUBSCRIPTION_PLAN_ID];
const NOW_MS = 1_760_000_000_000;
const MONTH_MS = 30 * 24 * 60 * 60 * 1000;

async function approveAdult(ledger, uid) {
  await ledger.submitAgeVerification({
    uid,
    displayName: uid,
    email: `${uid}@example.com`,
    dob: '1995-05-12',
    acceptedTermsAt: 1000,
    acceptedPrivacyAt: 1000
  });
  await ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: uid, decision: 'APPROVED' });
}

function playPayload({ state = 'SUBSCRIPTION_STATE_ACTIVE', expiryMs = null, autoRenew = true, orderId = 'GPA.1', obfuscated = null } = {}) {
  // The route verifies against the real clock, so its payloads have to be in the future.
  const expiry = expiryMs || Math.max(NOW_MS, Date.now()) + MONTH_MS;
  return {
    subscriptionState: state,
    acknowledgementState: 'ACKNOWLEDGEMENT_STATE_PENDING',
    latestOrderId: orderId,
    lineItems: [
      {
        productId: PLAN.productId,
        expiryTime: new Date(expiry).toISOString(),
        autoRenewingPlan: { autoRenewEnabled: autoRenew }
      }
    ],
    externalAccountIdentifiers: obfuscated ? { obfuscatedExternalAccountId: obfuscated } : {}
  };
}

test('the plan is off unless the environment turns it on, and it prices what it grants', () => {
  assert.equal(subscriptionsEnabled({}), false);
  assert.equal(subscriptionsEnabled({ SUBSCRIPTIONS_ENABLED: 'false' }), false);
  assert.equal(subscriptionsEnabled({ SUBSCRIPTIONS_ENABLED: 'TRUE' }), true);
  assert.equal(resolveSubscriptionPlan(PLAN.productId).planId, PLAN.planId);
  assert.equal(resolveSubscriptionPlan('nope'), null);
  const view = buildSubscriptionView({ enabled: true });
  assert.equal(view.enabled, true);
  assert.equal(view.coinsPerPeriod, PLAN.coinsPerPeriod);
  assert.equal(view.priceUsd, PLAN.priceUsd);
  assert.equal(view.periodDays, PLAN.periodDays);
  assert.equal(buildSubscriptionView({}).enabled, false);
});

test('a Play subscription reads as active only while it is paid for and not yet expired', () => {
  const active = parsePlaySubscription(playPayload({ expiryMs: NOW_MS + MONTH_MS }), { nowMs: NOW_MS });
  assert.equal(active.active, true);
  assert.equal(active.planId, PLAN.planId);
  assert.equal(active.autoRenewing, true);
  assert.equal(active.activeUntilMs, NOW_MS + MONTH_MS);

  // Auto-renew off but the paid period has not run out: still active.
  assert.equal(parsePlaySubscription(playPayload({ state: 'SUBSCRIPTION_STATE_CANCELED', autoRenew: false }), { nowMs: NOW_MS }).active, true);
  // Google is retrying the card: keep access.
  assert.equal(parsePlaySubscription(playPayload({ state: 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD' }), { nowMs: NOW_MS }).active, true);
  // Expired, on hold, paused, pending: no access.
  for (const state of ['SUBSCRIPTION_STATE_EXPIRED', 'SUBSCRIPTION_STATE_ON_HOLD', 'SUBSCRIPTION_STATE_PAUSED', 'SUBSCRIPTION_STATE_PENDING']) {
    assert.equal(parsePlaySubscription(playPayload({ state }), { nowMs: NOW_MS }).active, false, state);
  }
  // An active state with no readable expiry is a refusal, not a grant.
  assert.equal(parsePlaySubscription({ subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE', lineItems: [] }, { nowMs: NOW_MS }).active, false);
});

test('a paid period credits the allowance once, and a re-delivered renewal does not credit twice', async () => {
  const ledger = new MemoryLedgerStore({ nowProvider: () => NOW_MS });
  await ledger.init();
  await approveAdult(ledger, 'sub_user');

  const first = await ledger.grantSubscriptionPeriod({
    uid: 'sub_user',
    planId: PLAN.planId,
    productId: PLAN.productId,
    purchaseToken: 'tok_sub_1',
    orderId: 'GPA.1',
    activeUntilMs: NOW_MS + MONTH_MS,
    autoRenewing: true
  });
  assert.equal(first.duplicate, false);
  assert.equal(first.creditedCoins, PLAN.coinsPerPeriod);
  assert.equal(first.wallet.pointsBalance, PLAN.coinsPerPeriod);
  assert.equal(first.subscription.active, true);
  assert.equal(first.subscription.badge, PLAN.badge);

  const again = await ledger.grantSubscriptionPeriod({
    uid: 'sub_user',
    planId: PLAN.planId,
    productId: PLAN.productId,
    purchaseToken: 'tok_sub_1',
    orderId: 'GPA.1',
    activeUntilMs: NOW_MS + MONTH_MS,
    autoRenewing: true
  });
  assert.equal(again.duplicate, true);
  assert.equal(again.creditedCoins, PLAN.coinsPerPeriod);
  assert.equal(again.wallet.pointsBalance, PLAN.coinsPerPeriod);

  // The next month is a different Play order id on the same token, so it does credit.
  const renewal = await ledger.grantSubscriptionPeriod({
    uid: 'sub_user',
    planId: PLAN.planId,
    productId: PLAN.productId,
    purchaseToken: 'tok_sub_1',
    orderId: 'GPA.2',
    activeUntilMs: NOW_MS + 2 * MONTH_MS,
    autoRenewing: true
  });
  assert.equal(renewal.duplicate, false);
  assert.equal(renewal.wallet.pointsBalance, 2 * PLAN.coinsPerPeriod);

  const summary = await ledger.getWalletSummary('sub_user');
  assert.equal(summary.subscription.active, true);
  assert.equal(summary.subscription.activeUntilMs, NOW_MS + 2 * MONTH_MS);
  const grant = summary.transactions.find((e) => e.entryType === 'SUBSCRIPTION_GRANT');
  assert.equal(grant.delta, PLAN.coinsPerPeriod);
});

test('the plan boosts the profile it sells, and ending it takes the badge away', async () => {
  const ledger = new MemoryLedgerStore({ nowProvider: () => NOW_MS });
  await ledger.init();
  await approveAdult(ledger, 'boost_sub_user');

  assert.equal(await ledger.getActiveBoostUntil('boost_sub_user'), 0);
  await ledger.grantSubscriptionPeriod({
    uid: 'boost_sub_user',
    planId: PLAN.planId,
    productId: PLAN.productId,
    purchaseToken: 'tok_sub_boost',
    orderId: 'GPA.10',
    activeUntilMs: NOW_MS + MONTH_MS,
    autoRenewing: true
  });
  // The included boost is a real boost charge, so the "is it active" check agrees.
  assert.equal(await ledger.getActiveBoostUntil('boost_sub_user'), NOW_MS + BOOST_DURATION_MS);

  const ended = await ledger.endSubscription('boost_sub_user', { reason: 'SUBSCRIPTION_EXPIRED' });
  assert.equal(ended.ended, true);
  assert.equal(ended.subscription.active, false);
  assert.equal(ended.subscription.badge, null);
});

function startTestServer(extraEnv = {}, deps = {}) {
  const env = {
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_' + '1'.repeat(20),
    ADMIN_UIDS: 'admin_1',
    ...extraEnv
  };
  const tokenVerifier = async (token) => {
    if (token.startsWith('u:')) {
      const uid = token.slice(2);
      return { uid, name: uid, email: `${uid}@example.com`, isAdmin: uid === 'admin_1' };
    }
    return null;
  };
  const { server, getLedger } = createCallServer({ env, tokenVerifier, ...deps });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        getLedger,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

async function api(baseUrl, method, path, token, body = null) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

test('the subscription route is refused while the feature is off', async () => {
  const app = await startTestServer();
  try {
    await approveAdult(await app.getLedger(), 'route_off_user');
    const res = await api(app.baseUrl, 'POST', '/api/billing/verify-play-subscription', 'u:route_off_user', {
      productId: PLAN.productId,
      purchaseToken: 'tok_off'
    });
    assert.equal(res.status, 503);
    assert.match(JSON.stringify(res.json), /SUBSCRIPTIONS_ENABLED/);
    const summary = await (await app.getLedger()).getWalletSummary('route_off_user');
    assert.equal(summary.subscription.active, false);
  } finally {
    await app.close();
  }
});

test('with the feature on, a verified subscription grants the period and an unpaid one grants nothing', async () => {
  const uid = 'route_on_user';
  const obfuscated = crypto.createHash('sha256').update(uid).digest('hex');
  let nextState = 'SUBSCRIPTION_STATE_ACTIVE';
  const app = await startTestServer(
    { SUBSCRIPTIONS_ENABLED: 'true' },
    {
      playBillingSubscriptionVerifier: async () =>
        playPayload({
          state: nextState,
          orderId: 'GPA.77',
          obfuscated
        })
    }
  );
  try {
    await approveAdult(await app.getLedger(), uid);

    const active = await api(app.baseUrl, 'POST', '/api/billing/verify-play-subscription', `u:${uid}`, {
      productId: PLAN.productId,
      purchaseToken: 'tok_route_1'
    });
    assert.equal(active.status, 200);
    assert.equal(active.json.active, true);
    assert.equal(active.json.creditedCoins, PLAN.coinsPerPeriod);
    assert.equal(active.json.subscription.active, true);

    // A different account cannot claim a receipt bound to the first one.
    await approveAdult(await app.getLedger(), 'route_other_user');
    const stolen = await api(app.baseUrl, 'POST', '/api/billing/verify-play-subscription', 'u:route_other_user', {
      productId: PLAN.productId,
      purchaseToken: 'tok_route_1'
    });
    assert.equal(stolen.status, 403);

    // Google says it is expired: the app is told it is not active and no coins are granted.
    nextState = 'SUBSCRIPTION_STATE_EXPIRED';
    const before = (await (await app.getLedger()).getWalletSummary(uid)).wallet.pointsBalance;
    const expired = await api(app.baseUrl, 'POST', '/api/billing/verify-play-subscription', `u:${uid}`, {
      productId: PLAN.productId,
      purchaseToken: 'tok_route_2'
    });
    assert.equal(expired.status, 200);
    assert.equal(expired.json.active, false);
    assert.equal(expired.json.creditedCoins, 0);
    assert.equal((await (await app.getLedger()).getWalletSummary(uid)).wallet.pointsBalance, before);
  } finally {
    await app.close();
  }
});
