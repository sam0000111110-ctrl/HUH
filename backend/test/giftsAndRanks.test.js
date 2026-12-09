// Paid gifts and account ranks: the catalog is data the admin owns, prices are enforced by
// the server, gifts become visible publicly, and a rank is computed from what the account
// actually did.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore, SERVER_GIFT_CATALOG } from '../src/ledgerStore.js';
import { DEFAULT_GIFT_CATALOG, normalizeGiftCatalog } from '../src/gifts.js';
import { computeRankScore, resolveRankTier, validateRankTiers, DEFAULT_RANK_TIERS } from '../src/ranks.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

function startTestServer() {
  const nowMsRef = { value: 1_760_000_000_000 };
  const ledger = new MemoryLedgerStore({ nowProvider: () => nowMsRef.value });
  // Authority lives in the ledger, so the fixture puts the admin role there rather than on a token.
  seedLedgerAdminRolesSync(ledger, { admin_1: 'SUPER_ADMIN' });
  const env = {
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    ANDROID_PACKAGE_NAME: 'com.aistudio.ayer.live',
    ADMIN_UIDS: 'admin_1',
    PAID_MEDIA_ENABLED: 'true',
    BANK_ENCRYPTION_KEY: 'b'.repeat(64)
  };
  const tokenVerifier = async (token) => {
    if (token.startsWith('u:')) {
      const uid = token.slice(2);
      return { uid, name: uid, email: `${uid}@example.com`, isAdmin: uid === 'admin_1' };
    }
    return null;
  };
  const playBillingVerifier = async ({ productId, purchaseToken, expectedObfuscatedAccountId }) => ({
    orderId: `GPA.${purchaseToken.slice(0, 8)}`,
    purchaseState: 0,
    acknowledged: true,
    obfuscatedExternalAccountId: expectedObfuscatedAccountId || null,
    verificationSource: 'mock_google_play_v3_verifier',
    productId
  });
  const { server } = createCallServer({ env, ledger, tokenVerifier, playBillingVerifier });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        ledger,
        nowMsRef,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

async function api(baseUrl, method, path, token, body = null) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body !== null ? { body: JSON.stringify(body) } : {})
  });
  return { status: res.status, json: await res.json() };
}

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

