// A refund caller that forgets the cause must land on the capped buyer path, not the uncapped
// takedown one. The default used to be TAKEDOWN, so any new code path that omitted it refunded with
// no monthly cap and no takedown behind it.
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
  await store.creditPlayPurchase({ uid: 'buyer', packageId: 'p', productId: 'ayer_coins_100', coinsCredited: 5000, priceUsd: 20, purchaseToken: 'pt_cause_1' });
  let n = 0;
  const unlock = (msg, price) => store.sendGiftAtomic({
    senderUid: 'buyer', recipientUid: 'seller', giftId: `media_${msg}`, giftName: 'x', coinsCost: price,
    idempotencyKey: `unlock_${msg}_buyer_${n++}`, allowMediaUnlock: true
  });
  return { store, unlock };
}

test('a refund that names no cause is capped like a buyer refund', async () => {
  const { store, unlock } = await setup();
  await unlock('m1', 500);
  await unlock('m2', 500);

  const first = store._refundOneBuyerSync({ buyerUid: 'buyer', paid: 500, seller: 'seller', messageId: 'm1' });
  assert.equal(first.ok, true, JSON.stringify(first));
  const second = store._refundOneBuyerSync({ buyerUid: 'buyer', paid: 500, seller: 'seller', messageId: 'm2' });
  assert.equal(second.ok, false, 'the second refund inside the window is refused');
  assert.equal(second.reason, 'MONTHLY_LIMIT');
});

test('the takedown sweep still refunds every buyer without the cap', async () => {
  const { store, unlock } = await setup();
  await unlock('m1', 500);
  await unlock('m2', 500);
  const one = await store.refundTakenDownPaidMedia({ messageId: 'm1', sellerUid: 'seller' });
  const two = await store.refundTakenDownPaidMedia({ messageId: 'm2', sellerUid: 'seller' });
  assert.equal(one.refunds.length, 1, JSON.stringify(one));
  assert.equal(two.refunds.length, 1, JSON.stringify(two));
});
