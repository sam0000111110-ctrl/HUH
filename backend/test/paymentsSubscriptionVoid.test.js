import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';

process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

async function boot() {
  const env = {
    LIVEKIT_URL: 'wss://t.local', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's',
    SUBSCRIPTIONS_ENABLED: 'true', PLAY_RTDN_SECRET: 'rtdn_secret'
  };
  const { server, getLedger } = createCallServer({ env, tokenVerifier: async () => null });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, getLedger, close: () => new Promise((r) => server.close(r)) };
}
const rtdn = (base, payload, secret = 'rtdn_secret') => fetch(`${base}/api/billing/webhook/play-rtdn`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'x-rtdn-secret': secret }, body: JSON.stringify(payload)
}).then(async (r) => ({ status: r.status, json: await r.json().catch(() => ({})) }));

async function grant(ledger, uid, token) {
  return ledger.grantSubscriptionPeriod({
    uid, planId: 'sub_vip_monthly', productId: 'ayer_sub_monthly', purchaseToken: token,
    orderId: `GPA.${token}`, activeUntilMs: Date.now() + 30 * 86400000
  });
}

test('a revoked subscription ends access and takes the period coins back', async () => {
  const s = await boot();
  try {
    const ledger = await s.getLedger();
    await grant(ledger, 'u:sub1', 'st1');
    assert.equal((await ledger.getWalletSummary('u:sub1')).wallet.pointsBalance, 700);
    const r = await rtdn(s.base, { subscriptionNotification: { notificationType: 12, purchaseToken: 'st1', subscriptionId: 'ayer_sub_monthly' } });
    assert.equal(r.status, 200);
    const w = (await ledger.getWalletSummary('u:sub1')).wallet;
    assert.equal(w.pointsBalance, 0);
    assert.equal((await ledger.getSubscription('u:sub1')).active, false);
    // Replay of the same notification changes nothing.
    await rtdn(s.base, { subscriptionNotification: { notificationType: 12, purchaseToken: 'st1' } });
    assert.equal((await ledger.getWalletSummary('u:sub1')).wallet.pointsBalance, 0);
    assert.equal((await ledger.getWalletSummary('u:sub1')).wallet.debtCoins || 0, 0);
  } finally { await s.close(); }
});

test('revoking after the coins were spent records debt, not a negative balance', async () => {
  const s = await boot();
  try {
    const ledger = await s.getLedger();
    await grant(ledger, 'u:sub2', 'st2');
    await ledger.submitAgeVerification({ uid: 'u:sub2', displayName: 'x', email: 'x@y.z', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
    await ledger.reviewAgeVerification({ reviewerUid: 'a', targetUid: 'u:sub2', decision: 'APPROVED' });
    await ledger.spendCoins({ uid: 'u:sub2', amount: 500, entryType: 'MATCH_SPEND', idempotencyKey: 'spend_a' });
    const before = (await ledger.getWalletSummary('u:sub2')).wallet.pointsBalance;
    await rtdn(s.base, { subscriptionNotification: { notificationType: 12, purchaseToken: 'st2' } });
    const w = (await ledger.getWalletSummary('u:sub2')).wallet;
    // Whatever was left is taken; the rest of the 700 becomes debt. The balance never goes negative.
    assert.ok(w.pointsBalance >= 0);
    assert.equal(w.pointsBalance, Math.max(0, before - 700));
    assert.equal(w.debtCoins || 0, Math.max(0, 700 - before));
  } finally { await s.close(); }
});

test('expiry ends access but keeps coins; cancel keeps access; unknown token is ignored; bad secret refused', async () => {
  const s = await boot();
  try {
    const ledger = await s.getLedger();
    await grant(ledger, 'u:sub3', 'st3');
    const c = await rtdn(s.base, { subscriptionNotification: { notificationType: 3, purchaseToken: 'st3' } });
    assert.equal(c.status, 200);
    assert.equal((await ledger.getSubscription('u:sub3')).active, true);
    await rtdn(s.base, { subscriptionNotification: { notificationType: 13, purchaseToken: 'st3' } });
    assert.equal((await ledger.getSubscription('u:sub3')).active, false);
    assert.equal((await ledger.getWalletSummary('u:sub3')).wallet.pointsBalance, 700);
    const u = await rtdn(s.base, { subscriptionNotification: { notificationType: 12, purchaseToken: 'nope' } });
    assert.equal(u.status, 200);
    assert.equal(u.json.ignored, true);
    const bad = await rtdn(s.base, { subscriptionNotification: { notificationType: 12, purchaseToken: 'st3' }}, 'wrong');
    assert.equal(bad.status, 401);
    assert.equal((await ledger.getWalletSummary('u:sub3')).wallet.pointsBalance, 700);
  } finally { await s.close(); }
});

test('a voided-purchase notification for a subscription order claws the period back', async () => {
  const s = await boot();
  try {
    const ledger = await s.getLedger();
    await grant(ledger, 'u:sub4', 'st4');
    await rtdn(s.base, { voidedPurchaseNotification: { purchaseToken: 'st4', refundType: 1 } });
    assert.equal((await ledger.getWalletSummary('u:sub4')).wallet.pointsBalance, 0);
  } finally { await s.close(); }
});
