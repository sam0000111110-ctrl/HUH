// A moderation removal is a marker on the documents, not always a missing object: a confirmed
// violation removes the declared path and marks the document, a staged upload has more than one
// object, and the retention job empties a message without deleting its payload. The unlock route
// used to decide on the object alone, so a buyer whose image the platform had already taken down
// could still be charged for it.
import test from 'node:test';
import { JPEG_1X1 } from './helpers/paidMediaBytes.js';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';

process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const CHAT_ID = 'uidBuyer1_uidSeller1';
const MSG = 'msg_paid_1';

function startTestServer({ protectedDocs = {}, vanishProtectedAfter = null } = {}) {
  const env = {
    LIVEKIT_URL: 'wss://test.livekit.local',
    LIVEKIT_API_KEY: 'lk_test_key',
    LIVEKIT_API_SECRET: 'lk-test',
    PAID_MEDIA_ENABLED: 'true'
  };
  const documents = [];
  const reads = {};
  // Mutable, so a test can mark a payload removed between two requests the way moderation does.
  const store = new Map(Object.entries(protectedDocs));
  const adminBridge = {
    setDocument: async (args) => {
      documents.push(args);
      const clean = String(args.path || '').replace(/^\/+/, '');
      store.set(clean, { ...(store.get(clean) || {}), ...(args.fields || {}) });
      return { configured: true, ok: true };
    },
    getDocument: async ({ path }) => {
      const clean = String(path || '').replace(/^\/+/, '');
      // A payload can disappear while the request is in flight. After the route's first read of the
      // protected document, this drops it, so the read in front of the charge finds nothing.
      if (vanishProtectedAfter && clean.includes('/protected/')) {
        reads[clean] = (reads[clean] || 0) + 1;
        if (reads[clean] > vanishProtectedAfter) store.delete(clean);
      }
      const doc = store.get(clean);
      if (!doc) return { configured: true, exists: false, fields: {} };
      return { configured: true, exists: true, fields: doc };
    }
  };
  const tokens = {
    buyer_tok: { uid: 'uidBuyer1', name: 'Buyer', email: 'buyer@huh.app', isAdmin: false }
  };
  const { server, getLedger } = createCallServer({
    env,
    tokenVerifier: async (token) => tokens[token] || null,
    // Object existence answers 200 for every object: the payload is still in Storage, which is
    // exactly the case a marker-only removal leaves behind.
    // The bytes read answers with a real image: the unlock route reads the seller's object before it
    // charges, and every other call still answers the empty object this fixture has always served.
    fetchImpl: async (url) => (String(url).includes('alt=media')
      ? new Response(JPEG_1X1, { status: 200 })
      : { ok: true, status: 200, json: async () => ({}) }),
    // The unlock route reads the seller's object before it charges, so the bridge has to be able to
    // hand out the download token the real one does.
    firebaseAdminBridge: { ...adminBridge, getProjectId: () => 'huh-test', getAccessTokenForScope: async () => 'test-token' },
    // The staged path delivers one rendition per stage; a delivered stage is what makes the first
    // charge a completed purchase rather than a charged-and-undelivered one.
    paidMediaDeliverer: async (args) => ({
      delivered: true,
      mediaUri: `https://firebasestorage.googleapis.com/v0/b/huh-test.appspot.com/o/delivered_paid%2F${args.chatId}%2F${args.messageId}${args.objectSuffix || ''}.jpg?alt=media&token=tok`
    })
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        getLedger,
        documents,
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

async function fundAdult(ledger, uid, coins = 40) {
  await ledger.creditPlayPurchase({
    uid,
    packageId: `pkg_${coins}`,
    productId: 'ayer_coins_100',
    coinsCredited: coins,
    priceUsd: 0.99,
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

function payload(extra = {}) {
  return {
    senderId: 'uidSeller1',
    recipientId: 'uidBuyer1',
    participantIds: ['uidBuyer1', 'uidSeller1'],
    mediaUri: 'data:image/jpeg;base64,AAAA',
    mediaPriceCoins: 30,
    ...extra
  };
}

for (const [name, docs] of [
  ['the message document is tombstoned', {
    [`private_chats/${CHAT_ID}/protected/${MSG}`]: payload(),
    [`private_chats/${CHAT_ID}/messages/${MSG}`]: { mediaRemovedByModeration: true, senderId: 'uidSeller1' }
  }],
  ['the protected document is marked removed', {
    [`private_chats/${CHAT_ID}/protected/${MSG}`]: payload({ mediaRemovedByModeration: true })
  }]
]) {
  test(`a paid media unlock is refused when ${name}`, async () => {
    const srv = await startTestServer({ protectedDocs: docs });
    try {
      const ledger = await srv.getLedger();
      await fundAdult(ledger, 'uidBuyer1', 40);
      await fundAdult(ledger, 'uidSeller1', 5);

      const res = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', {
        chatId: CHAT_ID,
        messageId: MSG
      });

      assert.equal(res.status, 410, JSON.stringify(res.json));
      assert.equal(res.json.error, 'MEDIA_GONE');
      const buyer = await ledger.getWalletSummary('uidBuyer1', 5);
      assert.equal(buyer.wallet.pointsBalance, 40, 'nothing was charged for removed content');
      const seller = await ledger.getWalletSummary('uidSeller1', 5);
      assert.equal(seller.wallet.hostEarningsCoins, 0, 'the seller is not paid for removed content');
      const messageWrite = srv.documents.find((d) => d.path === `private_chats/${CHAT_ID}/messages/${MSG}`);
      assert.equal(messageWrite, undefined, 'the message is never marked unlocked');
    } finally {
      await srv.close();
    }
  });
}

test('a staged reveal stops mid-way when the markers say removed, and still reports the stage already paid', async () => {
  const protectedPath = `private_chats/${CHAT_ID}/protected/${MSG}`;
  const srv = await startTestServer({
    protectedDocs: {
      [protectedPath]: {
        senderId: 'uidSeller1',
        participantIds: ['uidBuyer1', 'uidSeller1'],
        mediaUri: 'data:image/jpeg;base64,AAAA',
        mediaStoragePath: `paid_media/${CHAT_ID}/uidSeller1/${MSG}_t4.jpg`,
        mediaTierPaths: [1, 2, 3, 4].map((k) => `paid_media/${CHAT_ID}/uidSeller1/${MSG}_t${k}.jpg`),
        mediaPriceCoins: 100
      }
    }
  });
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 100);
    await fundAdult(ledger, 'uidSeller1', 5);

    const first = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', {
      chatId: CHAT_ID,
      messageId: MSG,
      stage: 1
    });
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal(first.json.chargedStages, 1);

    // Moderation marks the payload while every object is still in Storage, which is the case the
    // object check cannot see: only the markers can stop the second stage.
    srv.store.set(protectedPath, { ...srv.store.get(protectedPath), mediaRemovedByModeration: true });

    const second = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', {
      chatId: CHAT_ID,
      messageId: MSG,
      stage: 2
    });
    assert.equal(second.status, 410, JSON.stringify(second.json));
    assert.equal(second.json.error, 'MEDIA_GONE');
    assert.equal(second.json.chargedStages, 1, 'the stage the buyer already paid is reported back, not zero');
    assert.equal(second.json.chargedTotal, 25, 'and it is the number of coins that actually left the wallet');
    const buyer = await ledger.getWalletSummary('uidBuyer1', 5);
    assert.equal(buyer.wallet.pointsBalance, 75, 'only stage 1 was charged');
    const seller = await ledger.getWalletSummary('uidSeller1', 5);
    assert.equal(seller.wallet.hostEarningsCoins, 25, 'the seller keeps the stage that was paid for');
  } finally {
    await srv.close();
  }
});

