// A rank tier means money spent. The score used to read wallet.totalAccumulatedPoints for
// purchasedCoins, and that counter also carries every free grant: the daily bonus, a mission reward,
// the first-purchase bonus. Free coins are spent first, so the same coins counted twice, and an
// account that never bought a coin could reach a paying tier on daily bonuses alone. The tier's gift
// discount is then taken off the discounted price, which is the host's and the platform's share.
//
// The fix is in the input, not the discount: purchasedCoins is the coins this account actually paid
// for, from its purchase records. These tests pin that, and pin that the discount follows it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, createLedgerStore } from '../src/ledgerStore.js';

const env = {
  BANK_ENCRYPTION_KEY: 'k'.repeat(32),
  FIRST_PURCHASE_BONUS_PERCENT: '0',
  RANK_GIFT_DISCOUNT_ENABLED: 'true',
  PAYOUT_SETTLEMENT_HOLD_HOURS: '0'
};

function memoryStore() {
  const clock = { now: 1_750_000_000_000 };
  return { clock, store: new MemoryLedgerStore({ nowProvider: () => clock.now, env }) };
}

async function adult(store, uid) {
  await store.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
}

test('twenty days of daily bonus is not money spent', async () => {
  const { clock, store } = memoryStore();
  await adult(store, 'fan_free');
  for (let d = 0; d < 20; d += 1) {
    clock.now += 25 * 60 * 60 * 1000;
    await store.claimDailyBonus({ uid: 'fan_free', deviceId: `dev_free_${d}` });
  }
  const wallet = (await store.getWalletSummary('fan_free')).wallet;
  assert.ok(wallet.totalAccumulatedPoints > 0, 'the free grants really did land on the counter');

  const rank = await store.getUserRank('fan_free');
  assert.equal(rank.inputs.purchasedCoins, 0, 'none of it was bought');
  assert.equal(rank.tier, 'BRONZE');
  assert.equal(rank.giftDiscountPercent, 0, 'and no discount comes off anybody else share');
});

test('a purchase counts, and a voided purchase stops counting', async () => {
  const { store } = memoryStore();
  await adult(store, 'fan_paid');
  await store.creditPlayPurchase({
    uid: 'fan_paid', packageId: 'pkg', productId: 'ayer_coins_2000', coinsCredited: 2000,
    priceUsd: 20, purchaseToken: 'pt_rank_1', purchaseState: 1, acknowledged: true
  });
  const bought = await store.getUserRank('fan_paid');
  assert.equal(bought.inputs.purchasedCoins, 2000);
  assert.equal(bought.tier, 'GOLD', 'the tier now means the 2000 coins that were paid for');
  assert.equal(bought.giftDiscountPercent, 4);

  await store.processVoidedPurchase({ purchaseToken: 'pt_rank_1', reason: 'PLAY_STORE_REFUND' });
  const refunded = await store.getUserRank('fan_paid');
  assert.equal(refunded.inputs.purchasedCoins, 0, 'a refunded purchase is not money spent');
  assert.equal(refunded.giftDiscountPercent, 0);
});

test('a paid subscription counts, and a clawed-back one stops counting', async () => {
  const { clock, store } = memoryStore();
  await adult(store, 'fan_sub');
  const granted = await store.grantSubscriptionPeriod({
    uid: 'fan_sub', planId: 'sub_vip_monthly', purchaseToken: 'pt_sub_rank',
    activeUntilMs: clock.now + 30 * 24 * 60 * 60 * 1000, priceUsd: 5
  });
  const paid = await store.getUserRank('fan_sub');
  assert.equal(paid.inputs.purchasedCoins, Number(granted.creditedCoins), 'the period was paid for');
  assert.ok(paid.inputs.purchasedCoins > 0);

  await store.voidSubscription({ purchaseToken: 'pt_sub_rank', clawback: true });
  const clawed = await store.getUserRank('fan_sub');
  assert.equal(clawed.inputs.purchasedCoins, 0, 'a refunded subscription period is not money spent either');
});

test('the Postgres rank input reads the purchase records, not the accumulated counter', { skip: process.env.AUDIT_PG_URL || process.env.DATABASE_URL ? false : 'no Postgres configured (set AUDIT_PG_URL)' }, async () => {
  const url = process.env.AUDIT_PG_URL || process.env.DATABASE_URL;
  const store = await createLedgerStore({ ...process.env, ...env, DATABASE_URL: url, NODE_ENV: 'test' });
  const uid = `rank_pg_${process.pid}_${Date.now().toString(36)}`;
  await adult(store, uid);
  await store.creditPlayPurchase({
    uid, packageId: 'pkg', productId: 'ayer_coins_2000', coinsCredited: 2000,
    priceUsd: 20, purchaseToken: `pt_${uid}`, purchaseState: 1, acknowledged: true
  });
  const bought = await store.getUserRank(uid);
  assert.equal(bought.inputs.purchasedCoins, 2000);
  assert.equal(bought.tier, 'GOLD');

  await store.processVoidedPurchase({ purchaseToken: `pt_${uid}`, reason: 'PLAY_STORE_REFUND' });
  const refunded = await store.getUserRank(uid);
  assert.equal(refunded.inputs.purchasedCoins, 0);
  assert.equal(refunded.giftDiscountPercent, 0);
});
