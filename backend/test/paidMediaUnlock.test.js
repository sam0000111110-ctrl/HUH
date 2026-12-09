import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';

// This file pins exact purchase balances and gift splits, so it runs with the new
// economy levers off (first-purchase bonus, rank gift discount). Each has its own test.
// The bonus itself is covered by firstPurchaseBonus.test.js.
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

function startTestServer({ protectedDocs = {}, paidMediaEnabled = true } = {}) {
  const env = {
    LIVEKIT_URL: 'wss://test.livekit.local',
    LIVEKIT_API_KEY: 'lk_test_key',
    LIVEKIT_API_SECRET: 'lk-test',
    PAID_MEDIA_ENABLED: paidMediaEnabled ? 'true' : 'false'
  };
  const documents = [];
  const adminBridge = {
    setDocument: async (args) => {
      documents.push(args);
      return { configured: true, ok: true };
    },
    getDocument: async ({ path }) => {
      const clean = String(path || '').replace(/^\/+/, '');
      const doc = protectedDocs[clean];
      if (!doc) return { configured: true, exists: false, fields: {} };
      return { configured: true, exists: true, fields: doc };
    }
  };
  const tokens = {
    buyer_tok: { uid: 'uidBuyer1', name: 'Buyer', email: 'buyer@huh.app', isAdmin: false },
    seller_tok: { uid: 'uidSeller1', name: 'Seller', email: 'seller@huh.app', isAdmin: false },
    stranger_tok: { uid: 'uidStranger1', name: 'Stranger', email: 'stranger@huh.app', isAdmin: false }
  };
  const { server, getLedger, realtimeEngine } = createCallServer({
    env,
    tokenVerifier: async (token) => tokens[token] || null,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    firebaseAdminBridge: adminBridge
  });
  realtimeEngine.roomCloser = async () => ({ ok: true });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        getLedger,
        documents,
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

const CHAT_ID = 'uidBuyer1_uidSeller1';

function protectedPath(messageId = 'msg_paid_1') {
  return `private_chats/${CHAT_ID}/protected/${messageId}`;
}

test('paid media unlock charges the server price and only then reveals the image', async () => {
  const srv = await startTestServer({
    protectedDocs: {
      [protectedPath()]: {
        senderId: 'uidSeller1',
        recipientId: 'uidBuyer1',
        participantIds: ['uidBuyer1', 'uidSeller1'],
        mediaUri: 'data:image/jpeg;base64,AAAA',
        mediaPriceCoins: 30
      }
    }
  });
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 40);
    await fundAdult(ledger, 'uidSeller1', 5);

    // A price smuggled in the request body must be ignored: the server reads the
    // protected document instead.
    const res = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', {
      chatId: CHAT_ID,
      messageId: 'msg_paid_1',
      priceCoins: 1
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.wallet.pointsBalance, 10, 'buyer pays the document price, not the body price');

    const messageWrite = srv.documents.find((d) => d.path === `private_chats/${CHAT_ID}/messages/msg_paid_1`);
    assert.ok(messageWrite, 'the message document must be updated');
    assert.equal(messageWrite.fields.mediaUri, 'data:image/jpeg;base64,AAAA');
    assert.equal(messageWrite.fields.isUnlocked, true);

    const seller = await ledger.getWalletSummary('uidSeller1', 5);
    assert.equal(
      seller.wallet.hostEarningsCoins,
      30,
      'a paid image is a sale: the seller receives the whole price, not a gift split'
    );
  } finally {
    await srv.close();
  }
});

test('paid media unlock refuses a buyer with too few coins and reveals nothing', async () => {
  const srv = await startTestServer({
    protectedDocs: {
      [protectedPath()]: {
        senderId: 'uidSeller1',
        recipientId: 'uidBuyer1',
        participantIds: ['uidBuyer1', 'uidSeller1'],
        mediaUri: 'data:image/jpeg;base64,AAAA',
        mediaPriceCoins: 500
      }
    }
  });
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 40);
    await fundAdult(ledger, 'uidSeller1', 5);

    const res = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', {
      chatId: CHAT_ID,
      messageId: 'msg_paid_1'
    });
    assert.ok(res.status >= 400, `expected a refusal, got ${res.status}`);
    assert.equal(
      srv.documents.filter((d) => d.path.includes('/messages/')).length,
      0,
      'a failed charge must never reveal the image'
    );

    const buyer = await ledger.getWalletSummary('uidBuyer1', 5);
    assert.equal(buyer.wallet.pointsBalance, 40, 'a failed unlock costs the buyer nothing');
  } finally {
    await srv.close();
  }
});

