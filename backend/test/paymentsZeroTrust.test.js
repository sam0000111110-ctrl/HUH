// Zero-trust checks for the money surface: the server prices every spend, the client's
// number is only ever compared, and nothing a request body says can move coins it did
// not pay for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore, SERVER_GIFT_CATALOG } from '../src/ledgerStore.js';
import { resolveClientSpendPrice } from '../src/spendPricing.js';

function startTestServer() {
  const nowMsRef = { value: 1_760_000_000_000 };
  const ledger = new MemoryLedgerStore({ nowProvider: () => nowMsRef.value });
  const env = {
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    ANDROID_PACKAGE_NAME: 'com.aistudio.ayer.live',
    ADMIN_UIDS: 'admin_1',
    PAYOUTS_ENABLED: 'true',
    PAID_MEDIA_ENABLED: 'true',
    BANK_ENCRYPTION_KEY: 'a'.repeat(64)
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
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        ledger,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

async function api(baseUrl, method, path, token, body = null) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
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
  assert.equal(res.status, 200, `top-up failed: ${JSON.stringify(res.json)}`);
  return res.json;
}

test('the server prices a spend and refuses a client amount that disagrees', async () => {
  const srv = await startTestServer();
  try {
    await approveAdult(srv.ledger, 'payer');
    const wallet = await topUp(srv, 'payer', 'pt_zt_001');
    const startingBalance = wallet.wallet.pointsBalance;

    // 1 coin for a 3-coin VIDEO match: refused, and nothing moves.
    const cheap = await api(srv.baseUrl, 'POST', '/api/wallet/spend', 'u:payer', {
      amount: 1,
      entryType: 'MATCH_SPEND',
      idempotencyKey: 'zt_cheap_match'
    });
    assert.equal(cheap.status, 400);
    assert.equal(cheap.json.error, 'SPEND_PRICE_MISMATCH');
    assert.equal(cheap.json.details.expectedAmount, 3);

    const summary = await api(srv.baseUrl, 'GET', '/api/wallet/summary', 'u:payer');
    assert.equal(summary.json.wallet.pointsBalance, startingBalance, 'a refused spend must not touch the balance');
  } finally {
    await srv.close();
  }
});

test('a matching amount is charged exactly once and the price comes from the server', async () => {
  const srv = await startTestServer();
  try {
    await approveAdult(srv.ledger, 'payer');
    const wallet = await topUp(srv, 'payer', 'pt_zt_002');
    const start = wallet.wallet.pointsBalance;

    const ok = await api(srv.baseUrl, 'POST', '/api/wallet/spend', 'u:payer', {
      amount: 3,
      entryType: 'MATCH_SPEND',
      idempotencyKey: 'zt_ok_match'
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.wallet.pointsBalance, start - 3);

    // Same key again: no second charge.
    const replay = await api(srv.baseUrl, 'POST', '/api/wallet/spend', 'u:payer', {
      amount: 3,
      entryType: 'MATCH_SPEND',
      idempotencyKey: 'zt_ok_match'
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.json.wallet.pointsBalance, start - 3);
  } finally {
    await srv.close();
  }
});

test('a client that omits the amount is charged the server price, and filters raise it', async () => {
  const srv = await startTestServer();
  try {
    await approveAdult(srv.ledger, 'payer');
    const wallet = await topUp(srv, 'payer', 'pt_zt_003');
    const start = wallet.wallet.pointsBalance;

    // No amount at all: the server still knows the price (VIDEO = 3).
    const noAmount = await api(srv.baseUrl, 'POST', '/api/wallet/spend', 'u:payer', {
      entryType: 'MATCH_SPEND',
      idempotencyKey: 'zt_no_amount'
    });
    assert.equal(noAmount.status, 200);
    assert.equal(noAmount.json.wallet.pointsBalance, start - 3);

    // A text match is cheaper, a filtered video match is dearer, both server-side.
    const text = await api(srv.baseUrl, 'POST', '/api/wallet/spend', 'u:payer', {
      entryType: 'MATCH_SPEND',
      chatType: 'TEXT',
      idempotencyKey: 'zt_text_match'
    });
    assert.equal(text.status, 200);
    assert.equal(text.json.wallet.pointsBalance, start - 4);

    const filtered = await api(srv.baseUrl, 'POST', '/api/wallet/spend', 'u:payer', {
      entryType: 'MATCH_SPEND',
      chatType: 'VIDEO',
      genderFilter: 'FEMALE',
      countryFilter: 'EG',
      idempotencyKey: 'zt_filtered_match'
    });
    assert.equal(filtered.status, 200);
    assert.equal(filtered.json.wallet.pointsBalance, start - 11);
  } finally {
    await srv.close();
  }
});

test('an unpriced or server-only entry type cannot be spent from the app', async () => {
  const srv = await startTestServer();
  try {
    await approveAdult(srv.ledger, 'payer');
    const wallet = await topUp(srv, 'payer', 'pt_zt_004');
    const start = wallet.wallet.pointsBalance;

    // The boost is priced now, so a claim below the server price is a mismatch, not a purchase.
    const boostCheap = await api(srv.baseUrl, 'POST', '/api/wallet/spend', 'u:payer', {
      amount: 1,
      entryType: 'BOOST_PROFILE',
      idempotencyKey: 'zt_boost_cheap'
    });
    assert.equal(boostCheap.status, 400);
    assert.equal(boostCheap.json.error, 'SPEND_PRICE_MISMATCH');

    const callCharge = await api(srv.baseUrl, 'POST', '/api/wallet/spend', 'u:payer', {
      amount: 1,
      entryType: 'CALL_MINUTE_CHARGE',
      idempotencyKey: 'zt_call_charge'
    });
    assert.equal(callCharge.status, 400);
    assert.equal(callCharge.json.error, 'INVALID_ENTRY_TYPE');

    const giftSent = await api(srv.baseUrl, 'POST', '/api/wallet/spend', 'u:payer', {
      amount: 1,
      entryType: 'GIFT_SENT',
      idempotencyKey: 'zt_gift_sent'
    });
    assert.equal(giftSent.status, 400);

    const summary = await api(srv.baseUrl, 'GET', '/api/wallet/summary', 'u:payer');
    assert.equal(summary.json.wallet.pointsBalance, start, 'no refused entry type may move coins');
  } finally {
    await srv.close();
  }
});

test('a gift cannot be bought below the server catalog price', async () => {
  const srv = await startTestServer();
  try {
    await approveAdult(srv.ledger, 'buyer');
    await approveAdult(srv.ledger, 'seller');
    const wallet = await topUp(srv, 'buyer', 'pt_zt_005');
    const start = wallet.wallet.pointsBalance;
    const rocket = SERVER_GIFT_CATALOG.gift_rocket;

    const cheap = await api(srv.baseUrl, 'POST', '/api/wallet/gift', 'u:buyer', {
      recipientUid: 'seller',
      giftId: 'gift_rocket',
      coinsCost: 1,
      idempotencyKey: 'zt_cheap_gift'
    });
    assert.equal(cheap.status, 400);
    assert.equal(cheap.json.error, 'GIFT_PRICE_MISMATCH');
    assert.equal(cheap.json.details.expectedCoinsCost, rocket.coinsCost);

    const unknown = await api(srv.baseUrl, 'POST', '/api/wallet/gift', 'u:buyer', {
      recipientUid: 'seller',
      giftId: 'gift_not_in_catalog',
      coinsCost: 1,
      idempotencyKey: 'zt_unknown_gift'
    });
    assert.equal(unknown.status, 400);
    assert.equal(unknown.json.error, 'UNKNOWN_GIFT_ID');

    const self = await api(srv.baseUrl, 'POST', '/api/wallet/gift', 'u:buyer', {
      recipientUid: 'buyer',
      giftId: 'gift_rose',
      coinsCost: 5,
      idempotencyKey: 'zt_self_gift'
    });
    assert.equal(self.status, 400);
    assert.equal(self.json.error, 'INVALID_RECIPIENT');

    const summary = await api(srv.baseUrl, 'GET', '/api/wallet/summary', 'u:buyer');
    assert.equal(summary.json.wallet.pointsBalance, start, 'refused gifts must not move coins');
  } finally {
    await srv.close();
  }
});

test('a paid gift at the catalog price pays the seller and never more than the price', async () => {
  const srv = await startTestServer();
  try {
    await approveAdult(srv.ledger, 'buyer');
    await approveAdult(srv.ledger, 'seller');
    const buyerWallet = await topUp(srv, 'buyer', 'pt_zt_006');

    const gift = await api(srv.baseUrl, 'POST', '/api/wallet/gift', 'u:buyer', {
      recipientUid: 'seller',
      giftId: 'gift_crown',
      coinsCost: SERVER_GIFT_CATALOG.gift_crown.coinsCost,
      idempotencyKey: 'zt_real_gift'
    });
    assert.equal(gift.status, 200);
    assert.equal(gift.json.senderWallet.pointsBalance, buyerWallet.wallet.pointsBalance - SERVER_GIFT_CATALOG.gift_crown.coinsCost);

    const seller = await api(srv.baseUrl, 'GET', '/api/wallet/summary', 'u:seller');
    const earned = seller.json.wallet.hostEarningsCoins;
    assert.ok(earned > 0 && earned <= SERVER_GIFT_CATALOG.gift_crown.coinsCost, `seller earned ${earned} out of ${SERVER_GIFT_CATALOG.gift_crown.coinsCost}`);
  } finally {
    await srv.close();
  }
});

test('a spend without an idempotency key is refused rather than charged twice', async () => {
  const srv = await startTestServer();
  try {
    await approveAdult(srv.ledger, 'payer');
    await topUp(srv, 'payer', 'pt_zt_007');
    const res = await api(srv.baseUrl, 'POST', '/api/wallet/spend', 'u:payer', {
      amount: 3,
      entryType: 'MATCH_SPEND'
    });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, 'MISSING_IDEMPOTENCY_KEY');
  } finally {
    await srv.close();
  }
});

test('the price resolver rejects junk without trusting it', () => {
  assert.equal(resolveClientSpendPrice({ entryType: 'MATCH_SPEND' }).amount, 3);
  assert.equal(resolveClientSpendPrice({ entryType: 'match_spend', chatType: 'voice' }).amount, 2);
  assert.equal(resolveClientSpendPrice({ entryType: 'MATCH_SPEND', chatType: 'VIDEO', genderFilter: 'ANY', countryFilter: 'ANY', amount: '3' }).amount, 3);
  assert.throws(() => resolveClientSpendPrice({ entryType: 'MATCH_SPEND', amount: 2 }), /السعر المعتمد/);
  assert.throws(() => resolveClientSpendPrice({ entryType: 'MATCH_SPEND', amount: -3 }), /السعر المعتمد/);
  assert.throws(() => resolveClientSpendPrice({ entryType: 'MATCH_SPEND', amount: 3.5 }), /السعر المعتمد/);
  assert.equal(resolveClientSpendPrice({ entryType: 'BOOST_PROFILE' }).amount, 100);
  assert.equal(resolveClientSpendPrice({ entryType: 'BOOST_PROFILE', amount: '100' }).amount, 100);
  assert.throws(() => resolveClientSpendPrice({ entryType: 'BOOST_PROFILE', amount: 5 }), /السعر المعتمد/);
  assert.throws(() => resolveClientSpendPrice({ entryType: 'CALL_MINUTE_CHARGE' }), /غير مسموح/);
});
