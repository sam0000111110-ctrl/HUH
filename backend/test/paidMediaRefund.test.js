import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, PLATFORM_TREASURY_UID } from '../src/ledgerStore.js';
import {
  refundEligibility,
  paidMediaRefundPolicy,
  PAID_MEDIA_REFUND_WINDOW_HOURS_DEFAULT
} from '../src/paidMediaRefund.js';

const HOUR = 3_600_000;
const DAY = 86_400_000;

async function approve(store, uid) {
  await store.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
}

async function setup(env = {}) {
  const clock = { now: 1_750_000_000_000 };
  const store = new MemoryLedgerStore({
    nowProvider: () => clock.now,
    env: {
      BANK_ENCRYPTION_KEY: 'k'.repeat(32),
      FIRST_PURCHASE_BONUS_PERCENT: '0',
      RANK_GIFT_DISCOUNT_ENABLED: 'false',
      PAYOUT_SETTLEMENT_HOLD_HOURS: '0',
      ...env
    }
  });
  for (const uid of ['seller', 'buyerA', 'buyerB']) await approve(store, uid);
  let n = 0;
  const fund = (uid, coins) => store.creditPlayPurchase({ uid, packageId: 'pkg_x', productId: 'ayer_coins_100', coinsCredited: coins, priceUsd: 1, purchaseToken: `pt_${uid}_${n++}` });
  const unlock = (buyer, msg, price) => store.sendGiftAtomic({
    senderUid: buyer, recipientUid: 'seller', giftId: `media_${msg}`, giftName: 'x', coinsCost: price,
    idempotencyKey: `unlock_${msg}_${buyer}`, allowMediaUnlock: true
  });
  const w = async (uid) => (await store.ensureUser({ uid })).wallet;
  return { store, clock, fund, unlock, w };
}

const absorbedTotal = (store) => store.ledger
  .filter((e) => e.uid === PLATFORM_TREASURY_UID && e.bucket === 'PLATFORM_ABSORBED_REFUNDS')
  .reduce((a, e) => a + e.delta, 0);

test('eligibility: nothing paid, already refunded, over the cap, past the window, then eligible', () => {
  const now = 10 * DAY;
  assert.equal(refundEligibility({ paidCoins: 0, paidAtMs: now, nowMs: now }).reason, 'NOTHING_TO_REFUND');
  assert.equal(refundEligibility({ paidCoins: 100, paidAtMs: now, nowMs: now, alreadyRefunded: true }).reason, 'ALREADY_REFUNDED');
  assert.equal(refundEligibility({ paidCoins: 100, paidAtMs: now, nowMs: now, refundsInWindow: 1 }).reason, 'MONTHLY_LIMIT');
  assert.equal(refundEligibility({ paidCoins: 100, paidAtMs: now - 25 * HOUR, nowMs: now }).reason, 'WINDOW_CLOSED');
  const ok = refundEligibility({ paidCoins: 100, paidAtMs: now - HOUR, nowMs: now });
  assert.deepEqual(ok, { eligible: true, auto: false, reason: 'NEEDS_REVIEW' });
  const auto = refundEligibility({ paidCoins: 100, paidAtMs: now - HOUR, nowMs: now, deliveryFailed: true });
  assert.deepEqual(auto, { eligible: true, auto: true, reason: 'DELIVERY_FAILED' });
});

test('the window and the cap come from the environment, with 24 hours and one a month as the defaults', () => {
  assert.deepEqual(paidMediaRefundPolicy({}), { windowHours: PAID_MEDIA_REFUND_WINDOW_HOURS_DEFAULT, perBuyerPerMonth: 1, monthDays: 30 });
  assert.deepEqual(
    paidMediaRefundPolicy({ PAID_MEDIA_REFUND_WINDOW_HOURS: '6', PAID_MEDIA_REFUNDS_PER_MONTH: '2', PAID_MEDIA_REFUND_MONTH_DAYS: '45' }),
    { windowHours: 6, perBuyerPerMonth: 2, monthDays: 45 }
  );
  assert.deepEqual(
    paidMediaRefundPolicy({ PAID_MEDIA_REFUND_WINDOW_HOURS: 'soon', PAID_MEDIA_REFUNDS_PER_MONTH: '0' }),
    { windowHours: 24, perBuyerPerMonth: 1, monthDays: 30 }
  );
});

