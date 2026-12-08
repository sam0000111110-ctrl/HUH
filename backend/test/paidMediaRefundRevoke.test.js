// A refund pays the buyer back; it also has to take the delivered copies away.
//
// The ledger half is covered in paidMediaRefund.test.js. This covers the other half: the flag the
// app reads to stop offering the content, and the objects that would otherwise stay behind a URL
// that still resolves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { revokeRefundedPaidMedia, privateChatIdFor } from '../src/paidMediaRefundRevoke.js';

const CHAT = 'buyerA_seller';
const BUCKET = 'bucket-1';
const gatedUrl = `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/paid_media%2Fseller%2Fm1.jpg?alt=media`;
const deliveredUrl = `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/delivered_paid%2F${CHAT}%2Fm1.jpg?alt=media`;

function fakeBridge({ docs = {}, setDocumentThrows = false } = {}) {
  const store = new Map(Object.entries(docs));
  const written = [];
  return {
    store,
    written,
    async getDocument({ path }) {
      return store.has(path)
        ? { configured: true, exists: true, fields: { ...store.get(path) } }
        : { configured: true, exists: false, fields: {} };
    },
    async setDocument({ path, fields = {}, merge = true } = {}) {
      if (setDocumentThrows) throw new Error('firestore write failed (500)');
      written.push({ path, fields });
      const existing = merge ? { ...(store.get(path) || {}) } : {};
      store.set(path, { ...existing, ...fields });
      return { configured: true, ok: true };
    },
    getProjectId: () => 'demo-proj',
    async getAccessTokenForScope() {
      return 'storage-token';
    }
  };
}

function fakeStorage({ failPaths = new Set(), failTimes = 0 } = {}) {
  const deleted = [];
  let failuresLeft = failTimes;
  return {
    deleted,
    async fetchImpl(url, init) {
      const objectPath = decodeURIComponent(String(url).split('/o/')[1].split('?')[0]);
      if (init.method !== 'DELETE') throw new Error(`unexpected ${init.method} ${url}`);
      if (failPaths.has(objectPath) || failuresLeft > 0) {
        if (!failPaths.has(objectPath)) failuresLeft -= 1;
        return new Response('{"error":{"message":"boom"}}', { status: 500 });
      }
      deleted.push(objectPath);
      return new Response('', { status: 200 });
    }
  };
}

function fixtures() {
  return {
    [`private_chats/${CHAT}/protected/m1`]: {
      senderId: 'seller',
      mediaStoragePath: 'paid_media/seller/m1.jpg',
      mediaUri: gatedUrl
    },
    [`private_chats/${CHAT}/messages/m1`]: {
      senderId: 'seller',
      participantIds: ['buyerA', 'seller'],
      mediaUri: deliveredUrl,
      mediaResId: 'res_1',
      isUnlocked: true,
      hasPaidMedia: true,
      timestamp: 1_750_000_000_000
    }
  };
}

test('the delivered copies and their tiers are deleted, and the message is flagged', async () => {
  const bridge = fakeBridge({ docs: fixtures() });
  const storage = fakeStorage();

  const result = await revokeRefundedPaidMedia({
    adminBridge: bridge,
    fetchImpl: storage.fetchImpl,
    chatId: CHAT,
    messageId: 'm1',
    buyerUid: 'buyerA',
    sellerUid: 'seller'
  });

  assert.equal(result.revoked, true);
  assert.equal(result.complete, true);
  assert.equal(result.failedObjects.length, 0);
  // The delivered copies and their three tiers, on the backend-owned path and on the seller path.
  for (const suffix of ['', '_t1', '_t2', '_t3']) {
    assert.ok(storage.deleted.includes(`delivered_paid/${CHAT}/m1${suffix}.jpg`), `delivered ${suffix}`);
    assert.ok(storage.deleted.includes(`private_chats/${CHAT}/seller/m1${suffix}.jpg`), `seller path ${suffix}`);
  }
  assert.equal(bridge.store.get(`private_chats/${CHAT}/messages/m1`).unlockRevoked, true);
});

test('a refund is not a removal: the gated original, the protected document and the seller fields stay', async () => {
  const bridge = fakeBridge({ docs: fixtures() });
  const storage = fakeStorage();

  await revokeRefundedPaidMedia({
    adminBridge: bridge,
    fetchImpl: storage.fetchImpl,
    chatId: CHAT,
    messageId: 'm1',
    buyerUid: 'buyerA',
    sellerUid: 'seller'
  });

  assert.equal(storage.deleted.includes('paid_media/seller/m1.jpg'), false);
  assert.ok(bridge.store.has(`private_chats/${CHAT}/protected/m1`));
  const message = bridge.store.get(`private_chats/${CHAT}/messages/m1`);
  // The seller's screen renders from these; a null would offer a fresh unlock purchase.
  assert.equal(message.mediaUri, deliveredUrl);
  assert.equal(message.mediaResId, 'res_1');
  assert.equal(message.isUnlocked, true);
  assert.equal(message.hasPaidMedia, true);
  assert.deepEqual(message.participantIds, ['buyerA', 'seller']);
});

