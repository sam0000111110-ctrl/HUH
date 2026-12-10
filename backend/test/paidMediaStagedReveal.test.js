import test from 'node:test';
import { JPEG_1X1, buildMinimalMp4 } from './helpers/paidMediaBytes.js';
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

function startTestServer({ protectedDocs = tieredDoc(), deliverImpl, serveBytes = null } = {}) {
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
      if (String(url).includes('alt=media')) return new Response(serveBytes ? serveBytes(String(url)) : JPEG_1X1, { status: 200 });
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

test('a staged image reveal whose last tier is named as a video is not a video', async () => {
  // An image reveal has four tier paths too, so "four tiers" cannot separate it from a rendition.
  // Naming the last tier `.mp4` and putting a container in that slot used to be enough: the document
  // was classified as a video, the container was copied as a rendition, and the reveal charged the
  // full 400 with none of the video constraints applied.
  const docs = tieredDoc();
  const doc = docs[`private_chats/${CHAT_ID}/protected/${MSG}`];
  const lastTier = `paid_media/${CHAT_ID}/uidSeller1/${MSG}_t4.mp4`;
  doc.mediaTierPaths = [1, 2, 3].map((k) => `paid_media/${CHAT_ID}/uidSeller1/${MSG}_t${k}.jpg`).concat(lastTier);
  doc.mediaStoragePath = lastTier;
  doc.mediaUri = `${BUCKET_URL}${encodeURIComponent(lastTier)}?alt=media&token=sellerTok`;
  // Only the last slot holds a container; the three real image tiers are real images.
  const srv = await startTestServer({
    protectedDocs: docs,
    serveBytes: (url) => (url.includes('_t4.mp4') ? buildMinimalMp4() : JPEG_1X1)
  });
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 500);
    for (const stage of [1, 2, 3]) {
      const ok = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG, stage });
      assert.equal(ok.status, 200, `stage ${stage}: ${JSON.stringify(ok.json)}`);
    }
    const res = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG, stage: 4 });
    // The container in the last slot is refused as the image it was sold as, never delivered as a
    // rendition, and the reveal never completes. Stages 1-3 were real images and were charged for.
    assert.equal(res.status, 422, JSON.stringify(res.json));
    assert.equal(res.json.reason, 'IMAGE_NOT_IMAGE');
    assert.equal(srv.deliverCalls.length, 3, 'three real tiers delivered, the container never copied');
    assert.equal(srv.deliverCalls.some((c) => String(c.mediaStoragePath || '').endsWith('.mp4')), false);
    const buyer = await ledger.getWalletSummary('uidBuyer1', 1);
    assert.equal(buyer.wallet.pointsBalance, 425, 'stages 1-3 charged 25+50+75; stage 4 charged nothing');
  } finally { await srv.close(); }
});

test('a full staged reveal charges 25% per stage and delivers one sharper tier per stage', async () => {
  const srv = await startTestServer();
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 500);
    const expected = [25, 50, 75, 100];
    for (let k = 1; k <= 4; k++) {
      const res = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG, stage: k });
      assert.equal(res.status, 200, `stage ${k}: ${JSON.stringify(res.json)}`);
      assert.equal(res.json.unlocked, k === 4);
      assert.equal(res.json.chargedTotal, expected[k - 1]);
      assert.equal(res.json.priceCoins, 100);
      const buyer = await ledger.getWalletSummary('uidBuyer1', 1);
      assert.equal(buyer.wallet.pointsBalance, 500 - expected[k - 1], `buyer balance after stage ${k}`);
    }
    // The seller received 100% of the price across the four stages.
    const seller = await ledger.getWalletSummary('uidSeller1', 10);
    assert.equal(seller.wallet.hostEarningsCoins, 100);
    // Four deliveries, tiers 1-3 suffixed, the final one on the canonical path.
    assert.equal(srv.deliverCalls.length, 4);
    assert.deepEqual(srv.deliverCalls.map((c) => c.objectSuffix || ''), ['_t1', '_t2', '_t3', '']);
    assert.match(srv.deliverCalls[0].mediaStoragePath, /_t1\.jpg$/);
    assert.match(srv.deliverCalls[3].mediaStoragePath, /_t4\.jpg$/);
    // The message ends fully unlocked on the final tier URL.
    const msgWrite = srv.documents.filter((d) => d.path.includes('/messages/')).at(-1);
    assert.equal(msgWrite.fields.isUnlocked, true);
    assert.match(msgWrite.fields.mediaUri, /token=tok_final/);
    // The progress doc carries the locked price and final stage.
    const progress = srv.store.get(`private_chats/${CHAT_ID}/unlocks/${MSG}_uidBuyer1`);
    assert.equal(progress.lockedPriceCoins, 100);
    assert.equal(progress.chargedStages, 4);
  } finally {
    await srv.close();
  }
});