test('a paid media unlock is refused when the payload disappears while the request is in flight', async () => {
  const protectedPath = `private_chats/${CHAT_ID}/protected/${MSG}`;
  const srv = await startTestServer({
    protectedDocs: {
      [protectedPath]: payload(),
      [`private_chats/${CHAT_ID}/messages/${MSG}`]: { senderId: 'uidSeller1' }
    },
    // The route reads the protected document once to build the offer; this drops it after that, so
    // the read in front of the charge finds nothing. That is the mid-flight deletion the marker
    // check has to catch, and it is the one shape a marker-only test cannot reach.
    vanishProtectedAfter: 1
  });
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 40);
    await fundAdult(ledger, 'uidSeller1', 5);

    const res = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', {
      chatId: CHAT_ID,
      messageId: MSG
    });

    assert.equal(res.status, 410, JSON.stringify(res.json));
    assert.equal(res.json.error, 'MEDIA_GONE');
    const buyer = await ledger.getWalletSummary('uidBuyer1', 5);
    assert.equal(buyer.wallet.pointsBalance, 40, 'nothing was charged for a payload that was gone by the time the charge was due');
    const seller = await ledger.getWalletSummary('uidSeller1', 5);
    assert.equal(seller.wallet.hostEarningsCoins, 0, 'and the seller is not paid for it');
    const messageWrite = srv.documents.find((d) => d.path === `private_chats/${CHAT_ID}/messages/${MSG}`);
    assert.equal(messageWrite, undefined, 'the message is never marked unlocked');
  } finally {
    await srv.close();
  }
});