test('paid media unlock rejects a chat the caller is not part of', async () => {
  const srv = await startTestServer({
    protectedDocs: {
      [protectedPath()]: {
        senderId: 'uidSeller1',
        recipientId: 'uidBuyer1',
        participantIds: ['uidBuyer1', 'uidSeller1'],
        mediaUri: 'data:image/jpeg;base64,AAAA',
        mediaPriceCoins: 30
      }
    }
  });
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidStranger1', 40);

    const res = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'stranger_tok', {
      chatId: CHAT_ID,
      messageId: 'msg_paid_1'
    });
    assert.equal(res.status, 403);
    assert.equal(srv.documents.length, 0);
  } finally {
    await srv.close();
  }
});

test('paid media unlock refuses to let a sender unlock their own image', async () => {
  const srv = await startTestServer({
    protectedDocs: {
      [protectedPath()]: {
        senderId: 'uidSeller1',
        recipientId: 'uidBuyer1',
        participantIds: ['uidBuyer1', 'uidSeller1'],
        mediaUri: 'data:image/jpeg;base64,AAAA',
        mediaPriceCoins: 30
      }
    }
  });
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidSeller1', 40);

    const res = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'seller_tok', {
      chatId: CHAT_ID,
      messageId: 'msg_paid_1'
    });
    assert.equal(res.status, 403, 'a chat id can never name the same user twice');
    assert.equal(srv.documents.length, 0);
  } finally {
    await srv.close();
  }
});

test('paid media unlock is idempotent: a repeated tap does not charge twice', async () => {
  const srv = await startTestServer({
    protectedDocs: {
      [protectedPath()]: {
        senderId: 'uidSeller1',
        recipientId: 'uidBuyer1',
        participantIds: ['uidBuyer1', 'uidSeller1'],
        mediaUri: 'data:image/jpeg;base64,AAAA',
        mediaPriceCoins: 30
      }
    }
  });
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 40);
    await fundAdult(ledger, 'uidSeller1', 5);

    const first = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', {
      chatId: CHAT_ID,
      messageId: 'msg_paid_1'
    });
    assert.equal(first.status, 200);
    const second = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', {
      chatId: CHAT_ID,
      messageId: 'msg_paid_1'
    });
    assert.equal(second.status, 200);
    assert.equal(second.json.duplicate, true, 'the second tap must be reported as a duplicate');

    const buyer = await ledger.getWalletSummary('uidBuyer1', 5);
    assert.equal(buyer.wallet.pointsBalance, 10, 'charged exactly once');
  } finally {
    await srv.close();
  }
});

test('a changed price is refused before any coin moves when the app sends the price it showed', async () => {
  const srv = await startTestServer({
    protectedDocs: {
      [`private_chats/${CHAT_ID}/protected/msg_paid_1`]: {
        senderId: 'uidSeller1',
        recipientId: 'uidBuyer1',
        participantIds: ['uidBuyer1', 'uidSeller1'],
        mediaUri: 'data:image/jpeg;base64,AAAA',
        mediaPriceCoins: 30
      }
    }
  });
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 40);
    await fundAdult(ledger, 'uidSeller1', 5);

    // The buyer saw 10 coins; the document now says 30.
    const refused = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', {
      chatId: CHAT_ID, messageId: 'msg_paid_1', expectedPriceCoins: 10
    });
    assert.equal(refused.status, 409, JSON.stringify(refused.json));
    assert.equal(refused.json.error, 'PRICE_CHANGED');
    assert.equal(refused.json.priceCoins, 30);
    assert.equal((await ledger.getWalletSummary('uidBuyer1', 5)).wallet.pointsBalance, 40, 'nothing was charged');

    // The matching price goes through, and a build that sends nothing keeps working.
    const ok = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', {
      chatId: CHAT_ID, messageId: 'msg_paid_1', expectedPriceCoins: 30
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal(ok.json.wallet.pointsBalance, 10);
  } finally {
    await srv.close();
  }
});

