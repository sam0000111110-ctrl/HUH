import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { createCallServer } from '../src/server.js';
import { giftPriceForUser, DEFAULT_GIFT_CATALOG, GIFT_LIMITS } from '../src/gifts.js';

// The gift list publishes what a gift costs this user, and the send path charges it. Both come
// from `giftPriceForUser`, and the app used to recompute the rank discount with its own copy of
// the arithmetic - so a change to the rule could show one price and charge another. These tests
// hold the two numbers together, and the last one fails the build if the arithmetic is ever
// written a second time.
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ledgerSource = fs.readFileSync(path.join(repo, 'backend/src/ledgerStore.js'), 'utf8');
const postgresSource = fs.readFileSync(path.join(repo, 'backend/src/ledger/postgresLedgerStore.js'), 'utf8');

const SENDER = 'gift_sender';
const RECIPIENT = 'gift_recipient';

async function fundedLedger() {
  const ledger = new MemoryLedgerStore({});
  for (const uid of [SENDER, RECIPIENT]) {
    await ledger.creditPlayPurchase({
      uid,
      packageId: 'pkg_10000',
      productId: 'ayer_coins_10000',
      coinsCredited: 10_000,
      priceUsd: 9.99,
      purchaseToken: `ptok_${uid}`
    });
    await ledger.submitAgeVerification({
      uid,
      displayName: uid,
      email: `${uid}@huh.app`,
      dob: '1995-03-15',
      acceptedTermsAt: 1000,
      acceptedPrivacyAt: 1000
    });
    await ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: uid, decision: 'APPROVED' });
  }
  return ledger;
}

test('the discount rule itself: list price, rank discount, never below the floor', () => {
  assert.equal(giftPriceForUser({ listCoinsCost: 50 }), 50);
  assert.equal(giftPriceForUser({ listCoinsCost: 50, discountPercent: 0 }), 50);
  assert.equal(giftPriceForUser({ listCoinsCost: 50, discountPercent: 2 }), 49);
  assert.equal(giftPriceForUser({ listCoinsCost: 50, discountPercent: 10 }), 45);
  assert.equal(giftPriceForUser({ listCoinsCost: 600, discountPercent: 20 }), 480);
  // A price that would round to nothing still costs the floor, not zero.
  assert.equal(giftPriceForUser({ listCoinsCost: 5, discountPercent: 20 }), 4);
  assert.equal(giftPriceForUser({ listCoinsCost: 1, discountPercent: 100 }), GIFT_LIMITS.minCoinsCost);
  // Nonsense in, a safe number out.
  assert.equal(giftPriceForUser({ listCoinsCost: 50, discountPercent: -5 }), 50);
  assert.equal(giftPriceForUser({ listCoinsCost: 50, discountPercent: 'abc' }), 50);
  assert.equal(giftPriceForUser({ listCoinsCost: 0 }), 0);
});

test('the published price is the price the send path charges, at every discount', async () => {
  const ledger = await fundedLedger();
  // The discount the rank system would hand this account. Stubbed so the test is about the two
  // paths agreeing rather than about which tier a fixture account reaches.
  for (const discountPercent of [0, 2, 5, 20]) {
    ledger._giftDiscountPercentFor = () => discountPercent;

    const published = await ledger.getGiftCatalog({ discountPercent: await ledger.getGiftDiscountPercent(SENDER) });
    assert.equal(published.length, DEFAULT_GIFT_CATALOG.length, 'every gift is published');

    for (const gift of published) {
      assert.equal(typeof gift.userCoinsCost, 'number', `${gift.giftId} carries a per-user price`);
      assert.equal(gift.coinsCost, DEFAULT_GIFT_CATALOG.find((g) => g.giftId === gift.giftId).coinsCost, 'the list price is unchanged');

      const sent = await ledger.sendGiftAtomic({
        senderUid: SENDER,
        recipientUid: RECIPIENT,
        giftId: gift.giftId,
        idempotencyKey: `parity_${discountPercent}_${gift.giftId}`
      });
      assert.equal(sent.coinsCost, gift.userCoinsCost, `${gift.giftId} at ${discountPercent}%: shown equals charged`);
      assert.equal(sent.listCoinsCost, gift.coinsCost, 'the charge still reports the list price it came from');
    }
  }
});