test('delivery failed inside the window: refunded on the spot, seller pays first', async () => {
  const { store, fund, unlock, w } = await setup();
  await fund('buyerA', 500);
  await unlock('buyerA', 'm1', 100);
  const r = await store.requestPaidMediaRefund({ buyerUid: 'buyerA', messageId: 'm1', deliveryFailed: true });
  assert.equal(r.status, 'REFUNDED');
  assert.equal(r.refund.refundedCoins, 100);
  assert.equal(r.refund.recoveredFromSeller, 100);
  assert.equal(r.refund.absorbedByPlatform, 0);
  assert.equal((await w('buyerA')).pointsBalance, 500);
  assert.equal((await w('seller')).hostEarningsCoins, 0);
  assert.equal(absorbedTotal(store), 0);
});

test('seller already spent the earnings: the platform absorbs the shortfall, seller never goes negative', async () => {
  const { store, fund, unlock, w } = await setup();
  await fund('buyerA', 2000);
  await unlock('buyerA', 'm1', 100);
  await unlock('buyerA', 'other', 900);
  // The seller's remaining 30 came from paid purchases, so it is withdrawable as well.
  const sellerWallet = store.wallets.get('seller');
  sellerWallet.hostEarningsCoins = 30;
  sellerWallet.hostEarningsWithdrawableCoins = 30;
  const r = await store.requestPaidMediaRefund({ buyerUid: 'buyerA', messageId: 'm1', deliveryFailed: true });
  assert.equal(r.status, 'REFUNDED');
  assert.equal(r.refund.recoveredFromSeller, 30);
  assert.equal(r.refund.absorbedByPlatform, 70);
  assert.equal((await w('seller')).hostEarningsCoins, 0);
  assert.equal(absorbedTotal(store), 70);
});

test('the content arrived: the request waits for an admin, and no coins move until they say yes', async () => {
  const { store, fund, unlock, w } = await setup();
  await fund('buyerA', 500);
  await unlock('buyerA', 'm1', 100);
  const asked = await store.requestPaidMediaRefund({ buyerUid: 'buyerA', messageId: 'm1', deliveryFailed: false });
  assert.equal(asked.status, 'PENDING');
  assert.equal((await w('buyerA')).pointsBalance, 400);
  assert.equal((await w('seller')).hostEarningsCoins, 100);

  const queue = await store.listPaidMediaRefundRequests('PENDING');
  assert.equal(queue.rows.length, 1);
  assert.equal(queue.rows[0].coins, 100);
  assert.equal(queue.rows[0].buyerUid, 'buyerA');

  const decided = await store.decidePaidMediaRefund({ requestId: asked.requestId, reviewerUid: 'admin_a', approve: true, note: 'did not arrive' });
  assert.equal(decided.request.status, 'APPROVED');
  assert.equal(decided.refund.refundedCoins, 100);
  assert.equal((await w('buyerA')).pointsBalance, 500);

  const again = await store.decidePaidMediaRefund({ requestId: asked.requestId, reviewerUid: 'admin_a', approve: true });
  assert.equal(again.duplicate, true);
  assert.equal((await w('buyerA')).pointsBalance, 500);
});

test('a rejected request pays nothing and leaves the ledger alone', async () => {
  const { store, fund, unlock, w } = await setup();
  await fund('buyerA', 500);
  await unlock('buyerA', 'm1', 100);
  const asked = await store.requestPaidMediaRefund({ buyerUid: 'buyerA', messageId: 'm1' });
  const decided = await store.decidePaidMediaRefund({ requestId: asked.requestId, reviewerUid: 'admin_a', approve: false, note: 'delivered' });
  assert.equal(decided.request.status, 'REJECTED');
  assert.equal((await w('buyerA')).pointsBalance, 400);
  assert.equal((await w('seller')).hostEarningsCoins, 100);
});