test('the chat id is derived from the two uids when it is not passed', async () => {
  assert.equal(privateChatIdFor('seller', 'buyerA'), 'buyerA_seller');
  assert.equal(privateChatIdFor(' buyerA ', 'seller'), 'buyerA_seller');

  const bridge = fakeBridge({ docs: fixtures() });
  const storage = fakeStorage();
  const result = await revokeRefundedPaidMedia({
    adminBridge: bridge,
    fetchImpl: storage.fetchImpl,
    messageId: 'm1',
    buyerUid: 'buyerA',
    sellerUid: 'seller'
  });

  assert.equal(result.chatId, 'buyerA_seller');
  assert.equal(result.revoked, true);
  assert.equal(
    await revokeRefundedPaidMedia({ adminBridge: bridge, messageId: 'm1', buyerUid: 'buyerA' }).then((r) => r.reason),
    'NO_CHAT_ID'
  );
});

test('a delete that fails is reported, the flag is still written, and a retry finishes the job', async () => {
  const bridge = fakeBridge({ docs: fixtures() });
  const flaky = fakeStorage({ failTimes: 1 });

  const first = await revokeRefundedPaidMedia({
    adminBridge: bridge,
    fetchImpl: flaky.fetchImpl,
    chatId: CHAT,
    messageId: 'm1',
    buyerUid: 'buyerA',
    sellerUid: 'seller'
  });

  assert.equal(first.revoked, true, 'the buyer must not keep seeing the content because a delete failed');
  assert.equal(first.complete, false);
  assert.equal(first.failedObjects.length, 1);

  const clean = fakeStorage();
  const second = await revokeRefundedPaidMedia({
    adminBridge: bridge,
    fetchImpl: clean.fetchImpl,
    chatId: CHAT,
    messageId: 'm1',
    buyerUid: 'buyerA',
    sellerUid: 'seller'
  });
  assert.equal(second.complete, true);
  assert.ok(clean.deleted.includes(`delivered_paid/${CHAT}/m1.jpg`));
  assert.ok(clean.deleted.includes(first.failedObjects[0]));
});

test('a message document that is gone is reported instead of thrown', async () => {
  const bridge = fakeBridge({ docs: {} });
  const result = await revokeRefundedPaidMedia({
    adminBridge: bridge,
    fetchImpl: fakeStorage().fetchImpl,
    chatId: CHAT,
    messageId: 'm1',
    buyerUid: 'buyerA',
    sellerUid: 'seller'
  });
  assert.equal(result.revoked, false);
  assert.equal(result.reason, 'MESSAGE_NOT_FOUND');
});

// The wiring: an auto-granted refund through the route the app calls must come back with the
// revocation on it, not only a paid-back balance.
test('POST /api/paid-media/refund revokes the delivered copies on an auto-granted refund', async () => {
  const bridge = fakeBridge({
    docs: {
      // Tombstoned by moderation: the delivery failed, so the refund is granted on the spot rather
      // than queued, which is the path this test is about.
      [`private_chats/${CHAT}/messages/m1`]: {
        senderId: 'seller',
        participantIds: ['buyerA', 'seller'],
        mediaUri: deliveredUrl,
        mediaResId: 'res_1',
        isUnlocked: true,
        hasPaidMedia: true,
        mediaRemovedByModeration: true
      }
    }
  });
  const storage = fakeStorage();
  const { server, getLedger } = createCallServer({
    env: {
      LIVEKIT_URL: 'wss://t.local',
      LIVEKIT_API_KEY: 'k',
      LIVEKIT_API_SECRET: 's-12345678901234567890',
      PAID_MEDIA_ENABLED: 'true',
      FIRST_PURCHASE_BONUS_PERCENT: '0',
      RANK_GIFT_DISCOUNT_ENABLED: 'false'
    },
    tokenVerifier: async (t) => ({ 'u:buyerA': { uid: 'buyerA', name: 'B', email: 'b@huh.app', isAdmin: false } }[t] || null),
    firebaseAdminBridge: bridge,
    fetchImpl: storage.fetchImpl
  });
  const ledger = await getLedger();
  await ledger.submitAgeVerification({ uid: 'seller', displayName: 'S', email: 's@e.com', dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
  await ledger.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'seller', decision: 'APPROVED' });
  await ledger.submitAgeVerification({ uid: 'buyerA', displayName: 'B', email: 'b@e.com', dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
  await ledger.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'buyerA', decision: 'APPROVED' });
  await ledger.creditPlayPurchase({ uid: 'buyerA', packageId: 'pkg', productId: 'ayer_coins_100', coinsCredited: 500, priceUsd: 1, purchaseToken: 'pt_1' });
  await ledger.sendGiftAtomic({
    senderUid: 'buyerA',
    recipientUid: 'seller',
    giftId: 'media_m1',
    giftName: 'x',
    coinsCost: 100,
    idempotencyKey: 'unlock_m1_buyerA',
    allowMediaUnlock: true
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const res = await fetch(`${base}/api/paid-media/refund`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer u:buyerA' },
      body: JSON.stringify({ chatId: CHAT, messageId: 'm1' })
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'REFUNDED');
    assert.equal(body.refund.refundedCoins, 100);
    assert.equal(body.revocation.revoked, true);
    assert.equal(body.revocation.chatId, CHAT);
    assert.equal(bridge.store.get(`private_chats/${CHAT}/messages/m1`).unlockRevoked, true);
    assert.ok(storage.deleted.includes(`delivered_paid/${CHAT}/m1.jpg`));
    assert.equal((await ledger.ensureUser({ uid: 'buyerA' })).wallet.pointsBalance, 500);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
