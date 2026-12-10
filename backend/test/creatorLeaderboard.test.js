// The leaderboard card used to be fed by a single row the app built from the user's own balance:
// the account was shown at rank 1 with a number nothing had computed. These tests hold the
// replacement to the rule that made the old one wrong - every number on the card comes from the
// server's own rank score, and a position exists only for an account that actually scored.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { LEADERBOARD_LIMITS } from '../src/ranks.js';
import { ensureTestReviewer } from './helpers/ledgerAdminRoles.js';

const iso = () => new Date().toISOString();

async function makeStore() {
  const store = new MemoryLedgerStore({
    env: { FIRST_PURCHASE_BONUS_PERCENT: '0', RANK_GIFT_DISCOUNT_ENABLED: 'true' }
  });
  await store.init();
  return store;
}

async function withCoins(store, uid, coins) {
  await store.submitAgeVerification({
    uid, displayName: uid, email: `${uid}@example.com`, dob: '1990-01-01',
    acceptedTermsAt: iso(), acceptedPrivacyAt: iso()
  });
  await store.reviewAgeVerification({ reviewerUid: 'audit_admin', targetUid: uid, decision: 'APPROVED' });
  await store.creditPlayPurchase({
    uid, packageId: 'com.ayer.pkg', productId: 'coins_pack', coinsCredited: coins,
    priceUsd: 1, purchaseToken: `tok_${uid}`, orderId: `ord_${uid}`, purchaseState: 1, acknowledged: true
  });
  return uid;
}

test('a store with nobody ranked returns no positions and says so', async () => {
  const store = await makeStore();
  const board = await store.getCreatorLeaderboard({ limit: 20, viewerUid: 'nobody' });
  assert.deepEqual(board.entries, []);
  assert.equal(board.totalRanked, 0);
  assert.equal(board.rankable, false);
  assert.equal(board.minimumRequired, LEADERBOARD_LIMITS.minimumRanked);
  assert.equal(board.me, null);
});

test('positions follow the score, and the viewer gets a position outside the page', async () => {
  const store = await makeStore();
  await withCoins(store, 'top_1', 1000);
  await withCoins(store, 'top_2', 600);
  const viewer = await withCoins(store, 'viewer_3', 100);

  const page = await store.getCreatorLeaderboard({ limit: 2, viewerUid: viewer });
  assert.equal(page.entries.length, 2);
  assert.deepEqual(page.entries.map((e) => e.position), [1, 2]);
  assert.deepEqual(page.entries.map((e) => e.uid), ['top_1', 'top_2']);
  // The viewer is third, so they are not on the page - but the card still knows where they are.
  assert.equal(page.entries.some((e) => e.uid === viewer), false);
  assert.equal(page.me.uid, viewer);
  assert.equal(page.me.position, 3);
  assert.equal(page.totalRanked, 3);
  assert.equal(page.rankable, true);
});

test('an account that has done nothing is not ranked, however long it has existed', async () => {
  const store = await makeStore();
  await withCoins(store, 'real_1', 200);
  // A wallet exists as soon as the account is touched; a zero score must not earn a position.
  await store.getWalletSummary('idle_1');
  const board = await store.getCreatorLeaderboard({ limit: 20, viewerUid: 'idle_1' });
  assert.deepEqual(board.entries.map((e) => e.uid), ['real_1']);
  assert.equal(board.totalRanked, 1);
  assert.equal(board.me, null);
});

test('spending raises the score above a bare purchase of the same size', async () => {
  const store = await makeStore();
  await withCoins(store, 'holder_1', 500);
  await withCoins(store, 'spender_1', 500);
  await store.spendCoins({
    uid: 'spender_1', amount: 100, entryType: 'MATCH_SPEND',
    description: 'audit spend', idempotencyKey: 'spend_1', fromClient: false
  });
  const board = await store.getCreatorLeaderboard({ limit: 10, viewerUid: null });
  assert.equal(board.entries[0].uid, 'spender_1');
  assert.ok(board.entries[0].score > board.entries[1].score);
});

test('a private profile and a suspended account are never listed', async () => {
  const store = await makeStore();
  await withCoins(store, 'public_1', 400);
  await withCoins(store, 'private_1', 900);
  await withCoins(store, 'suspended_1', 800);
  store.users.get('private_1').profileVisibility = 'PRIVATE';
  await ensureTestReviewer(store, 'audit_admin');
  await store.setUserStatus({ reviewerUid: 'audit_admin', targetUid: 'suspended_1', status: 'SUSPENDED', reason: 'audit' });

  const board = await store.getCreatorLeaderboard({ limit: 20, viewerUid: 'private_1' });
  assert.deepEqual(board.entries.map((e) => e.uid), ['public_1']);
  assert.equal(board.totalRanked, 1);
  // A private account asking for the board still learns nothing about its own position.
  assert.equal(board.me, null);
});

test('the page size is bounded whatever the caller asks for', async () => {
  const store = await makeStore();
  for (let i = 0; i < 4; i += 1) await withCoins(store, `user_${i}`, 100 * (i + 1));

  const huge = await store.getCreatorLeaderboard({ limit: 100000, viewerUid: null });
  assert.equal(huge.entries.length, Math.min(4, LEADERBOARD_LIMITS.maxLimit));
  const zero = await store.getCreatorLeaderboard({ limit: 0, viewerUid: null });
  assert.equal(zero.entries.length, 4);
  const junk = await store.getCreatorLeaderboard({ limit: 'abc', viewerUid: null });
  assert.equal(junk.entries.length, 4);
});

test('a row carries only values the server holds: no follower count, no live badge', async () => {
  const store = await makeStore();
  await withCoins(store, 'shape_1', 250);
  const board = await store.getCreatorLeaderboard({ limit: 5, viewerUid: 'shape_1' });
  const keys = Object.keys(board.entries[0]).sort();
  assert.deepEqual(keys, ['countryCode', 'displayName', 'position', 'score', 'tier', 'tierName', 'tierNameEn', 'uid']);
  assert.equal(board.entries[0].position, 1);
  assert.equal(board.entries[0].tier, 'BRONZE');
  assert.equal(board.me.position, 1);
});

test('ties are ordered by uid so two readers see the same page', async () => {
  const store = await makeStore();
  await withCoins(store, 'tie_b', 300);
  await withCoins(store, 'tie_a', 300);
  const first = await store.getCreatorLeaderboard({ limit: 10, viewerUid: null });
  const second = await store.getCreatorLeaderboard({ limit: 10, viewerUid: null });
  assert.deepEqual(first.entries.map((e) => e.uid), ['tie_a', 'tie_b']);
  assert.deepEqual(second.entries.map((e) => e.uid), ['tie_a', 'tie_b']);
});
