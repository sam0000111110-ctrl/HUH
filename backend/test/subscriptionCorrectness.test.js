// Three ways a paid subscription period could be credited twice or not at all.
//
// 1. The grant key carried the order id, and the app could send one: a client that changed the
//    order id bought a second period with the same purchase token.
// 2. Play's renewal and purchase notifications (2 and 4) fell through the webhook as "received",
//    so a renewal made while the app was closed was never credited and an unacknowledged purchase
//    was never acknowledged.
// 3. Nothing but the client ever acknowledged a subscription.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createCallServer } from '../src/server.js';

// The binding Google returns is the sha256 of the uid. Written out here rather than imported, so
// these tests fail if the server ever binds a token to a different id than this one.
const obfuscatedAccountIdFor = (uid) => crypto.createHash('sha256').update(String(uid)).digest('hex');

process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const DAY = 86400000;
const PRODUCT = 'huh_sub_monthly';

function playPayload({ orderId = null, expiryMs = Date.now() + 30 * DAY, accountId = null, state = 'SUBSCRIPTION_STATE_ACTIVE' } = {}) {
  return {
    subscriptionState: state,
    latestOrderId: orderId,
    acknowledgementState: 'ACKNOWLEDGEMENT_STATE_PENDING',
    externalAccountIdentifiers: accountId ? { obfuscatedExternalAccountId: accountId } : {},
    lineItems: [{
      productId: PRODUCT,
      expiryTime: new Date(expiryMs).toISOString(),
      autoRenewingPlan: { autoRenewEnabled: true }
    }]
  };
}

