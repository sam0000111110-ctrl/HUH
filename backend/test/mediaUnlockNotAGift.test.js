// A private paid-content unlock is a purchase, not a gift.
//
// sendGiftAtomic records a gift event and GIFT_SENT / GIFT_RECEIVED activity for every charge it
// makes, and the media unlock goes through the same call. Nothing passed a "not public" flag, so a
// private unlock landed in listGiftFeed and in the seller's public profile with both names on it,
// and it pushed the seller up the rank ladder on giftsReceived for money that was never a gift.
//
// The purchase keeps its own ledger rows; what it must not leave behind is a gift event or gift
// activity. These tests pin both, and pin that a real gift is still recorded.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, createLedgerStore } from '../src/ledgerStore.js';

const env = {
  BANK_ENCRYPTION_KEY: 'k'.repeat(32),
  FIRST_PURCHASE_BONUS_PERCENT: '0',
  RANK_GIFT_DISCOUNT_ENABLED: 'false',
  PAYOUT_SETTLEMENT_HOLD_HOURS: '0'
};


async function funded(store, buyer, seller, coins = 500) {
  for (const uid of [buyer, seller]) {
    await store.submitAgeVerification({ uid, displayName: uid === buyer ? 'Buyer One' : 'Seller One', email: `${uid}@e.com`, dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
    await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
  }
  await store.creditPlayPurchase({
    uid: buyer, packageId: 'p', productId: 'x', coinsCredited: coins,
    priceUsd: coins / 100, purchaseToken: `pt_${buyer}_${Date.now()}`, purchaseState: 1, acknowledged: true
  });
}

const unlock = (store, buyer, seller, messageId) => store.sendGiftAtomic({
  senderUid: buyer, recipientUid: seller, giftId: `media_${messageId}`,
  coinsCost: 100, idempotencyKey: `media_unlock_${messageId}`, allowMediaUnlock: true
});

test('a private unlock leaves nothing on the feed or the seller profile', async () => {
  const store = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000, env });
  await funded(store, 'buyer_1', 'seller_1');
  const before = (await store.getWalletSummary('seller_1')).wallet;

  const charge = await unlock(store, 'buyer_1', 'seller_1', 'msg_abc');
  assert.equal(charge.coinsCost, 100, 'the purchase itself still happens');
  const after = (await store.getWalletSummary('seller_1')).wallet;
  assert.equal(after.hostEarningsCoins, before.hostEarningsCoins + charge.recipientEarningsAdded, 'and the seller is still paid');

  const feed = await store.listGiftFeed({ limit: 10 });
  assert.equal(feed.length, 0, `no feed entry for a private unlock: ${JSON.stringify(feed)}`);

  const profile = await store.getPublicProfile('seller_1');
  assert.equal(profile.giftsReceivedCount, 0);
  assert.equal(profile.recentGifts.length, 0);

  const sellerRank = await store.getUserRank('seller_1');
  assert.equal(sellerRank.inputs.giftsReceived, 0, 'an unlock does not rank the seller as a gift recipient');
  const buyerRank = await store.getUserRank('buyer_1');
  assert.equal(buyerRank.inputs.giftsSent, 0, 'and it is not a gift the buyer sent');
});

test('a real gift after an unlock is recorded, and the unlock still is not', async () => {
  const store = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000, env });
  await funded(store, 'buyer_1', 'seller_1');
  await unlock(store, 'buyer_1', 'seller_1', 'msg_abc');
  const real = await store.sendGiftAtomic({ senderUid: 'buyer_1', recipientUid: 'seller_1', giftId: 'gift_rose', idempotencyKey: 'real_gift_1' });
  assert.ok(real.coinsCost > 0);

  const feed = await store.listGiftFeed({ limit: 10 });
  assert.equal(feed.length, 1, JSON.stringify(feed));
  assert.equal(feed[0].senderName, 'Buyer One');
  assert.equal(feed[0].recipientName, 'Seller One');
  assert.equal(feed[0].giftId, 'gift_rose');

  const profile = await store.getPublicProfile('seller_1');
  assert.equal(profile.giftsReceivedCount, 1);
  assert.equal(profile.recentGifts.length, 1);
});

test('the Postgres store does not record a gift event or gift activity for an unlock', { skip: process.env.AUDIT_PG_URL || process.env.DATABASE_URL ? false : 'no Postgres configured (set AUDIT_PG_URL)' }, async () => {
  const url = process.env.AUDIT_PG_URL || process.env.DATABASE_URL;
  const store = await createLedgerStore({ ...process.env, ...env, DATABASE_URL: url, NODE_ENV: 'test' });
  const stamp = `${process.pid}_${Date.now().toString(36)}`;
  const buyer = `leak_buyer_${stamp}`;
  const seller = `leak_seller_${stamp}`;
  await funded(store, buyer, seller);
  await unlock(store, buyer, seller, `msg_${stamp}`);

  const events = await store.pool.query(
    `SELECT count(*)::int AS n FROM gift_events WHERE sender_uid = $1 OR recipient_uid = $2`,
    [buyer, seller]
  );
  assert.equal(events.rows[0].n, 0, 'no gift event row for a private unlock');

  const activity = await store.pool.query(
    `SELECT activity_type, activity_count FROM daily_activity_counters WHERE uid = ANY($1::text[])`,
    [[buyer, seller]]
  );
  assert.equal(activity.rows.length, 0, `no gift activity for an unlock: ${JSON.stringify(activity.rows)}`);

  const profile = await store.getPublicProfile(seller);
  assert.equal(profile.giftsReceivedCount, 0);
  assert.equal(profile.recentGifts.length, 0);
});
