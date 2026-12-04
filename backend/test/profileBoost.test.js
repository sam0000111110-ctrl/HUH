// Profile boost: the only product that sells attention rather than gifts. It has one server
// price, it charges through the normal ledger path, and it is active for a fixed window that
// is derived from the charge itself rather than from a flag a client could set.
// This file pins exact balances, so the economy levers that change a first Play
// purchase are switched off here. They have their own tests.
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { BOOST_DURATION_MS, BOOST_PRICE_COINS } from '../src/boost.js';
import { resolveClientSpendPrice } from '../src/spendPricing.js';
import { buildPricingView } from '../src/pricingCatalog.js';
import { RealtimeBroadcastAndMatchEngine } from '../src/realtimeEngine.js';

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

test('the boost has one server price and one duration', () => {
  assert.equal(BOOST_PRICE_COINS, 100);
  assert.equal(BOOST_DURATION_MS, 24 * 60 * 60 * 1000);
  assert.equal(resolveClientSpendPrice({ entryType: 'BOOST_PROFILE', amount: 100 }).amount, 100);
  assert.throws(() => resolveClientSpendPrice({ entryType: 'BOOST_PROFILE', amount: 1 }), /السعر المعتمد/);
  const view = buildPricingView({});
  assert.equal(view.boostProfile.coinsCost, 100);
  assert.equal(view.boostProfile.durationHours, 24);
});

test('a boost charge makes the profile boosted for 24 hours, once per charge', async () => {
  const nowMs = 1_760_000_000_000;
  const ledger = new MemoryLedgerStore({ nowProvider: () => nowMs });
  await ledger.init();
  await approveAdult(ledger, 'boost_user');
  await ledger.creditPlayPurchase({
    uid: 'boost_user',
    packageId: 'pkg_100',
    productId: 'ayer_coins_100',
    coinsCredited: 110,
    priceUsd: 0.99,
    purchaseToken: 'pt_boost_1'
  });

  assert.equal(await ledger.getActiveBoostUntil('boost_user'), 0);

  await ledger.spendCoins({
    uid: 'boost_user',
    amount: BOOST_PRICE_COINS,
    entryType: 'BOOST_PROFILE',
    description: 'تعزيز الظهور في المنصة (24 ساعة)',
    idempotencyKey: 'boost_once',
    fromClient: false
  });

  assert.equal(await ledger.getActiveBoostUntil('boost_user'), nowMs + BOOST_DURATION_MS);
  const summary = await ledger.getWalletSummary('boost_user');
  assert.equal(summary.wallet.pointsBalance, 10);
  const entry = summary.transactions.find((e) => e.entryType === 'BOOST_PROFILE');
  assert.equal(entry.delta, -BOOST_PRICE_COINS);
});

// Two waiters only stay in the queue together when they cannot match each other, so each of
// these tests has them block one another and then sends a third, compatible caller.
function queueWithTwoWaiters({ boostedUid = null, boostedUntilMs = 0, nowMs = 1_760_000_000_000 } = {}) {
  const rt = new RealtimeBroadcastAndMatchEngine({ nowProvider: () => nowMs });
  const join = (uid, extra = {}) => rt.joinMatchQueue({
    uid,
    displayName: uid,
    age: 25,
    chatType: 'TEXT',
    ...extra
  });
  join('first', { blockedUids: ['second'] });
  join('second', {
    blockedUids: ['first'],
    ...(boostedUid === 'second' ? { boostedUntilMs } : {})
  });
  return join('caller');
}

test('the match queue pairs a boosted account before one that joined earlier', () => {
  const result = queueWithTwoWaiters({ boostedUid: 'second', boostedUntilMs: 1_760_000_000_000 + 60_000 });
  assert.equal(result.status, 'MATCHED');
  assert.equal(result.partnerUid, 'second');
});

test('without a boost the queue stays first come, first served', () => {
  const result = queueWithTwoWaiters();
  assert.equal(result.status, 'MATCHED');
  assert.equal(result.partnerUid, 'first');
});

test('an expired boost does not jump the queue', () => {
  const result = queueWithTwoWaiters({ boostedUid: 'second', boostedUntilMs: 1_760_000_000_000 - 1 });
  assert.equal(result.status, 'MATCHED');
  assert.equal(result.partnerUid, 'first');
});