test('stopping mid-reveal keeps the partial state and resumes without re-charging', async () => {
  const srv = await startTestServer();
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 500);
    await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG, stage: 1 });
    // Replaying a paid stage is free and reports the state.
    const replay = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG, stage: 1 });
    assert.equal(replay.status, 200);
    assert.equal(replay.json.duplicate, true);
    assert.equal(replay.json.unlocked, false);
    // Skipping ahead is rejected.
    const skip = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG, stage: 3 });
    assert.equal(skip.status, 409);
    const buyer = await ledger.getWalletSummary('uidBuyer1', 1);
    assert.equal(buyer.wallet.pointsBalance, 475, 'only stage 1 was ever charged');
    // Resume with stage 2.
    const resume = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG, stage: 2 });
    assert.equal(resume.status, 200);
    const buyer2 = await ledger.getWalletSummary('uidBuyer1', 1);
    assert.equal(buyer2.wallet.pointsBalance, 450);
  } finally {
    await srv.close();
  }
});

test('odd prices split with the remainder in the final stage, no coin lost', async () => {
  const srv = await startTestServer({ protectedDocs: tieredDoc(101) });
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 500);
    for (let k = 1; k <= 4; k++) {
      const res = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG, stage: k });
      assert.equal(res.status, 200);
    }
    const buyer = await ledger.getWalletSummary('uidBuyer1', 1);
    const seller = await ledger.getWalletSummary('uidSeller1', 10);
    assert.equal(buyer.wallet.pointsBalance, 399);
    assert.equal(seller.wallet.hostEarningsCoins, 101, 'seller gets the exact locked price');
  } finally {
    await srv.close();
  }
});

test('a protected doc without tiers takes the legacy single full charge', async () => {
  const legacy = tieredDoc(80);
  delete legacy[`private_chats/${CHAT_ID}/protected/${MSG}`].mediaTierPaths;
  const srv = await startTestServer({ protectedDocs: legacy });
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 500);
    const res = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG });
    assert.equal(res.status, 200);
    assert.equal(res.json.priceCoins, 80);
    const buyer = await ledger.getWalletSummary('uidBuyer1', 1);
    assert.equal(buyer.wallet.pointsBalance, 420);
    const msgWrite = srv.documents.filter((d) => d.path.includes('/messages/')).at(-1);
    assert.equal(msgWrite.fields.isUnlocked, true);
  } finally {
    await srv.close();
  }
});

test('the price locks at first touch even if the protected doc is re-priced', async () => {
  const srv = await startTestServer({ protectedDocs: tieredDoc(100) });
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 500);
    await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG, stage: 1 });
    // Seller re-prices mid-reveal; the in-flight reveal keeps the locked price.
    const protectedPath = `private_chats/${CHAT_ID}/protected/${MSG}`;
    srv.store.get(protectedPath).mediaPriceCoins = 1000;
    const res = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG, stage: 2 });
    assert.equal(res.status, 200);
    assert.equal(res.json.priceCoins, 100);
    assert.equal(res.json.chargedTotal, 50);
  } finally {
    await srv.close();
  }
});

test('a buyer is never charged for an object the seller already deleted', async () => {
  const srv = await startTestServer();
  try {
    globalThis.__goneObjects = [`paid_media/${CHAT_ID}/uidSeller1/${MSG}_t1.jpg`];
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 500);
    const res = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG, stage: 1 });
    assert.equal(res.status, 410);
    assert.equal(res.json.error, 'MEDIA_GONE');
    const buyer = await ledger.getWalletSummary('uidBuyer1', 1);
    assert.equal(buyer.wallet.pointsBalance, 500, 'no charge for deleted content');
    assert.equal(srv.deliverCalls.length, 0);
  } finally {
    globalThis.__goneObjects = [];
    await srv.close();
  }
});

