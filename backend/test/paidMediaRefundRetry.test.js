// A refunded purchase is finished.
//
// The refund returns the buyer's coins and marks the ledger row, but the unlock route only looked at
// the purchase: a buyer could take the refund, call unlock again, and be delivered the image for
// free while keeping the coins. This is that retry, kept as a test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';

const CLEAN_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwcJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==',
  'base64'
);

process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const BUYER = 'uidBuyer1';
const SELLER = 'uidSeller1';
const CHAT = [BUYER, SELLER].sort().join('_');
const MESSAGE = 'm1';

function startServer() {
  const documents = [];
  const adminBridge = {
    getAccessTokenForScope: async () => 'storage-token',
    getProjectId: () => 'demo-proj',
    setDocument: async (args) => { documents.push(args); return { configured: true, ok: true }; },
    getDocument: async ({ path }) => {
      const clean = String(path || '').replace(/^\/+/, '');
      if (clean === `private_chats/${CHAT}/protected/${MESSAGE}`) {
        return {
          configured: true,
          exists: true,
          fields: {
            senderId: SELLER,
            recipientId: BUYER,
            participantIds: [BUYER, SELLER],
            mediaUri: 'https://firebasestorage.googleapis.com/v0/b/x/o/paid_media%2Fc%2Fs%2Fm1.jpg?alt=media',
            mediaStoragePath: `paid_media/${CHAT}/${SELLER}/${MESSAGE}.jpg`,
            mediaPriceCoins: 10
          }
        };
      }
      return { configured: true, exists: false, fields: {} };
    }
  };
  const tokens = { buyer_tok: { uid: BUYER, name: 'B', email: 'b@huh.app', isAdmin: false } };
  const { server, getLedger } = createCallServer({
    env: {
      LIVEKIT_URL: 'wss://test.livekit.local',
      LIVEKIT_API_KEY: 'lk_test_key',
      LIVEKIT_API_SECRET: 'lk-test',
      PAID_MEDIA_ENABLED: 'true'
    },
    tokenVerifier: async (token) => tokens[token] || null,
    // The delivery step reads the object's bytes before it hands anything over, so this fake has to
    // answer with a real image rather than an empty body: a 1x1 baseline JPEG.
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({}),
      arrayBuffer: async () => CLEAN_JPEG.buffer.slice(CLEAN_JPEG.byteOffset, CLEAN_JPEG.byteOffset + CLEAN_JPEG.byteLength)
    }),
    firebaseAdminBridge: adminBridge
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        getLedger,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

async function post(baseUrl, path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer buyer_tok' },
    body: JSON.stringify(body)
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

test('a refunded purchase cannot be delivered free on a retry', async () => {
  const srv = await startServer();
  try {
    const ledger = await srv.getLedger();
    await ledger.creditPlayPurchase({
      uid: BUYER, packageId: 'pkg', productId: 'ayer_coins_100', coinsCredited: 40, priceUsd: 0.99, purchaseToken: 'ptok_1'
    });
    await ledger.submitAgeVerification({ uid: BUYER, displayName: 'B', email: 'b@huh.app', dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
    await ledger.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: BUYER, decision: 'APPROVED' });

    const first = await post(srv.baseUrl, '/api/paid-media/unlock', { chatId: CHAT, messageId: MESSAGE });
    assert.equal(first.status, 200, JSON.stringify(first.json));
    const balanceAfterBuy = (await ledger.ensureUser({ uid: BUYER })).wallet.pointsBalance;

    const refund = await ledger.requestPaidMediaRefund({ buyerUid: BUYER, messageId: MESSAGE, deliveryFailed: true });
    assert.equal(refund.status, 'REFUNDED', JSON.stringify(refund));
    const balanceAfterRefund = (await ledger.ensureUser({ uid: BUYER })).wallet.pointsBalance;
    assert.equal(balanceAfterRefund, balanceAfterBuy + 10, 'the coins came back');

    // The retry: the buyer has their coins and must not get the content as well.
    const retry = await post(srv.baseUrl, '/api/paid-media/unlock', { chatId: CHAT, messageId: MESSAGE });
    assert.equal(retry.status, 409, JSON.stringify(retry.json));
    assert.equal(retry.json.error, 'PURCHASE_REFUNDED');
    assert.equal((await ledger.ensureUser({ uid: BUYER })).wallet.pointsBalance, balanceAfterRefund, 'and nothing is charged again');
  } finally {
    await srv.close();
  }
});
