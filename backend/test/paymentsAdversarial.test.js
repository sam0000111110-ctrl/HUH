import test from 'node:test';
import { JPEG_1X1 } from './helpers/paidMediaBytes.js';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';

// Pins exact balances: the new economy levers stay off.
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const BUCKET_URL = 'https://firebasestorage.googleapis.com/v0/b/huh-test.appspot.com/o/';
const CHAT_ID = 'uidBuyer1_uidSeller1';
const MSG = 'msg_staged_1';

function tieredDoc(priceCoins = 100) {
  return {
    [`private_chats/${CHAT_ID}/protected/${MSG}`]: {
      senderId: 'uidSeller1',
      participantIds: ['uidBuyer1', 'uidSeller1'],
      mediaUri: `${BUCKET_URL}paid_media%2F${CHAT_ID}%2FuidSeller1%2F${MSG}_t4.jpg?alt=media&token=sellerTok`,
      mediaStoragePath: `paid_media/${CHAT_ID}/uidSeller1/${MSG}_t4.jpg`,
      mediaTierPaths: [1, 2, 3, 4].map((k) => `paid_media/${CHAT_ID}/uidSeller1/${MSG}_t${k}.jpg`),
      mediaPriceCoins: priceCoins
    }
  };
}

function startTestServer({ protectedDocs = tieredDoc(), deliverImpl } = {}) {
  const env = {
    LIVEKIT_URL: 'wss://test.livekit.local',
    LIVEKIT_API_KEY: 'lk_test_key',
    LIVEKIT_API_SECRET: 'lk-test',
    PAID_MEDIA_ENABLED: 'true',
    SUBSCRIPTIONS_ENABLED: 'false'
  };
  const documents = [];
  const deliverCalls = [];
  const storageGets = [];
  const store = new Map(Object.entries(protectedDocs));
  const adminBridge = {
    getAccessTokenForScope: async () => 'scoped_tok',
    setDocument: async ({ path, fields }) => {
      documents.push({ path, fields });
      const clean = String(path || '').replace(/^\/+/, '');
      store.set(clean, { ...(store.get(clean) || {}), ...fields });
      return { configured: true, ok: true };
    },
    getDocument: async ({ path }) => {
      const clean = String(path || '').replace(/^\/+/, '');
      const doc = store.get(clean);
      if (!doc) return { configured: true, exists: false, fields: {} };
      return { configured: true, exists: true, fields: doc };
    }
  };
  const tokens = {
    buyer_tok: { uid: 'uidBuyer1', name: 'Buyer', email: 'buyer@huh.app', isAdmin: false },
    seller_tok: { uid: 'uidSeller1', name: 'Seller', email: 'seller@huh.app', isAdmin: false }
  };
  const { server, getLedger, realtimeEngine } = createCallServer({
    env,
    tokenVerifier: async (token) => tokens[token] || null,
    firebaseAdminBridge: adminBridge,
    fetchImpl: async (url, opts = {}) => {
      // The unlock route reads the seller's object before it charges, so a fixture that answers a
      // bytes read with an empty body is answering "not a deliverable image".
      if (String(url).includes('alt=media')) return new Response(JPEG_1X1, { status: 200 });
      if (url.includes('storage.googleapis.com')) {
        storageGets.push(url);
        if (typeof globalThis.__goneObjects === 'object' && globalThis.__goneObjects?.some((g) => decodeURIComponent(url).includes(g))) {
          return { ok: false, status: 404, json: async () => ({}) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    },
    paidMediaDeliverer: async (args) => {
      deliverCalls.push(args);
      if (deliverImpl) return deliverImpl(args);
      const suffix = args.objectSuffix || '';
      return {
        delivered: true,
        mediaUri: `${BUCKET_URL}delivered_paid%2F${args.chatId}%2F${args.messageId}${suffix}.jpg?alt=media&token=tok${suffix || '_final'}`
      };
    }
  });
  realtimeEngine.roomCloser = async () => ({ ok: true });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        getLedger,
        documents,
        deliverCalls,
        store,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

async function api(baseUrl, method, path, token, body = null) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

async function fundAdult(ledger, uid, coins = 100) {
  await ledger.creditPlayPurchase({
    uid, packageId: `pkg_${coins}`, productId: 'ayer_coins_100',
    coinsCredited: coins, priceUsd: 0.99, purchaseToken: `ptok_${uid}`
  });
  await ledger.submitAgeVerification({
    uid, displayName: uid, email: `${uid}@huh.app`, dob: '1995-03-15',
    acceptedTermsAt: 1000, acceptedPrivacyAt: 1000
  });
  await ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: uid, decision: 'APPROVED' });
}

// ADVERSARIAL AUDIT (payments). Each test is an attack; a failure means the hole is open.

test('ATTACK: a buyer cannot pre-burn the server-built unlock idempotency key through /spend', async () => {
  const srv = await startTestServer();
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 500);
    // The unlock keys are predictable: unlock_{msg}_{uid}_s{k}. The buyer files a cheap
    // match spend under each of them hoping the real charge is then treated as a replay.
    for (let k = 1; k <= 4; k++) {
      await api(srv.baseUrl, 'POST', '/api/wallet/spend', 'buyer_tok', {
        idempotencyKey: `unlock_${MSG}_uidBuyer1_s${k}`, entryType: 'MATCH_SPEND', chatType: 'TEXT'
      });
    }
    const res = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const seller = await ledger.getWalletSummary('uidSeller1', 10);
    assert.equal(seller.wallet.hostEarningsCoins, 100, 'seller must still receive the full price');
  } finally {
    await srv.close();
  }
});