async function boot({ payload = null, fetchImpl = null } = {}) {
  const env = {
    LIVEKIT_URL: 'wss://t.local',
    LIVEKIT_API_KEY: 'k',
    LIVEKIT_API_SECRET: 's',
    SUBSCRIPTIONS_ENABLED: 'true',
    PLAY_RTDN_SECRET: 'rtdn_secret',
    ANDROID_PACKAGE_NAME: 'com.aistudio.ayer.live',
    GOOGLE_PLAY_ACCESS_TOKEN: 'play_token'
  };
  const { server, getLedger } = createCallServer({
    env,
    tokenVerifier: async (token) => {
      if (!token?.startsWith('u:')) return null;
      const uid = token.slice(2);
      return { uid, name: uid, email: `${uid}@example.com`, isAdmin: false };
    },
    playBillingSubscriptionVerifier: payload ? async () => payload() : null,
    fetchImpl: fetchImpl || (async () => new Response('{}', { status: 200 }))
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    ledger: await getLedger(),
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

const rtdn = (base, payload) => fetch(`${base}/api/billing/webhook/play-rtdn`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'x-rtdn-secret': 'rtdn_secret' },
  body: JSON.stringify(payload)
}).then(async (r) => ({ status: r.status, json: await r.json().catch(() => ({})) }));

const verifySub = (base, uid, body, token = 'tok1') => fetch(`${base}/api/billing/verify-play-subscription`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer u:${uid}` },
  body: JSON.stringify({ purchaseToken: token, productId: PRODUCT, ...body })
}).then(async (r) => ({ status: r.status, json: await r.json().catch(() => ({})) }));

test('a client-chosen order id cannot buy the same period twice when Google gives none', async () => {
  // Google does not always return latestOrderId, and the grant key used to fall back to whatever
  // order id the request carried. Two requests, two order ids the client made up, one period.
  const s = await boot({ payload: () => playPayload({ orderId: null, accountId: obfuscatedAccountIdFor('buyer') }) });
  try {
    const first = await verifySub(s.base, 'buyer', { orderId: 'CLIENT-CHOSEN-1' });
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal(first.json.creditedCoins, 700);
    assert.equal(first.json.duplicate, false);

    const second = await verifySub(s.base, 'buyer', { orderId: 'CLIENT-CHOSEN-2' });
    assert.equal(second.status, 200);
    assert.equal(second.json.duplicate, true);
    assert.equal(second.json.creditedCoins, 700);

    const wallet = (await s.ledger.getWalletSummary('buyer')).wallet;
    assert.equal(wallet.pointsBalance, 700);
  } finally { await s.close(); }
});

test('a client-chosen order id is ignored when Google returns one', async () => {
  const s = await boot({ payload: () => playPayload({ orderId: 'GPA.1', accountId: obfuscatedAccountIdFor('buyer2') }) });
  try {
    const first = await verifySub(s.base, 'buyer2', { orderId: 'CLIENT-CHOSEN-1' }, 'tok2');
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal(first.json.duplicate, false);
    const second = await verifySub(s.base, 'buyer2', { orderId: 'CLIENT-CHOSEN-2' }, 'tok2');
    assert.equal(second.json.duplicate, true);
    assert.equal((await s.ledger.getWalletSummary('buyer2')).wallet.pointsBalance, 700);
  } finally { await s.close(); }
});

test('the ledger refuses a second credit for a period that does not end later, and takes a real renewal', async () => {
  const s = await boot();
  try {
    const until = Date.now() + 30 * DAY;
    const base = {
      uid: 'u:ren0', planId: 'sub_vip_monthly', productId: PRODUCT, purchaseToken: 'tok0', activeUntilMs: until
    };
    const first = await s.ledger.grantSubscriptionPeriod({ ...base, orderId: 'GPA.A' });
    assert.equal(first.duplicate, false);
    assert.equal(first.creditedCoins, 700);

    const replayUnderNewKey = await s.ledger.grantSubscriptionPeriod({ ...base, orderId: 'GPA.B' });
    assert.equal(replayUnderNewKey.duplicate, true);
    assert.equal(replayUnderNewKey.duplicatePeriod, true);
    assert.equal(replayUnderNewKey.creditedCoins, 700);
    assert.equal((await s.ledger.getWalletSummary('u:ren0')).wallet.pointsBalance, 700);

    // A renewal ends later, so it is a new period and is credited.
    const renewal = await s.ledger.grantSubscriptionPeriod({ ...base, orderId: 'GPA.C', activeUntilMs: until + 30 * DAY });
    assert.equal(renewal.duplicate, false);
    assert.equal((await s.ledger.getWalletSummary('u:ren0')).wallet.pointsBalance, 1400);
  } finally { await s.close(); }
});

test('a renewal notification credits the period and acknowledges it to Google', async () => {
  const until = Date.now() + 30 * DAY;
  const calls = [];
  const s = await boot({
    payload: () => playPayload({ orderId: 'GPA.RENEW', expiryMs: until + 30 * DAY, accountId: obfuscatedAccountIdFor('u:ren') }),
    fetchImpl: async (url) => {
      calls.push(String(url));
      return new Response('{}', { status: 200 });
    }
  });
  try {
    await s.ledger.grantSubscriptionPeriod({
      uid: 'u:ren', planId: 'sub_vip_monthly', productId: PRODUCT, purchaseToken: 'tok-ren', orderId: 'GPA.FIRST', activeUntilMs: until
    });
    assert.equal((await s.ledger.getWalletSummary('u:ren')).wallet.pointsBalance, 700);

    const r = await rtdn(s.base, { subscriptionNotification: { notificationType: 2, purchaseToken: 'tok-ren', subscriptionId: PRODUCT } });
    assert.equal(r.status, 200);
    assert.equal(r.json.reason, 'GRANTED');
    assert.equal(r.json.acknowledged, true);
    assert.ok(calls.some((u) => u.includes(':acknowledge')), `no acknowledge call: ${calls.join(', ')}`);

    const wallet = (await s.ledger.getWalletSummary('u:ren')).wallet;
    assert.equal(wallet.pointsBalance, 1400);
    const sub = await s.ledger.getSubscription('u:ren');
    assert.equal(sub.activeUntilMs, until + 30 * DAY);
    assert.equal(sub.active, true);

    // Play re-delivers; the period is not credited a second time.
    const again = await rtdn(s.base, { subscriptionNotification: { notificationType: 2, purchaseToken: 'tok-ren', subscriptionId: PRODUCT } });
    assert.equal(again.status, 200);
    assert.equal(again.json.granted.duplicate, true);
    assert.equal((await s.ledger.getWalletSummary('u:ren')).wallet.pointsBalance, 1400);
  } finally { await s.close(); }
});

test('a purchase notification credits a token the account already linked', async () => {
  const until = Date.now() + 30 * DAY;
  const s = await boot({
    payload: () => playPayload({ orderId: 'GPA.BUY', expiryMs: until, accountId: obfuscatedAccountIdFor('u:buy') })
  });
  try {
    // The client verified this token earlier; Play now says the purchase completed.
    await s.ledger.grantSubscriptionPeriod({
      uid: 'u:buy', planId: 'sub_vip_monthly', productId: PRODUCT, purchaseToken: 'tok-buy', orderId: null, activeUntilMs: until - DAY
    });
    const before = (await s.ledger.getWalletSummary('u:buy')).wallet.pointsBalance;
    const r = await rtdn(s.base, { subscriptionNotification: { notificationType: 4, purchaseToken: 'tok-buy', subscriptionId: PRODUCT } });
    assert.equal(r.status, 200);
    assert.equal(r.json.reason, 'GRANTED');
    assert.equal((await s.ledger.getWalletSummary('u:buy')).wallet.pointsBalance, before + 700);
  } finally { await s.close(); }
});

test('a notification for a token no account linked is reported, not guessed', async () => {
  const s = await boot({ payload: () => playPayload({ orderId: 'GPA.NOBODY' }) });
  try {
    const r = await rtdn(s.base, { subscriptionNotification: { notificationType: 2, purchaseToken: 'tok-nobody', subscriptionId: PRODUCT } });
    assert.equal(r.status, 200);
    assert.equal(r.json.ignored, true);
    assert.equal(r.json.reason, 'SUBSCRIPTION_NOT_LINKED');
  } finally { await s.close(); }
});

test('a token Google says belongs to another account is not credited', async () => {
  const until = Date.now() + 30 * DAY;
  const s = await boot({
    payload: () => playPayload({ orderId: 'GPA.MISMATCH', expiryMs: until + 30 * DAY, accountId: obfuscatedAccountIdFor('u:someone_else') })
  });
  try {
    await s.ledger.grantSubscriptionPeriod({
      uid: 'u:mine', planId: 'sub_vip_monthly', productId: PRODUCT, purchaseToken: 'tok-mismatch', orderId: 'GPA.M', activeUntilMs: until
    });
    const r = await rtdn(s.base, { subscriptionNotification: { notificationType: 2, purchaseToken: 'tok-mismatch', subscriptionId: PRODUCT } });
    assert.equal(r.status, 200);
    assert.equal(r.json.ignored, true);
    assert.equal(r.json.reason, 'TOKEN_ACCOUNT_MISMATCH');
    assert.equal((await s.ledger.getWalletSummary('u:mine')).wallet.pointsBalance, 700);
  } finally { await s.close(); }
});

test('a renewal Google reports as not active credits nothing', async () => {
  const until = Date.now() + 30 * DAY;
  const s = await boot({
    payload: () => playPayload({ orderId: 'GPA.EXPIRED', expiryMs: Date.now() - DAY, state: 'SUBSCRIPTION_STATE_EXPIRED' })
  });
  try {
    await s.ledger.grantSubscriptionPeriod({
      uid: 'u:lapsed', planId: 'sub_vip_monthly', productId: PRODUCT, purchaseToken: 'tok-lapsed', orderId: 'GPA.L', activeUntilMs: until
    });
    const r = await rtdn(s.base, { subscriptionNotification: { notificationType: 2, purchaseToken: 'tok-lapsed', subscriptionId: PRODUCT } });
    assert.equal(r.status, 200);
    assert.equal(r.json.reason, 'NOT_ACTIVE');
    assert.equal(r.json.granted, null);
    assert.equal((await s.ledger.getWalletSummary('u:lapsed')).wallet.pointsBalance, 700);
  } finally { await s.close(); }
});
