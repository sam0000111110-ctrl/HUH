import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

// D4: a paid image whose seller deleted their account must not be buyable.
//
// The unlock charge is a gift whose recipient is the seller, and the gift path skips its
// recipient-exists check for `allowMediaUnlock` because a seller who has never been paid has no
// ledger row yet. That exception also let a *deleted* seller keep selling: the buyer was charged,
// and the coins landed in an account nobody can sign into. These tests pin the refusal and the two
// behaviours that must not change with it.

async function approve(store, uid) {
  await store.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
}

async function setup() {
  const store = new MemoryLedgerStore({
    nowProvider: () => 1_750_000_000_000,
    env: {
      BANK_ENCRYPTION_KEY: 'k'.repeat(32),
      FIRST_PURCHASE_BONUS_PERCENT: '0',
      RANK_GIFT_DISCOUNT_ENABLED: 'false',
      PAYOUT_SETTLEMENT_HOLD_HOURS: '0'
    }
  });
  for (const uid of ['seller', 'buyerA']) await approve(store, uid);
  let n = 0;
  const fund = (uid, coins) => store.creditPlayPurchase({
    uid, packageId: 'pkg_x', productId: 'ayer_coins_100', coinsCredited: coins, priceUsd: 1, purchaseToken: `pt_${uid}_${n++}`
  });
  const unlock = (buyer, recipient, msg, price) => store.sendGiftAtomic({
    senderUid: buyer, recipientUid: recipient, giftId: `media_${msg}`, giftName: 'x', coinsCost: price,
    idempotencyKey: `unlock_${msg}_${buyer}`, allowMediaUnlock: true
  });
  const balance = async (uid) => (await store.ensureUser({ uid })).wallet.pointsBalance;
  return { store, fund, unlock, balance };
}

test('a paid image from a deleted seller is refused and the buyer is not charged', async () => {
  const { store, fund, unlock, balance } = await setup();
  await fund('buyerA', 500);
  await fund('seller', 100);
  const before = await balance('buyerA');

  await store.deleteUserAccount({ uid: 'seller' });

  await assert.rejects(
    () => unlock('buyerA', 'seller', 'm1', 120),
    (err) => {
      assert.equal(err.code, 'SELLER_ACCOUNT_DELETED');
      assert.equal(err.statusCode, 409);
      return true;
    }
  );
  assert.equal(await balance('buyerA'), before, 'a refused unlock must not move the buyer\'s coins');
  const seller = store.users.get('seller');
  assert.ok(seller.deletedAt, 'the seller row stays deleted');
});

test('a seller with no ledger row is still buyable (the exception the paid-media path needs)', async () => {
  const { fund, unlock, balance } = await setup();
  await fund('buyerA', 500);
  const before = await balance('buyerA');

  const res = await unlock('buyerA', 'seller_never_paid', 'm2', 120);

  assert.equal(res.duplicate, false);
  assert.equal(await balance('buyerA'), before - 120, 'an existing seller with no row still gets charged for');
});

test('a normal gift to a deleted recipient is still RECIPIENT_NOT_FOUND', async () => {
  const { store, fund } = await setup();
  await fund('buyerA', 500);
  await fund('seller', 100);
  await store.deleteUserAccount({ uid: 'seller' });

  await assert.rejects(
    () => store.sendGiftAtomic({
      senderUid: 'buyerA', recipientUid: 'seller', giftId: 'gift_rose', idempotencyKey: 'gift_1_buyerA'
    }),
    (err) => {
      assert.equal(err.code, 'RECIPIENT_NOT_FOUND');
      assert.equal(err.statusCode, 404);
      return true;
    }
  );
});