test('the same buyer asking twice while pending gets the same request, not two queue rows', async () => {
  const { store, fund, unlock } = await setup();
  await fund('buyerA', 500);
  await unlock('buyerA', 'm1', 100);
  const first = await store.requestPaidMediaRefund({ buyerUid: 'buyerA', messageId: 'm1' });
  const second = await store.requestPaidMediaRefund({ buyerUid: 'buyerA', messageId: 'm1' });
  assert.equal(second.requestId, first.requestId);
  assert.equal((await store.listPaidMediaRefundRequests('PENDING')).rows.length, 1);
});

test('past the 24-hour window the buyer is refused and nothing moves', async () => {
  const { store, clock, fund, unlock, w } = await setup();
  await fund('buyerA', 500);
  await unlock('buyerA', 'm1', 100);
  clock.now += 25 * HOUR;
  const r = await store.requestPaidMediaRefund({ buyerUid: 'buyerA', messageId: 'm1', deliveryFailed: true });
  assert.equal(r.status, 'REFUSED');
  assert.equal(r.reason, 'WINDOW_CLOSED');
  assert.equal((await w('buyerA')).pointsBalance, 400);
  assert.equal((await w('seller')).hostEarningsCoins, 100);
});

test('the window is configurable: with PAID_MEDIA_REFUND_WINDOW_HOURS=1 a two-hour-old purchase is refused', async () => {
  const { store, clock, fund, unlock } = await setup({ PAID_MEDIA_REFUND_WINDOW_HOURS: '1' });
  await fund('buyerA', 500);
  await unlock('buyerA', 'm1', 100);
  clock.now += 2 * HOUR;
  const r = await store.requestPaidMediaRefund({ buyerUid: 'buyerA', messageId: 'm1', deliveryFailed: true });
  assert.equal(r.reason, 'WINDOW_CLOSED');
});

test('one refund per buyer per month, counted across messages', async () => {
  const { store, fund, unlock, w } = await setup();
  await fund('buyerA', 1000);
  await unlock('buyerA', 'm1', 100);
  await unlock('buyerA', 'm2', 100);
  const first = await store.requestPaidMediaRefund({ buyerUid: 'buyerA', messageId: 'm1', deliveryFailed: true });
  assert.equal(first.status, 'REFUNDED');
  const second = await store.requestPaidMediaRefund({ buyerUid: 'buyerA', messageId: 'm2', deliveryFailed: true });
  assert.equal(second.status, 'REFUSED');
  assert.equal(second.reason, 'MONTHLY_LIMIT');
  await fund('buyerB', 500);
  await unlock('buyerB', 'm1', 100);
  const other = await store.requestPaidMediaRefund({ buyerUid: 'buyerB', messageId: 'm1', deliveryFailed: true });
  assert.equal(other.status, 'REFUNDED');
  // buyerA: 1000 funded, two 100-coin unlocks, one refund back = 900. The second ask paid nothing.
  assert.equal((await w('buyerA')).pointsBalance, 900);
});

test('a moderation takedown already refunded it: the buyer request is answered with that refund, not paid twice', async () => {
  const { store, fund, unlock, w } = await setup();
  await fund('buyerA', 500);
  await unlock('buyerA', 'm1', 100);
  await store.refundTakenDownPaidMedia({ messageId: 'm1', sellerUid: 'seller' });
  assert.equal((await w('buyerA')).pointsBalance, 500);
  const r = await store.requestPaidMediaRefund({ buyerUid: 'buyerA', messageId: 'm1', deliveryFailed: true });
  // The answer changed on 9 December: a refund that already happened is reported with its amount
  // rather than refused, because a resend of the request that did it must not read as a failure.
  // What has not changed is the money - one refund, and the balance is the same before and after.
  assert.equal(r.status, 'ALREADY_REFUNDED');
  assert.equal(r.reason, 'ALREADY_REFUNDED');
  assert.equal(r.refundedCoins, 100);
  assert.equal((await w('buyerA')).pointsBalance, 500);
});

test('a buyer who never bought that message has nothing to refund', async () => {
  const { store, fund } = await setup();
  await fund('buyerB', 500);
  const r = await store.requestPaidMediaRefund({ buyerUid: 'buyerB', messageId: 'm1', deliveryFailed: true });
  assert.equal(r.status, 'REFUSED');
  assert.equal(r.reason, 'NOTHING_TO_REFUND');
});
