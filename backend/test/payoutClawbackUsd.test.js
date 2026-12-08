// The bank transfer is computed from usdEquivalentCents, so a clawback that shrinks a payout request
// has to shrink the dollars with it, and the host has to be able to read why the amount changed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

async function setup() {
  const clock = { now: 1_750_000_000_000 };
  const store = new MemoryLedgerStore({
    nowProvider: () => clock.now,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), FIRST_PURCHASE_BONUS_PERCENT: '0', RANK_GIFT_DISCOUNT_ENABLED: 'false', PAYOUT_SETTLEMENT_HOLD_HOURS: '0' }
  });
  for (const uid of ['seller', 'buyer']) {
    await store.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
    await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
  }
  store._ensureUserSync({ uid: 'seller' }).user.isHost = true;
  await store.creditPlayPurchase({ uid: 'buyer', packageId: 'p', productId: 'ayer_coins_100', coinsCredited: 5000, priceUsd: 20, purchaseToken: 'pt_usd_1' });
  let n = 0;
  const unlock = (msg, price) => store.sendGiftAtomic({
    senderUid: 'buyer', recipientUid: 'seller', giftId: `media_${msg}`, giftName: 'x', coinsCost: price,
    idempotencyKey: `unlock_${msg}_buyer_${n++}`, allowMediaUnlock: true
  });
  const request = (coins) => store.createPayoutRequest({
    uid: 'seller', amountCoins: coins, bankAccountHolder: 'H', bankName: 'B', ibanOrAccount: 'EG123456789012345678901234'
  });
  return { store, unlock, request, clock };
}

test('a clawed-back request shrinks its dollar figure with its coins', async () => {
  const { store, unlock, request } = await setup();
  await unlock('m1', 600);
  await unlock('m2', 600); // 1200 earned
  const created = await request(900);
  const row = () => Array.from(store.payoutRequests.values()).find((r) => r.id === created.request.id);
  assert.equal(row().usdEquivalentCents, created.request.usdEquivalentCents, 'creation sets the dollars');

  const sweep = await store.refundTakenDownPaidMedia({ messageId: 'm1', sellerUid: 'seller' });
  assert.equal(sweep.refunds[0].recoveredFromReservation, 300, JSON.stringify(sweep.refunds[0]));
  assert.equal(row().amountCoins, 600);
  // Same rate as creation: 600 coins is exactly two thirds of 900, so two thirds of the dollars.
  assert.equal(row().usdEquivalentCents, Math.floor((600 * 100) / (900 * 100 / created.request.usdEquivalentCents)));
  assert.ok(row().usdEquivalentCents < created.request.usdEquivalentCents, 'the transfer is smaller, not the old figure');
});

test('the host can read why the amount changed', async () => {
  const { store, unlock, request } = await setup();
  await unlock('m1', 600);
  await unlock('m2', 600);
  const created = await request(900);
  await store.refundTakenDownPaidMedia({ messageId: 'm1', sellerUid: 'seller' });
  const view = store._publicPayoutView(Array.from(store.payoutRequests.values()).find((r) => r.id === created.request.id));
  assert.equal(Array.isArray(view.refundAdjustments), true);
  assert.equal(view.refundAdjustments.length, 1);
  const adj = view.refundAdjustments[0];
  assert.equal(adj.messageId, 'm1');
  assert.equal(adj.amountRemoved, 300);
  assert.equal(adj.previousAmount, 900);
  assert.equal(adj.newAmount, 600);
  assert.equal(adj.rejected, false);
});
