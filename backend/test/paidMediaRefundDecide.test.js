// The admin decision has to say why a refund is being paid, because the answer decides whether the
// content goes too. A policy violation removes it and pays back everyone who bought it; a goodwill
// refund pays the one buyer and leaves the content alone. The outcome of an already-paid buyer is
// read from the ledger, never from the caller.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';

import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';
const CHAT = 'buyerA_seller';
const BUCKET = 'bucket-1';
const gatedUrl = `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/paid_media%2Fseller%2Fm1.jpg?alt=media`;

function fakeBridge({ docs = {} } = {}) {
  const store = new Map(Object.entries(docs));
  return {
    store,
    async getDocument({ path }) {
      return store.has(path)
        ? { configured: true, exists: true, fields: { ...store.get(path) } }
        : { configured: true, exists: false, fields: {} };
    },
    async setDocument({ path, fields = {}, merge = true } = {}) {
      const existing = merge ? { ...(store.get(path) || {}) } : {};
      store.set(path, { ...existing, ...fields });
      return { configured: true, ok: true };
    },
    async deleteDocument({ path } = {}) {
      store.delete(path);
      return { configured: true, ok: true };
    },
    getProjectId: () => 'demo-proj',
    async getAccessTokenForScope() {
      return 'storage-token';
    }
  };
}

function fakeStorage() {
  const deleted = [];
  return {
    deleted,
    async fetchImpl(url, init) {
      const objectPath = decodeURIComponent(String(url).split('/o/')[1].split('?')[0]);
      if (init.method !== 'DELETE') throw new Error(`unexpected ${init.method} ${url}`);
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
      mediaUri: gatedUrl,
      mediaResId: 'res_1',
      isUnlocked: true,
      hasPaidMedia: true
    }
  };
}

async function approveAge(ledger, uid) {
  await ledger.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
  await ledger.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
}

async function setup({ buyers = ['buyerA'], pendingRequest = true } = {}) {
  const bridge = fakeBridge({ docs: fixtures() });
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
    tokenVerifier: async (t) => ({
      'u:buyerA': { uid: 'buyerA', name: 'B', email: 'b@huh.app', isAdmin: false },
      // Deciding a refund pays money out, so the caller is a finance admin: the route stopped
      // accepting a moderation admin when the money permissions were split off the report ones.
      'session:mod': { uid: 'mod_1', name: 'Mod', email: 'mod@huh.app', isAdmin: true, adminRole: 'FINANCE_ADMIN' }
    }[t] || null),
    firebaseAdminBridge: bridge,
    fetchImpl: storage.fetchImpl
  });
  const ledger = await getLedger();
  seedLedgerAdminRolesSync(ledger, { mod_1: 'FINANCE_ADMIN' });
  await approveAge(ledger, 'seller');
  let n = 0;
  for (const uid of buyers) {
    await approveAge(ledger, uid);
    await ledger.creditPlayPurchase({ uid, packageId: 'pkg', productId: 'ayer_coins_100', coinsCredited: 500, priceUsd: 1, purchaseToken: `pt_${uid}_${n++}` });
    await ledger.sendGiftAtomic({
      senderUid: uid,
      recipientUid: 'seller',
      giftId: 'media_m1',
      giftName: 'x',
      coinsCost: 100,
      idempotencyKey: `unlock_m1_${uid}`,
      allowMediaUnlock: true
    });
  }
  let requestId = null;
  if (pendingRequest) {
    const queued = await ledger.requestPaidMediaRefund({ buyerUid: buyers[0], messageId: 'm1', deliveryFailed: false });
    requestId = queued.requestId;
  }
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const decide = (body) => fetch(`${base}/api/admin/paid-media/refunds/decide`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer session:mod' },
    body: JSON.stringify(body)
  });
  const balance = async (uid) => (await ledger.ensureUser({ uid })).wallet.pointsBalance;
  const close = () => new Promise((r) => server.close(r));
  return { bridge, storage, ledger, decide, balance, close, requestId };
}