async function topUp(srv, uid, token) {
  const res = await api(srv.baseUrl, 'POST', '/api/billing/verify-play-purchase', `u:${uid}`, {
    packageName: 'com.aistudio.ayer.live',
    productId: 'ayer_coins_100',
    purchaseToken: token
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  return res.json;
}

test('the shipped gift catalog matches the legacy prices and is served publicly', async () => {
  const srv = await startTestServer();
  try {
    const res = await api(srv.baseUrl, 'GET', '/api/gifts', null);
    assert.equal(res.status, 200);
    assert.equal(res.json.gifts.length, DEFAULT_GIFT_CATALOG.length);
    for (const gift of res.json.gifts) {
      assert.equal(gift.coinsCost, SERVER_GIFT_CATALOG[gift.giftId].coinsCost);
      // The client needs the slots to play the animation and the sound.
      assert.ok(gift.animationKey && gift.soundKey, `${gift.giftId} is missing asset keys`);
    }
    const legacy = await api(srv.baseUrl, 'GET', '/api/wallet/gifts', 'u:anyone');
    assert.deepEqual(legacy.json.gifts.map((g) => g.giftId), res.json.gifts.map((g) => g.giftId));
  } finally {
    await srv.close();
  }
});

test('an admin repricing a gift is enforced immediately, and only admins may do it', async () => {
  const srv = await startTestServer();
  try {
    await approveAdult(srv.ledger, 'buyer');
    await approveAdult(srv.ledger, 'seller');
    await topUp(srv, 'buyer', 'pt_gift_reprice');

    const notAdmin = await api(srv.baseUrl, 'PUT', '/api/admin/gifts', 'u:buyer', {
      gifts: [{ giftId: 'gift_rose', name: 'وردة', coinsCost: 1 }]
    });
    assert.equal(notAdmin.status, 403);

    const catalog = (await api(srv.baseUrl, 'GET', '/api/admin/gifts', 'u:admin_1')).json.gifts;
    const repriced = catalog.map((g) => (g.giftId === 'gift_rose' ? { ...g, coinsCost: 40 } : g));
    const put = await api(srv.baseUrl, 'PUT', '/api/admin/gifts', 'u:admin_1', { gifts: repriced });
    assert.equal(put.status, 200);

    // The old price no longer buys it.
    const oldPrice = await api(srv.baseUrl, 'POST', '/api/wallet/gift', 'u:buyer', {
      recipientUid: 'seller',
      giftId: 'gift_rose',
      coinsCost: 5,
      idempotencyKey: 'reprice_old'
    });
    assert.equal(oldPrice.status, 400);
    assert.equal(oldPrice.json.error, 'GIFT_PRICE_MISMATCH');
    assert.equal(oldPrice.json.details.expectedCoinsCost, 40);

    const newPrice = await api(srv.baseUrl, 'POST', '/api/wallet/gift', 'u:buyer', {
      recipientUid: 'seller',
      giftId: 'gift_rose',
      coinsCost: 40,
      idempotencyKey: 'reprice_new'
    });
    assert.equal(newPrice.status, 200);
    assert.equal(newPrice.json.coinsCost, 40);

    // The public catalog shows the new price too.
    const publicCatalog = (await api(srv.baseUrl, 'GET', '/api/gifts', null)).json.gifts;
    assert.equal(publicCatalog.find((g) => g.giftId === 'gift_rose').coinsCost, 40);
  } finally {
    await srv.close();
  }
});

test('a deactivated gift disappears from the catalog and cannot be sent', async () => {
  const srv = await startTestServer();
  try {
    await approveAdult(srv.ledger, 'buyer');
    await approveAdult(srv.ledger, 'seller');
    await topUp(srv, 'buyer', 'pt_gift_deactivate');

    const catalog = (await api(srv.baseUrl, 'GET', '/api/admin/gifts', 'u:admin_1')).json.gifts;
    const updated = catalog.map((g) => (g.giftId === 'gift_rocket' ? { ...g, isActive: false } : g));
    assert.equal((await api(srv.baseUrl, 'PUT', '/api/admin/gifts', 'u:admin_1', { gifts: updated })).status, 200);

    const publicCatalog = (await api(srv.baseUrl, 'GET', '/api/gifts', null)).json.gifts;
    assert.equal(publicCatalog.some((g) => g.giftId === 'gift_rocket'), false);

    const send = await api(srv.baseUrl, 'POST', '/api/wallet/gift', 'u:buyer', {
      recipientUid: 'seller',
      giftId: 'gift_rocket',
      coinsCost: 600,
      idempotencyKey: 'inactive_gift'
    });
    assert.equal(send.status, 400);
    assert.equal(send.json.error, 'GIFT_UNAVAILABLE');
  } finally {
    await srv.close();
  }
});

test('a sent gift shows up in the public feed and on the recipient profile', async () => {
  const srv = await startTestServer();
  try {
    await approveAdult(srv.ledger, 'buyer');
    await approveAdult(srv.ledger, 'seller');
    await topUp(srv, 'buyer', 'pt_gift_feed');

    const sent = await api(srv.baseUrl, 'POST', '/api/wallet/gift', 'u:buyer', {
      recipientUid: 'seller',
      giftId: 'gift_crown',
      coinsCost: SERVER_GIFT_CATALOG.gift_crown.coinsCost,
      idempotencyKey: 'feed_gift_1'
    });
    assert.equal(sent.status, 200);

    const feed = await api(srv.baseUrl, 'GET', '/api/gifts/feed', null);
    assert.equal(feed.status, 200);
    const entry = feed.json.gifts[0];
    assert.equal(entry.giftId, 'gift_crown');
    assert.equal(entry.senderUid, 'buyer');
    assert.equal(entry.recipientUid, 'seller');
    assert.ok(entry.giftName.length > 0);

    const anon = await api(srv.baseUrl, 'GET', '/api/users/seller/public', null);
    assert.equal(anon.status, 401, 'a public profile needs a signed-in caller');
    const profile = await api(srv.baseUrl, 'GET', '/api/users/seller/public', 'u:buyer');
    assert.equal(profile.status, 200);
    assert.equal(profile.json.giftsReceivedCount, 1);
    assert.equal(profile.json.recentGifts[0].giftId, 'gift_crown');
    assert.ok(profile.json.rank.tier, 'a profile always has a rank');
    // A public profile carries nothing private.
    const serialized = JSON.stringify(profile.json);
    assert.equal(serialized.includes('@example.com'), false);
    assert.equal(serialized.includes('pointsBalance'), false);
  } finally {
    await srv.close();
  }
});

test('a rank rises with purchases, spending and activity, and the tier follows the score', async () => {
  const srv = await startTestServer();
  try {
    await approveAdult(srv.ledger, 'ranker');
    const before = await api(srv.baseUrl, 'GET', '/api/ranks/me', 'u:ranker');
    assert.equal(before.status, 200);
    assert.equal(before.json.rank.tier, 'BRONZE');
    assert.ok(Array.isArray(before.json.tiers) && before.json.tiers.length >= 2);

    // Buy coins: purchasedCoins counts.
    await topUp(srv, 'ranker', 'pt_rank_buy');
    const afterBuy = await api(srv.baseUrl, 'GET', '/api/ranks/me', 'u:ranker');
    assert.ok(afterBuy.json.rank.score > before.json.rank.score);

    // Spend coins: spentCoins counts, weighted higher than a purchase coin.
    await api(srv.baseUrl, 'POST', '/api/wallet/spend', 'u:ranker', {
      amount: 3,
      entryType: 'MATCH_SPEND',
      idempotencyKey: 'rank_spend_1'
    });
    const afterSpend = await api(srv.baseUrl, 'GET', '/api/ranks/me', 'u:ranker');
    assert.ok(afterSpend.json.rank.score > afterBuy.json.rank.score);

    // Server-recorded activity counts too.
    await srv.ledger.recordServerActivity({ uid: 'ranker', activityType: 'MATCH_COMPLETED', count: 5 });
    const afterActivity = await api(srv.baseUrl, 'GET', '/api/ranks/me', 'u:ranker');
    assert.ok(afterActivity.json.rank.score > afterSpend.json.rank.score);
    assert.equal(afterActivity.json.rank.inputs.callsCompleted, 5);
  } finally {
    await srv.close();
  }
});

test('rank tiers are admin data: valid tables are accepted, broken ones are refused', async () => {
  const srv = await startTestServer();
  try {
    const current = (await api(srv.baseUrl, 'GET', '/api/admin/ranks/tiers', 'u:admin_1')).json.tiers;
    assert.equal(current.length, DEFAULT_RANK_TIERS.length);

    const cheaper = current.map((t) => (t.tier === 'SILVER' ? { ...t, minScore: 50 } : t));
    const put = await api(srv.baseUrl, 'PUT', '/api/admin/ranks/tiers', 'u:admin_1', { tiers: cheaper });
    assert.equal(put.status, 200);
    assert.equal(put.json.tiers.find((t) => t.tier === 'SILVER').minScore, 50);

    const notAdmin = await api(srv.baseUrl, 'PUT', '/api/admin/ranks/tiers', 'u:someone', { tiers: cheaper });
    assert.equal(notAdmin.status, 403);

    // The first tier must start at zero, or nothing would ever be ranked.
    const broken = current.map((t) => (t.tier === 'BRONZE' ? { ...t, minScore: 10 } : t));
    const bad = await api(srv.baseUrl, 'PUT', '/api/admin/ranks/tiers', 'u:admin_1', { tiers: broken });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error, 'INVALID_RANK_TIERS');
  } finally {
    await srv.close();
  }
});

test('the scoring helpers are pure and the catalog validation is strict', () => {
  assert.equal(computeRankScore({}), 0);
  assert.equal(computeRankScore({ purchasedCoins: 100 }), 100);
  assert.equal(computeRankScore({ spentCoins: 100 }), 200);
  assert.equal(computeRankScore({ purchasedCoins: -5, spentCoins: 'x' }), 0);
  assert.equal(resolveRankTier(0).tier, 'BRONZE');
  assert.equal(resolveRankTier(600).tier, 'SILVER');
  assert.equal(resolveRankTier(999_999).tier, 'LEGEND');
  assert.equal(resolveRankTier(999_999).progress, 1);

  assert.throws(() => normalizeGiftCatalog([]), /EMPTY_GIFT_CATALOG/);
  assert.throws(() => normalizeGiftCatalog([{ giftId: 'x', name: 'n', coinsCost: 1 }]), /INVALID_GIFT_ID/);
  assert.throws(() => normalizeGiftCatalog([{ giftId: 'gift_x', name: '', coinsCost: 1 }]), /INVALID_GIFT_NAME/);
  assert.throws(() => normalizeGiftCatalog([{ giftId: 'gift_x', name: 'n', coinsCost: 0 }]), /INVALID_GIFT_PRICE/);
  assert.throws(
    () => normalizeGiftCatalog([{ giftId: 'gift_x', name: 'n', coinsCost: 1, isActive: false }]),
    /NO_ACTIVE_GIFTS/
  );
  assert.throws(
    () =>
      normalizeGiftCatalog([
        { giftId: 'gift_x', name: 'n', coinsCost: 1 },
        { giftId: 'gift_x', name: 'n2', coinsCost: 2 }
      ]),
    /DUPLICATE_GIFT_ID/
  );
  assert.throws(() => validateRankTiers([]), /EMPTY_RANK_TIERS/);
  assert.throws(() => validateRankTiers([{ tier: 'ABC', name: 'a', minScore: 5 }]), /FIRST_TIER_MUST_START_AT_ZERO/);
});
