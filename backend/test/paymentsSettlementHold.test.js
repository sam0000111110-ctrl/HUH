import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, resolveSettlementHoldMs } from '../src/ledgerStore.js';

const H = 3600 * 1000;

async function approve(store, uid) {
  await store.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
}

async function setup(env = {}) {
  const clock = { now: 1_750_000_000_000 };
  const store = new MemoryLedgerStore({
    nowProvider: () => clock.now,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), FIRST_PURCHASE_BONUS_PERCENT: '0', RANK_GIFT_DISCOUNT_ENABLED: 'false', ...env }
  });
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', targetUid: 'host1', isHost: true, hostCommissionPercent: 50 });
  await approve(store, 'host1');
  await approve(store, 'fan1');
  await store.creditPlayPurchase({ uid: 'fan1', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 5000, priceUsd: 20, purchaseToken: 'pt_settle_1' });
  return { store, clock };
}

const payout = (store) => store.createPayoutRequest({
  uid: 'host1', amountCoins: 500, bankAccountHolder: 'H', bankName: 'B', ibanOrAccount: 'EG380019000500000000263180002'
});

test('settlement hold: fresh gift earnings cannot be withdrawn until the hold passes', async () => {
  const { store, clock } = await setup();
  for (let i = 0; i < 6; i++) await store.sendGiftAtomic({ senderUid: 'fan1', recipientUid: 'host1', giftId: 'gift_rocket', idempotencyKey: `g_${i}` });
  const w = (await store.ensureUser({ uid: 'host1' })).wallet;
  assert.ok(w.hostEarningsCoins >= 500, 'host has enough earnings in total');

  await assert.rejects(payout(store), (e) => e.code === 'EARNINGS_SETTLING' && e.details?.unsettledCoins > 0);
  clock.now += 47 * H;
  await assert.rejects(payout(store), (e) => e.code === 'EARNINGS_SETTLING');
  clock.now += 2 * H;
  const r = await payout(store);
  assert.equal(r.request?.amountCoins ?? r.amountCoins, 500);
});

test('settlement hold: a rejected payout refund does not restart the clock', async () => {
  const { store, clock } = await setup();
  for (let i = 0; i < 6; i++) await store.sendGiftAtomic({ senderUid: 'fan1', recipientUid: 'host1', giftId: 'gift_rocket', idempotencyKey: `g_${i}` });
  clock.now += 49 * H;
  const r = await payout(store);
  const id = r.request?.id ?? r.id;
  await store.reviewPayoutRequest({ reviewerUid: 'admin_a', requestId: id, decision: 'REJECTED', note: 'test' });
  const again = await payout(store);
  assert.ok(again);
});

test('settlement hold: only the settled part is withdrawable when earnings are mixed old and new', async () => {
  const { store, clock } = await setup();
  for (let i = 0; i < 3; i++) await store.sendGiftAtomic({ senderUid: 'fan1', recipientUid: 'host1', giftId: 'gift_rocket', idempotencyKey: `old_${i}` });
  const old = (await store.ensureUser({ uid: 'host1' })).wallet.hostEarningsCoins;
  clock.now += 49 * H;
  for (let i = 0; i < 3; i++) await store.sendGiftAtomic({ senderUid: 'fan1', recipientUid: 'host1', giftId: 'gift_rocket', idempotencyKey: `new_${i}` });
  const total = (await store.ensureUser({ uid: 'host1' })).wallet.hostEarningsCoins;
  assert.ok(total > old);
  await assert.rejects(
    store.createPayoutRequest({ uid: 'host1', amountCoins: total, bankAccountHolder: 'H', bankName: 'B', ibanOrAccount: 'EG380019000500000000263180002' }),
    (e) => e.code === 'EARNINGS_SETTLING' && e.details.availableEarnings === old
  );
});

test('settlement hold: env controls it, 0 disables, garbage falls back to 48h', async () => {
  assert.equal(resolveSettlementHoldMs({}), 48 * H);
  assert.equal(resolveSettlementHoldMs({ PAYOUT_SETTLEMENT_HOLD_HOURS: '72' }), 72 * H);
  assert.equal(resolveSettlementHoldMs({ PAYOUT_SETTLEMENT_HOLD_HOURS: '0' }), 0);
  assert.equal(resolveSettlementHoldMs({ PAYOUT_SETTLEMENT_HOLD_HOURS: '-5' }), 48 * H);
  assert.equal(resolveSettlementHoldMs({ PAYOUT_SETTLEMENT_HOLD_HOURS: 'abc' }), 48 * H);
  const { store } = await setup({ PAYOUT_SETTLEMENT_HOLD_HOURS: '0' });
  for (let i = 0; i < 6; i++) await store.sendGiftAtomic({ senderUid: 'fan1', recipientUid: 'host1', giftId: 'gift_rocket', idempotencyKey: `g_${i}` });
  assert.ok(await payout(store));
});

test('withdrawable: a payout request moves the coins out of the buckets, so they are not subtracted twice', async () => {
  const { store, clock } = await setup();
  for (let i = 0; i < 8; i++) await store.sendGiftAtomic({ senderUid: 'fan1', recipientUid: 'host1', giftId: 'gift_rocket', idempotencyKey: `wb_${i}` });
  clock.now += 49 * H;
  const before = (await store.getWalletSummary('host1')).wallet;
  const beforeEarnings = before.hostEarningsCoins + before.subAgentsEarningsCoins;
  assert.ok(beforeEarnings >= 1000, `host needs enough earnings, has ${beforeEarnings}`);

  await payout(store);
  const after = (await store.getWalletSummary('host1')).wallet;
  assert.equal(after.reservedPayoutCoins, 500, 'the request is what holds the coins');
  assert.equal(
    after.hostEarningsCoins + after.subAgentsEarningsCoins,
    beforeEarnings - 500,
    'the buckets no longer contain the requested coins, so a client showing them must not subtract the reserved amount again'
  );
  assert.ok(after.hostEarningsCoins + after.subAgentsEarningsCoins > 0, 'the host still has withdrawable earnings left');
});

test('withdrawable: the wallet summary reports the same availability the payout check enforces', async () => {
  const { store } = await setup();
  for (let i = 0; i < 6; i++) await store.sendGiftAtomic({ senderUid: 'fan1', recipientUid: 'host1', giftId: 'gift_rocket', idempotencyKey: `av_${i}` });

  const summary = await store.getWalletSummary('host1');
  assert.ok(summary.earningsAvailability, 'the summary carries the availability');
  assert.ok(summary.earningsAvailability.unsettledCoins > 0, 'fresh earnings are inside the hold');
  assert.equal(summary.earningsAvailability.availableEarningsCoins, 0, 'nothing is withdrawable yet');

  await assert.rejects(
    payout(store),
    (e) => e.code === 'EARNINGS_SETTLING' && e.details.availableEarnings === summary.earningsAvailability.availableEarningsCoins,
    'the refusal quotes the number the summary showed'
  );
});
