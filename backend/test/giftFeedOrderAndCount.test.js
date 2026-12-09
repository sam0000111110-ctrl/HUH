// Three display defects, all on the memory side, all where the memory store and Postgres answered
// differently for the same gifts: the feed and the profile's recent gifts ordered by insertion
// instead of by when the gift was recorded, and the received count was read off the display log,
// which is capped at 5000 rows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const BASE_MS = 1_700_000_000_000;

async function makeStore() {
  const clock = { value: BASE_MS };
  const store = new MemoryLedgerStore({ nowProvider: () => clock.value });
  for (const uid of ['sender_1', 'recipient_1']) {
    await store.ensureUser({ uid, displayName: uid, email: `${uid}@huh.app` });
    await store.submitAgeVerification({
      uid, displayName: uid, email: `${uid}@huh.app`, dob: '1999-03-15',
      acceptedTermsAt: 1000, acceptedPrivacyAt: 1000
    });
    await store.reviewAgeVerification({ reviewerUid: 'sender_1', targetUid: uid, decision: 'APPROVED' });
  }
  await store.creditPlayPurchase({
    uid: 'sender_1', packageId: 'pkg_test', productId: 'ayer_coins_100', coinsCredited: 200000,
    priceUsd: 800, purchaseToken: 'pt_seed_sender_1'
  });
  return { store, clock };
}

let giftSeq = 0;
// The clock is the store's own, so a backdated row is one the store recorded at that instant rather
// than an array assembled by hand.
async function sendGift(store, giftId) {
  giftSeq += 1;
  return store.sendGiftAtomic({
    senderUid: 'sender_1',
    recipientUid: 'recipient_1',
    giftId,
    idempotencyKey: `k_${giftSeq}_${Math.random().toString(36).slice(2)}`
  });
}

test('the feed is ordered by when a gift was recorded, not by when its row was inserted', async () => {
  const { store, clock } = await makeStore();
  await sendGift(store, 'gift_rose');            // oldest
  clock.value = BASE_MS + 2000;
  await sendGift(store, 'gift_heart');           // newest
  clock.value = BASE_MS + 1000;                  // the clock steps back: this row is backdated
  await sendGift(store, 'gift_crown');           // inserted last, recorded in the middle

  const feed = await store.listGiftFeed({ limit: 3 });
  assert.deepEqual(feed.map((g) => g.giftId), ['gift_heart', 'gift_crown', 'gift_rose']);
});

test('the profile recent gifts are ordered by when they were recorded too', async () => {
  const { store, clock } = await makeStore();
  await sendGift(store, 'gift_rose');
  clock.value = BASE_MS + 2000;
  await sendGift(store, 'gift_heart');
  clock.value = BASE_MS + 1000;
  await sendGift(store, 'gift_crown');

  const profile = await store.getPublicProfile('recipient_1');
  assert.deepEqual(profile.recentGifts.map((g) => g.giftId), ['gift_heart', 'gift_crown', 'gift_rose']);
});

test('the received count is not limited by the size of the display log', async () => {
  const { store, clock } = await makeStore();
  const sent = 5008;
  for (let i = 0; i < sent; i += 1) {
    clock.value = BASE_MS + i * 1000;
    await sendGift(store, 'gift_rose');
  }
  const profile = await store.getPublicProfile('recipient_1');
  assert.equal(profile.giftsReceivedCount, sent);
  // The display log keeps its bound; only the count stops depending on it.
  const feed = await store.listGiftFeed({ limit: 50 });
  assert.equal(feed.length, 50);
});

test('the received count is lifetime, not the day it was received', async () => {
  const { store, clock } = await makeStore();
  await sendGift(store, 'gift_rose');
  // The activity counters behind rank are keyed by day. A count read from one day's row would
  // answer 1 here and would pass every case that keeps the gifts inside a single UTC day, so this
  // gift is sent after the clock has stepped a day and a bit.
  clock.value = BASE_MS + 25 * 60 * 60 * 1000;
  await sendGift(store, 'gift_heart');

  const profile = await store.getPublicProfile('recipient_1');
  assert.equal(profile.giftsReceivedCount, 2);
  assert.equal(profile.recentGifts.length, 2);
});

test('the received count and the recent gifts agree when a gift is not public', async () => {
  const { store, clock } = await makeStore();
  await sendGift(store, 'gift_rose');
  await sendGift(store, 'gift_heart');
  clock.value = BASE_MS + 1000;
  // The two writes `sendGiftAtomic` makes for one gift (ledgerStore.js:2921-2930), with visibility
  // off: the activity counter rank reads, and the event the feed reads. No route sets visibility
  // today, and the point of the case is what the read side does once one does.
  store._recordActivitySync({ uid: 'recipient_1', activityType: 'GIFT_RECEIVED', count: 1 });
  store._recordGiftEventSync({
    senderUid: 'sender_1',
    recipientUid: 'recipient_1',
    giftId: 'gift_crown',
    giftName: 'Crown',
    coinsCost: 500,
    isPublic: false
  });

  const profile = await store.getPublicProfile('recipient_1');
  // One number and one list, so one predicate: the count is the two gifts the list can show, not
  // the three that were received.
  assert.equal(profile.giftsReceivedCount, 2);
  assert.equal(profile.recentGifts.length, 2);
  assert.equal(profile.recentGifts.some((g) => g.giftId === 'gift_crown'), false);
  const feed = await store.listGiftFeed({ limit: 10 });
  assert.equal(feed.some((g) => g.giftId === 'gift_crown'), false);
});