test('a goodwill refund pays the buyer and leaves the content alone', async () => {
  const s = await setup();
  try {
    const res = await s.decide({ requestId: s.requestId, approve: true, refundType: 'GOODWILL' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.request.status, 'APPROVED');
    assert.equal(body.removal, undefined, 'nothing is removed for a goodwill refund');
    assert.equal(body.sweep, undefined, 'and nobody else is refunded');
    assert.equal(await s.balance('buyerA'), 500);
    // The content is still there: the gated original and the protected document.
    assert.ok(s.bridge.store.has(`private_chats/${CHAT}/protected/m1`));
    const message = s.bridge.store.get(`private_chats/${CHAT}/messages/m1`);
    assert.equal(message.mediaRemovedByModeration, undefined);
    assert.equal(message.isUnlocked, true);
    assert.equal(message.unlockRevoked, true, 'the buyer alone loses the unlock');
  } finally {
    await s.close();
  }
});

test('a policy violation removes the content and pays back every buyer, including the one who asked', async () => {
  const s = await setup({ buyers: ['buyerA', 'buyerB'] });
  try {
    const res = await s.decide({ requestId: s.requestId, approve: true, refundType: 'POLICY_VIOLATION' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.removal.tombstoned, true);
    assert.equal(body.sweep.refundedBuyers, 2);
    assert.equal(body.sweep.refundedCoins, 200);
    assert.equal(body.sweep.remainingBuyers, 0);
    // The requesting buyer was paid by the sweep, so the decision reads APPROVED from the ledger
    // record instead of failing with ALREADY_REFUNDED.
    assert.equal(body.request.status, 'APPROVED');
    assert.equal(body.refund.alreadyRefunded, true);
    assert.equal(await s.balance('buyerA'), 500);
    assert.equal(await s.balance('buyerB'), 500);
    assert.equal(s.bridge.store.has(`private_chats/${CHAT}/protected/m1`), false);
    const message = s.bridge.store.get(`private_chats/${CHAT}/messages/m1`);
    assert.equal(message.isUnlocked, false);
    assert.equal(message.mediaRemovedByModeration, true);
  } finally {
    await s.close();
  }
});

test('a retried decision refunds nobody twice', async () => {
  const s = await setup({ buyers: ['buyerA', 'buyerB'] });
  try {
    const first = await s.decide({ requestId: s.requestId, approve: true, refundType: 'POLICY_VIOLATION' });
    assert.equal(first.status, 200);
    const second = await s.decide({ requestId: s.requestId, approve: true, refundType: 'POLICY_VIOLATION' });
    assert.equal(second.status, 200);
    const body = await second.json();
    assert.equal(body.duplicate, true);
    assert.equal(await s.balance('buyerA'), 500);
    assert.equal(await s.balance('buyerB'), 500);
  } finally {
    await s.close();
  }
});

test('a decision without a refund type is refused and nothing moves', async () => {
  const s = await setup();
  try {
    const res = await s.decide({ requestId: s.requestId, approve: true });
    assert.equal(res.status, 400);
    assert.equal(await s.balance('buyerA'), 400, 'the buyer was charged and not paid back');
    const queued = await s.ledger.getPaidMediaRefundRequest({ requestId: s.requestId });
    assert.equal(queued.status, 'PENDING');
  } finally {
    await s.close();
  }
});

test('a violation cannot be refused while its content stays', async () => {
  const s = await setup();
  try {
    const res = await s.decide({ requestId: s.requestId, approve: false, refundType: 'POLICY_VIOLATION' });
    assert.equal(res.status, 400);
    assert.ok(s.bridge.store.has(`private_chats/${CHAT}/protected/m1`));
    const queued = await s.ledger.getPaidMediaRefundRequest({ requestId: s.requestId });
    assert.equal(queued.status, 'PENDING');
  } finally {
    await s.close();
  }
});

test('an already-refunded record that is not this buyer\'s message fails closed', async () => {
  const s = await setup();
  try {
    // A refund entry under this message's key that names a different message: the ledger holds a
    // record, but it is not proof that this buyer was paid for this image.
    // The key the refund path writes for this purchase's target: the ledger holds a record under it,
    // but the row names a different message, so it is not proof this buyer was paid for this image.
    s.ledger.idempotencyKeys.add('media_refund_m1_buyerA_100');
    s.ledger.ledger.push({
      uid: 'buyerA',
      entryType: 'MEDIA_REFUND',
      bucket: 'POINTS',
      delta: 100,
      balanceAfter: 500,
      idempotencyKey: `media_refund_m1_buyerA_100`,
      referenceId: 'some_other_message',
      createdAtMs: s.ledger.now(),
      metadata: { messageId: 'some_other_message', sellerUid: 'seller' }
    });
    const result = await s.ledger.decidePaidMediaRefund({
      requestId: s.requestId,
      reviewerUid: 'mod_1',
      approve: true,
      note: ''
    });
    assert.equal(result.reason, 'ALREADY_REFUNDED');
    assert.equal(result.request.status, 'FAILED');
    assert.equal(result.refund, undefined, 'no refund is recorded for a record that does not match');
  } finally {
    await s.close();
  }
});

test('a policy-violation refund records the removal in the audit log', async () => {
  const s = await setup();
  try {
    const res = await s.decide({ requestId: s.requestId, approve: true, refundType: 'POLICY_VIOLATION' });
    assert.equal(res.status, 200, `decide answered ${res.status}`);
    const rows = await s.ledger.getAuditLogs({ action: 'MODERATION_CONTENT_TAKEN_DOWN' });
    assert.equal(rows.length, 1, `the removal is in the audit log, got ${rows.length}`);
    assert.equal(rows[0].actorUid, 'mod_1', 'naming the admin who made the decision');
    assert.equal(rows[0].targetId, 'm1');
    assert.equal(rows[0].details.source, 'REFUND_DECISION_POLICY_VIOLATION', 'and which lever removed it');
    assert.equal(rows[0].details.refundRequestId, s.requestId, 'linked to the refund it came from');
  } finally {
    await s.close();
  }
});