test('ATTACK: a gift under a victim-predictable key cannot block another user\'s charge', async () => {
  const srv = await startTestServer();
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 500);
    await fundAdult(ledger, 'uidSeller1', 500);
    // Seller griefs: spends under the buyer's future unlock key, so the buyer's charge is a "replay".
    await api(srv.baseUrl, 'POST', '/api/wallet/spend', 'seller_tok', {
      idempotencyKey: `unlock_${MSG}_uidBuyer1_s1`, entryType: 'MATCH_SPEND', chatType: 'TEXT'
    });
    const res = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG, stage: 1 });
    assert.equal(res.status, 200);
    assert.equal(res.json.duplicate, false, 'buyer stage 1 must be a real charge, not a replay of the seller spend');
    const seller = await ledger.getWalletSummary('uidSeller1', 10);
    assert.equal(seller.wallet.hostEarningsCoins, 25);
  } finally {
    await srv.close();
  }
});

test('ATTACK: the same client key twice by one user is still a replay (no double spend)', async () => {
  const srv = await startTestServer();
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 100);
    const body = { idempotencyKey: 'my_key_1', entryType: 'MATCH_SPEND', chatType: 'TEXT' };
    const a = await api(srv.baseUrl, 'POST', '/api/wallet/spend', 'buyer_tok', body);
    const b = await api(srv.baseUrl, 'POST', '/api/wallet/spend', 'buyer_tok', body);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(b.json.duplicate, true);
    assert.equal(a.json.wallet.pointsBalance, b.json.wallet.pointsBalance);
  } finally {
    await srv.close();
  }
});

test('ATTACK: media_ gift ids and the isPaidMedia flag cannot reach the zero-discount seller-takes-all path', async () => {
  const srv = await startTestServer();
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 500);
    const res = await api(srv.baseUrl, 'POST', '/api/wallet/gift', 'buyer_tok', {
      idempotencyKey: 'g1', recipientUid: 'uidSeller1', giftId: 'media_fake', coinsCost: 1, isPaidMedia: true
    });
    assert.notEqual(res.status, 200, 'a client-priced media_ gift must be refused');
    const seller = await ledger.getWalletSummary('uidSeller1', 10);
    assert.equal(seller.wallet.hostEarningsCoins, 0);
  } finally {
    await srv.close();
  }
});

test('ATTACK: concurrent stage-less unlocks charge the price exactly once', async () => {
  const srv = await startTestServer();
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 500);
    const rs = await Promise.all(Array.from({ length: 6 }, () =>
      api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG })));
    assert.ok(rs.every((r) => r.status === 200), JSON.stringify(rs.map((r) => r.status)));
    const buyer = await ledger.getWalletSummary('uidBuyer1', 1);
    assert.equal(buyer.wallet.pointsBalance, 400);
    const seller = await ledger.getWalletSummary('uidSeller1', 10);
    assert.equal(seller.wallet.hostEarningsCoins, 100);
  } finally {
    await srv.close();
  }
});