test('paid media unlock is refused while the feature flag is off', async () => {
  const srv = await startTestServer({
    paidMediaEnabled: false,
    protectedDocs: {
      [protectedPath()]: {
        senderId: 'uidSeller1',
        recipientId: 'uidBuyer1',
        participantIds: ['uidBuyer1', 'uidSeller1'],
        mediaUri: 'data:image/jpeg;base64,AAAA',
        mediaPriceCoins: 30
      }
    }
  });
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 40);
    const res = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', {
      chatId: CHAT_ID,
      messageId: 'msg_paid_1'
    });
    assert.equal(res.status, 503, 'a disabled feature must refuse, not charge');
    assert.equal(srv.documents.length, 0);
    const buyer = await ledger.getWalletSummary('uidBuyer1', 5);
    assert.equal(buyer.wallet.pointsBalance, 40);
  } finally {
    await srv.close();
  }
});

test('a legacy document that names another seller\'s object is refused before the charge', async () => {
  const srv = await startTestServer({
    protectedDocs: {
      [protectedPath()]: {
        senderId: 'uidSeller1',
        recipientId: 'uidBuyer1',
        participantIds: ['uidBuyer1', 'uidSeller1'],
        mediaUri: 'data:image/jpeg;base64,AAAA',
        // The document a seller can write names an object in someone else's folder. It exists, so
        // the old flow charged the buyer and then failed the copy, leaving the coins with the seller.
        mediaStoragePath: 'private_chats/uidBuyer1_uidSeller1/uidStranger1/msg_paid_1.jpg',
        mediaPriceCoins: 30
      }
    }
  });
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 40);
    await fundAdult(ledger, 'uidSeller1', 5);

    const res = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', {
      chatId: CHAT_ID,
      messageId: 'msg_paid_1'
    });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.json.error, 'INVALID_MEDIA');

    const buyer = await ledger.getWalletSummary('uidBuyer1', 5);
    assert.equal(buyer.wallet.pointsBalance, 40, 'a refused path costs the buyer nothing');
    assert.equal(
      srv.documents.filter((d) => d.path.includes('/messages/')).length,
      0,
      'nothing is delivered for a path that is not the seller\'s own'
    );
  } finally {
    await srv.close();
  }
});

test('the same document with its own path still unlocks', async () => {
  const srv = await startTestServer({
    protectedDocs: {
      [protectedPath()]: {
        senderId: 'uidSeller1',
        recipientId: 'uidBuyer1',
        participantIds: ['uidBuyer1', 'uidSeller1'],
        mediaUri: 'data:image/jpeg;base64,AAAA',
        mediaStoragePath: 'private_chats/uidBuyer1_uidSeller1/uidSeller1/msg_paid_1.jpg',
        mediaPriceCoins: 30
      }
    }
  });
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 40);
    await fundAdult(ledger, 'uidSeller1', 5);

    const res = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', {
      chatId: CHAT_ID,
      messageId: 'msg_paid_1'
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const buyer = await ledger.getWalletSummary('uidBuyer1', 5);
    assert.equal(buyer.wallet.pointsBalance, 10, 'the buyer pays the document price once');
    assert.equal(
      srv.documents.filter((d) => d.path.includes('/messages/')).length,
      1,
      'the image is delivered'
    );
  } finally {
    await srv.close();
  }
});

test('a path that walks out of its own folder is refused', async () => {
  const srv = await startTestServer({
    protectedDocs: {
      [protectedPath()]: {
        senderId: 'uidSeller1',
        recipientId: 'uidBuyer1',
        participantIds: ['uidBuyer1', 'uidSeller1'],
        mediaUri: 'data:image/jpeg;base64,AAAA',
        // Right prefix, right chat, right seller, and then a walk out of the folder into a message
        // that is not this one.
        mediaStoragePath: 'private_chats/uidBuyer1_uidSeller1/uidSeller1/../uidSeller1/msg_other.jpg',
        mediaPriceCoins: 30
      }
    }
  });
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 40);
    await fundAdult(ledger, 'uidSeller1', 5);

    const res = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', {
      chatId: CHAT_ID,
      messageId: 'msg_paid_1'
    });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.json.error, 'INVALID_MEDIA');
    const buyer = await ledger.getWalletSummary('uidBuyer1', 5);
    assert.equal(buyer.wallet.pointsBalance, 40, 'a refused path costs the buyer nothing');
  } finally {
    await srv.close();
  }
});