test('a discount change moves both numbers together', async () => {
  const ledger = await fundedLedger();
  const priceAt = async (discountPercent) => {
    ledger._giftDiscountPercentFor = () => discountPercent;
    const published = await ledger.getGiftCatalog({ discountPercent: await ledger.getGiftDiscountPercent(SENDER) });
    const gift = published.find((g) => g.giftId === 'gift_rocket');
    const sent = await ledger.sendGiftAtomic({
      senderUid: SENDER,
      recipientUid: RECIPIENT,
      giftId: 'gift_rocket',
      idempotencyKey: `move_${discountPercent}`
    });
    return { published: gift.userCoinsCost, charged: sent.coinsCost };
  };

  const plain = await priceAt(0);
  const discounted = await priceAt(10);
  assert.equal(plain.published, 600);
  assert.equal(plain.charged, 600);
  assert.equal(discounted.published, 540);
  assert.equal(discounted.charged, 540);
  assert.notEqual(discounted.published, plain.published, 'the discount reached the published price');
});

test('the arithmetic is written once: both send paths price through giftPriceForUser', () => {
  // If someone inlines the discount again, the two numbers can drift and nothing else notices.
  const sources = [ledgerSource, postgresSource];
  assert.equal(
    sources.some((source) => /Math\.floor\(\(listCost \* /.test(source)),
    false,
    'the discount arithmetic belongs to giftPriceForUser, not to either store send path'
  );
  const memoryCalls = ledgerSource.match(/giftPriceForUser\(/g) || [];
  const postgresCalls = postgresSource.match(/giftPriceForUser\(/g) || [];
  assert.equal(memoryCalls.length, 2, 'the Memory send and catalog paths both call the shared price helper');
  assert.equal(postgresCalls.length, 2, 'the Postgres send and catalog paths both call the shared price helper');
  assert.equal(memoryCalls.length + postgresCalls.length, 4, 'two send paths and two catalog paths across both stores');
});

test('the route publishes the per-user price and stays public', async () => {
  const ledger = await fundedLedger();
  const { server } = createCallServer({
    env: { LIVEKIT_URL: 'wss://t.local', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's-12345678901234567890' },
    ledger,
    tokenVerifier: async (t) => (t === 'tok_sender' ? { uid: SENDER, name: 'S', email: 's@huh.app', isAdmin: false } : null)
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (token) => {
    const r = await fetch(`${base}/api/gifts`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    return { status: r.status, body: await r.json() };
  };
  try {
    ledger._giftDiscountPercentFor = () => 10;

    // No token: still served, and the price is the list price because there is no user to discount.
    const anon = await get(null);
    assert.equal(anon.status, 200, 'the route stays public');
    assert.equal(anon.body.giftDiscountPercent, 0);
    assert.ok(anon.body.gifts.every((g) => g.userCoinsCost === g.coinsCost));

    // Signed in: the caller's own discount is applied to the number the app will show.
    const mine = await get('tok_sender');
    assert.equal(mine.status, 200);
    assert.equal(mine.body.giftDiscountPercent, 10);
    const rocket = mine.body.gifts.find((g) => g.giftId === 'gift_rocket');
    assert.equal(rocket.coinsCost, 600);
    assert.equal(rocket.userCoinsCost, 540);

    const sent = await ledger.sendGiftAtomic({
      senderUid: SENDER,
      recipientUid: RECIPIENT,
      giftId: 'gift_rocket',
      idempotencyKey: 'route_parity_1'
    });
    assert.equal(sent.coinsCost, rocket.userCoinsCost, 'the app shows what the send path charges');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