test('ATTACK: odd prices split across stages sum to exactly the price (rounding)', async () => {
  for (const price of [1, 2, 3, 5, 7, 99, 101, 999, 1000]) {
    const docs = tieredDoc(price);
    const srv = await startTestServer({ protectedDocs: docs });
    try {
      const ledger = await srv.getLedger();
      await fundAdult(ledger, 'uidBuyer1', 2000);
      const res = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG });
      assert.equal(res.status, 200, `price ${price}`);
      const seller = await ledger.getWalletSummary('uidSeller1', 10);
      assert.equal(seller.wallet.hostEarningsCoins, price, `price ${price}`);
    } finally {
      await srv.close();
    }
  }
});

test('ATTACK: stage skipping, negative, fractional and oversized stages are refused', async () => {
  const srv = await startTestServer();
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 500);
    for (const stage of [3, 5, -1, 1.5, 'x']) {
      const res = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG, stage });
      assert.notEqual(res.status, 200, `stage ${stage}`);
    }
    const buyer = await ledger.getWalletSummary('uidBuyer1', 1);
    assert.equal(buyer.wallet.pointsBalance, 500);
  } finally {
    await srv.close();
  }
});

test('ATTACK: a third party cannot unlock someone else\'s chat, and the seller cannot unlock their own image', async () => {
  const srv = await startTestServer();
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidSeller1', 500);
    const own = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'seller_tok', { chatId: CHAT_ID, messageId: MSG });
    assert.notEqual(own.status, 200);
    const bad = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: '../x', messageId: MSG });
    assert.notEqual(bad.status, 200);
  } finally {
    await srv.close();
  }
});

test('ATTACK: a subscription period is granted once per Play order, never re-grantable by a client orderId', async () => {
  const { MemoryLedgerStore } = await import('../src/ledgerStore.js');
  const ledger = new MemoryLedgerStore({ env: {} });
  await ledger.init();
  const until = Date.now() + 30 * 86400000;
  const base = { uid: 'u:s', planId: 'sub_vip_monthly', productId: 'huh_sub_monthly', purchaseToken: 'sub_tok', activeUntilMs: until };
  const a = await ledger.grantSubscriptionPeriod({ ...base, orderId: 'GPA.1' });
  const b = await ledger.grantSubscriptionPeriod({ ...base, orderId: 'GPA.1' });
  assert.equal(a.duplicate, false);
  assert.equal(b.duplicate, true);
});

test('ATTACK: refunding a first purchase also claws back its bonus coins', async () => {
  const { MemoryLedgerStore } = await import('../src/ledgerStore.js');
  const ledger = new MemoryLedgerStore({ env: { FIRST_PURCHASE_BONUS_PERCENT: '20' } });
  await ledger.init();
  await ledger.creditPlayPurchase({ uid: 'u:r', packageId: 'p', productId: 'ayer_coins_100', coinsCredited: 100, priceUsd: 0.99, purchaseToken: 'pt_r' });
  const before = (await ledger.getWalletSummary('u:r')).wallet.pointsBalance;
  assert.equal(before, 120);
  await ledger.processVoidedPurchase({ purchaseToken: 'pt_r' });
  const after = (await ledger.getWalletSummary('u:r')).wallet;
  assert.equal(after.pointsBalance - after.debtCoins, 0, 'refund must leave nothing behind, bonus included');
});

test('ATTACK: another account cannot collect a grant against a token already granted to someone else', async () => {
  const { MemoryLedgerStore } = await import('../src/ledgerStore.js');
  const ledger = new MemoryLedgerStore({ env: {} });
  await ledger.init();
  const until = Date.now() + 30 * 86400000;
  const base = { planId: 'sub_vip_monthly', productId: 'huh_sub_monthly', purchaseToken: 'sub_tok2', activeUntilMs: until };
  await ledger.grantSubscriptionPeriod({ ...base, uid: 'u:owner', orderId: 'GPA.9' });
  await assert.rejects(
    () => ledger.grantSubscriptionPeriod({ ...base, uid: 'u:thief', orderId: 'GPA.9..1' }),
    (e) => /TOKEN|OTHER|SUBSCRIPTION/i.test(String(e.code || e.message))
  );
});
