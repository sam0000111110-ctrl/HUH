// Confirming a moderation violation on a paid chat image moves money, so the caller has to be
// allowed to move money. Before this, a moderator holding only MODERATION_SAMPLES confirmed the
// violation and every buyer was refunded by the same request; the refund lever next door already
// required PAYOUTS_REVIEW. The confirmation now removes the content either way, and without the
// permission it answers with the reason and the money that would have moved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const CHAT = 'uidBuyer1_uidSeller1';
const MSG = 'msg_refund_gate_1';
const BUCKET_URL = 'https://firebasestorage.googleapis.com/v0/b/huh-test.appspot.com/o/';

async function approve(store, uid) {
  await store.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
}

function startServer(extraEnv = {}) {
  const env = {
    LIVEKIT_URL: 'wss://test.livekit.local',
    LIVEKIT_API_KEY: 'lk_test_key',
    LIVEKIT_API_SECRET: 'lk-test',
    PAID_MEDIA_ENABLED: 'true',
    ADMIN_ROLE_MAP: 'mod_admin:MODERATION_ADMIN,sup_admin:SUPER_ADMIN',
    ...extraEnv
  };
  const documents = [];
  const store = new Map(Object.entries({
    [`private_chats/${CHAT}/protected/${MSG}`]: {
      senderId: 'uidSeller1',
      participantIds: ['uidBuyer1', 'uidSeller1'],
      mediaStoragePath: `paid_media/${CHAT}/uidSeller1/${MSG}.jpg`,
      mediaUri: `${BUCKET_URL}paid_media%2F${CHAT}%2FuidSeller1%2F${MSG}.jpg?alt=media`
    },
    [`private_chats/${CHAT}/messages/${MSG}`]: {
      senderId: 'uidSeller1',
      participantIds: ['uidBuyer1', 'uidSeller1'],
      isUnlocked: true,
      hasPaidMedia: true,
      mediaPriceCoins: 100
    }
  }));
  const adminBridge = {
    setDocument: async ({ path, fields }) => {
      documents.push({ path, fields });
      const clean = String(path).replace(/^\/+/, '');
      store.set(clean, { ...(store.get(clean) || {}), ...fields });
      return { configured: true, ok: true };
    },
    getDocument: async ({ path }) => {
      const clean = String(path).replace(/^\/+/, '');
      const doc = store.get(clean);
      return doc ? { configured: true, exists: true, fields: doc } : { configured: true, exists: false, fields: {} };
    },
    deleteDocument: async ({ path }) => {
      store.delete(String(path).replace(/^\/+/, ''));
      return { configured: true, ok: true, existed: true };
    },
    getProjectId: () => 'huh-test',
    getStorageBucket: () => 'huh-test.appspot.com',
    getAccessTokenForScope: async () => 'scoped_tok'
  };
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '' });
  const tokens = {
    'u:mod_admin': { uid: 'mod_admin', name: 'Mod', email: 'mod@huh.app', isAdmin: false },
    'u:sup_admin': { uid: 'sup_admin', name: 'Sup', email: 'sup@huh.app', isAdmin: false },
    'u:uidBuyer1': { uid: 'uidBuyer1', name: 'Buyer', email: 'buyer@huh.app', isAdmin: false }
  };
  const { server, getLedger } = createCallServer({
    env,
    tokenVerifier: async (token) => tokens[token] || null,
    firebaseAdminBridge: adminBridge,
    fetchImpl
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', async () => {
      // The gate reads the admin role from the ledger; the map only names who may adopt one.
      seedLedgerAdminRolesSync(await getLedger(), { mod_admin: 'MODERATION_ADMIN', sup_admin: 'SUPER_ADMIN' });
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        getLedger,
        store,
        documents,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

async function api(baseUrl, method, path, token, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

// One buyer paid 100 coins for the image, so a confirmation has 100 coins to give back.
async function seedPurchase(ledger) {
  await approve(ledger, 'uidSeller1');
  await approve(ledger, 'uidBuyer1');
  await ledger.creditPlayPurchase({
    uid: 'uidBuyer1', packageId: 'pkg_x', productId: 'ayer_coins_100', coinsCredited: 500, priceUsd: 1, purchaseToken: 'pt_gate_1'
  });
  await ledger.sendGiftAtomic({
    senderUid: 'uidBuyer1', recipientUid: 'uidSeller1', giftId: `media_${MSG}`, giftName: 'x', coinsCost: 100,
    idempotencyKey: `unlock_${MSG}_uidBuyer1`, allowMediaUnlock: true
  });
}

async function queuedChatMediaSample(ledger) {
  return ledger.createModerationSample({
    userUid: 'uidSeller1',
    sampleType: 'CHAT_MEDIA',
    status: 'PENDING_MANUAL_REVIEW',
    provider: 'manual_fallback',
    details: `chat=${CHAT};message=${MSG}`
  });
}


const refundRows = (ledger) => ledger.ledger.filter((e) => e.referenceId === MSG && /REFUND/.test(String(e.entryType)));

test('with the refund lever off, a confirmation removes the image and refunds nobody', async () => {
  const srv = await startServer(); // PAID_MEDIA_TAKEDOWN_REFUND_ENABLED is unset, which is off
  try {
    const ledger = await srv.getLedger();
    await seedPurchase(ledger);
    const sample = await queuedChatMediaSample(ledger);
    const buyerBefore = (await ledger.ensureUser({ uid: 'uidBuyer1' })).wallet.pointsBalance;

    const res = await api(srv.baseUrl, 'POST', `/api/admin/moderation/samples/${sample.id}/review`, 'u:sup_admin', {
      decision: 'CONFIRMED'
    });

    assert.equal(res.status, 200, JSON.stringify(res.json));
    const buyerAfter = (await ledger.ensureUser({ uid: 'uidBuyer1' })).wallet.pointsBalance;
    assert.equal(buyerAfter, buyerBefore, `nothing refunded automatically while the lever is off (buyer ${buyerBefore} -> ${buyerAfter})`);
    assert.equal(refundRows(ledger).length, 0, 'no refund entry was written');
    assert.equal(res.json.refundSkipped, 'PAID_MEDIA_REFUND_DISABLED', 'the reason names the lever, not the permission');
    assert.equal(res.json.refundPreview.wouldRefundCoins, 100, 'the money it did not move is in the answer');
    assert.equal(res.json.chatMediaReview.applied, true, 'the removal still happens');
  } finally {
    await srv.close();
  }
});

test('with the lever on, the same confirmation refunds the buyer', async () => {
  const srv = await startServer({ PAID_MEDIA_TAKEDOWN_REFUND_ENABLED: 'true' });
  try {
    const ledger = await srv.getLedger();
    await seedPurchase(ledger);
    const sample = await queuedChatMediaSample(ledger);

    const res = await api(srv.baseUrl, 'POST', `/api/admin/moderation/samples/${sample.id}/review`, 'u:sup_admin', {
      decision: 'CONFIRMED'
    });

    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.refundSkipped, undefined);
    assert.equal(res.json.cascade.refundedBuyers, 1);
    assert.equal(res.json.cascade.refundedCoins, 100);
  } finally {
    await srv.close();
  }
});

test('with the lever off, a delivery-failure refund still pays the buyer', async () => {
  // The kill switch stops takedown refunds, not refunds for a buyer who paid and got nothing.
  // This case passes before the change too: it is here so a later reading of "nothing refunds"
  // cannot quietly take money off someone the platform failed.
  const srv = await startServer(); // PAID_MEDIA_TAKEDOWN_REFUND_ENABLED unset, which is off
  try {
    const ledger = await srv.getLedger();
    await seedPurchase(ledger);
    // The image was removed before it could be delivered: the message says so, which is the same
    // marker a takedown writes.
    const msgPath = `private_chats/${CHAT}/messages/${MSG}`;
    srv.store.set(msgPath, { ...(srv.store.get(msgPath) || {}), mediaRemovedByModeration: true });

    const res = await api(srv.baseUrl, 'POST', '/api/paid-media/refund', 'u:uidBuyer1', {
      chatId: CHAT,
      messageId: MSG
    });

    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.status, 'REFUNDED', 'a delivery failure is refunded on the spot, lever or no lever');
    assert.equal(refundRows(ledger).length > 0, true, 'the refund entry exists');
  } finally {
    await srv.close();
  }
});