test('a mid-reveal deletion stops further charges but keeps what was paid', async () => {
  const srv = await startTestServer();
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 500);
    await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG, stage: 1 });
    globalThis.__goneObjects = [`paid_media/${CHAT_ID}/uidSeller1/${MSG}_t2.jpg`];
    const res = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG, stage: 2 });
    assert.equal(res.status, 410);
    assert.equal(res.json.chargedStages, 1);
    const buyer = await ledger.getWalletSummary('uidBuyer1', 1);
    assert.equal(buyer.wallet.pointsBalance, 475, 'only the delivered stage was charged');
  } finally {
    globalThis.__goneObjects = [];
    await srv.close();
  }
});

test('every unlock response publishes the stage schedule the server charges (H33)', async () => {
  const srv = await startTestServer();
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 500);

    // Before paying anything, a rejected out-of-order tap still carries the schedule, so the
    // button can name the price of the next stage without computing it.
    const skip = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG, stage: 3 });
    assert.equal(skip.status, 409);
    assert.deepEqual(skip.json.stagePrices, [25, 50, 75, 100]);
    assert.equal(skip.json.nextStagePriceCoins, 25, 'nothing is paid yet, so stage 1 is next');
    assert.equal(skip.json.deliveredStage, 0);

    for (let k = 1; k <= 4; k++) {
      const res = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG, stage: k });
      assert.equal(res.status, 200, `stage ${k}: ${JSON.stringify(res.json)}`);
      assert.deepEqual(res.json.stagePrices, [25, 50, 75, 100], 'the whole schedule is on every response');
      assert.equal(res.json.deliveredStage, k, 'how far this buyer has got');
      assert.equal(
        res.json.nextStagePriceCoins,
        k < 4 ? [25, 50, 75, 100][k] : null,
        `stage ${k}: the next tap costs the next published price`
      );
      // Everything the client reads today keeps its old value and type.
      assert.equal(res.json.priceCoins, 100);
      assert.equal(res.json.chargedStages, k);
      assert.equal(res.json.chargedTotal, [25, 50, 75, 100][k - 1]);
      assert.equal(res.json.unlocked, k === 4);
      assert.equal(typeof res.json.wallet, 'object', 'the wallet summary is still spread into the body');

      const msgWrite = srv.documents.filter((d) => d.path.includes('/messages/')).at(-1);
      assert.equal(msgWrite.fields.deliveredStage, k, 'the message carries the stage the buyer reached');
      assert.equal(msgWrite.fields.isUnlocked, k === 4);

      // A replay of a paid stage reports the same schedule and the same position, free.
      const replay = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG, stage: k });
      assert.equal(replay.status, 200);
      assert.equal(replay.json.duplicate, true);
      assert.deepEqual(replay.json.stagePrices, [25, 50, 75, 100]);
      assert.equal(replay.json.deliveredStage, k);
      assert.equal(replay.json.stage, k);
    }
  } finally {
    await srv.close();
  }
});

test('the published prices are the server’s own integer arithmetic, not the client’s float', async () => {
  // 33 is the audit's own example: a quarter of it is not an integer at any stage.
  const srv = await startTestServer({ protectedDocs: tieredDoc(33) });
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 500);
    const first = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG, stage: 1 });
    assert.equal(first.status, 200);
    assert.deepEqual(first.json.stagePrices, [8, 17, 25, 33], 'the schedule adds up to the price exactly');
    assert.equal(first.json.nextStagePriceCoins, 17);

    // Paying the rest lands on exactly the published numbers and leaves the buyer at the price.
    for (let k = 2; k <= 4; k++) {
      const res = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG, stage: k });
      assert.equal(res.status, 200);
      assert.equal(res.json.chargedTotal, [8, 17, 25, 33][k - 1]);
    }
    const buyer = await ledger.getWalletSummary('uidBuyer1', 1);
    assert.equal(buyer.wallet.pointsBalance, 500 - 33, 'the buyer paid exactly the published total');
    assert.equal((await ledger.getWalletSummary('uidSeller1', 1)).wallet.hostEarningsCoins, 33);
  } finally {
    await srv.close();
  }
});
