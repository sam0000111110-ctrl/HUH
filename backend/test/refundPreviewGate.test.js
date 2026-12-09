// Confirming a moderation violation on a paid chat image moves money, so the caller has to be
// allowed to move money. Before this, a moderator holding only MODERATION_SAMPLES confirmed the
// violation and every buyer was refunded by the same request; the refund lever next door already
// required PAYOUTS_REVIEW. The confirmation now removes the content either way, and without the
// permission it answers with the reason and the money that would have moved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, PostgresLedgerStore } from '../src/ledgerStore.js';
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

function startServer() {
  const env = {
    LIVEKIT_URL: 'wss://test.livekit.local',
    LIVEKIT_API_KEY: 'lk_test_key',
    LIVEKIT_API_SECRET: 'lk-test',
    PAID_MEDIA_ENABLED: 'true',
    // This file is about the permission gate, so the refund lever is on: with it off nothing
    // refunds automatically anywhere, which is `refundFlagKillSwitch.test.js`'s subject.
    PAID_MEDIA_TAKEDOWN_REFUND_ENABLED: 'true',
    ADMIN_ROLE_MAP: 'mod_admin:MODERATION_ADMIN,sup_admin:SUPER_ADMIN'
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
    'u:sup_admin': { uid: 'sup_admin', name: 'Sup', email: 'sup@huh.app', isAdmin: false }
  };
  const { server, getLedger } = createCallServer({
    env,
    tokenVerifier: async (token) => tokens[token] || null,
    firebaseAdminBridge: adminBridge,
    fetchImpl
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', async () => {
      // The gate reads the admin role from the ledger; a token claim is only a mirror of it.
      seedLedgerAdminRolesSync(await getLedger(), { mod_admin: 'MODERATION_ADMIN', sup_admin: 'SUPER_ADMIN' });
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

test('a moderator without PAYOUTS_REVIEW confirms the violation and the refund does not move', async () => {
  const srv = await startServer();
  try {
    const ledger = await srv.getLedger();
    await seedPurchase(ledger);
    const sample = await queuedChatMediaSample(ledger);
    const buyerBefore = (await ledger.ensureUser({ uid: 'uidBuyer1' })).wallet.pointsBalance;

    const res = await api(srv.baseUrl, 'POST', `/api/admin/moderation/samples/${sample.id}/review`, 'u:mod_admin', {
      decision: 'CONFIRMED'
    });

    assert.equal(res.status, 200, JSON.stringify(res.json));
    // The money first: this is the assertion that fails on the old code.
    const buyerAfter = (await ledger.ensureUser({ uid: 'uidBuyer1' })).wallet.pointsBalance;
    assert.equal(buyerAfter, buyerBefore, `no coins moved (buyer ${buyerBefore} -> ${buyerAfter})`);
    assert.equal(refundRows(ledger).length, 0, 'no refund entry was written');
    assert.equal((await ledger.ensureUser({ uid: 'uidSeller1' })).wallet.hostEarningsCoins, 100, 'the seller was not clawed back');
    assert.equal(res.json.refundSkipped, 'PAYOUTS_REVIEW_REQUIRED', 'the skip is in the response, not only in a log');
    assert.equal(res.json.refundPreview.wouldRefundBuyers, 1);
    assert.equal(res.json.refundPreview.wouldRefundCoins, 100, 'the caller is shown the money it did not move');
    assert.equal(res.json.cascade.owedBuyers, 1, 'the buyer it did not pay is counted as owed, not as zero');
    assert.equal(res.json.cascade.owedCoins, 100);
    // The content still goes: the removal is moderation's call and does not wait for finance.
    assert.equal(res.json.chatMediaReview.applied, true);
    assert.equal(res.json.chatMediaReview.cascade.removed, true);
  } finally {
    await srv.close();
  }
});

test('the same confirmation from a caller who holds PAYOUTS_REVIEW refunds the buyer', async () => {
  const srv = await startServer();
  try {
    const ledger = await srv.getLedger();
    await seedPurchase(ledger);
    const sample = await queuedChatMediaSample(ledger);

    const res = await api(srv.baseUrl, 'POST', `/api/admin/moderation/samples/${sample.id}/review`, 'u:sup_admin', {
      decision: 'CONFIRMED'
    });

    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.refundSkipped, undefined, 'nothing was skipped');
    assert.equal(res.json.cascade.refundedBuyers, 1);
    assert.equal(res.json.cascade.refundedCoins, 100);
    assert.equal(refundRows(ledger).length > 0, true, 'the refund entry exists');
  } finally {
    await srv.close();
  }
});

test('the preview route is read-only, needs PAYOUTS_REVIEW, and matches what the refund pays', async () => {
  const srv = await startServer();
  try {
    const ledger = await srv.getLedger();
    await seedPurchase(ledger);

    const refused = await api(srv.baseUrl, 'GET', `/api/admin/paid-media/refund-preview?messageId=${MSG}`, 'u:mod_admin');
    assert.equal(refused.status, 403, 'a moderator cannot read the refund preview');

    const first = await api(srv.baseUrl, 'GET', `/api/admin/paid-media/refund-preview?messageId=${MSG}`, 'u:sup_admin');
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal(first.json.wouldRefundBuyers, 1);
    assert.equal(first.json.wouldRefundCoins, 100);

    const entriesBefore = ledger.ledger.length;
    const second = await api(srv.baseUrl, 'GET', `/api/admin/paid-media/refund-preview?messageId=${MSG}`, 'u:sup_admin');
    assert.deepEqual(second.json, first.json, 'asking twice reads the same answer');
    assert.equal(ledger.ledger.length, entriesBefore, 'the preview wrote nothing');

    const paid = await ledger.refundTakenDownPaidMedia({ messageId: MSG, sellerUid: 'uidSeller1', actorUid: 'sup_admin' });
    assert.equal(paid.refunds.length, first.json.wouldRefundBuyers, 'the preview and the refund agree on buyers');
    assert.equal(
      paid.refunds.reduce((t, r) => t + Number(r.refundedCoins || 0), 0),
      first.json.wouldRefundCoins,
      'the preview and the refund agree on coins'
    );

    const after = await api(srv.baseUrl, 'GET', `/api/admin/paid-media/refund-preview?messageId=${MSG}`, 'u:sup_admin');
    assert.equal(after.json.wouldRefundBuyers, 0, 'a refunded buyer is not owed again');
    assert.equal(after.json.alreadyRefundedBuyers, 1);
    assert.equal(after.json.alreadyRefundedCoins, 100);
  } finally {
    await srv.close();
  }
});

test('both stores answer the preview the same way', async () => {
  const store = new MemoryLedgerStore({
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), FIRST_PURCHASE_BONUS_PERCENT: '0', RANK_GIFT_DISCOUNT_ENABLED: 'false' }
  });
  await seedPurchase(store);
  const preview = await store.previewTakenDownPaidMedia({ messageId: MSG, sellerUid: 'uidSeller1' });
  assert.equal(preview.wouldRefundBuyers, 1);
  assert.equal(preview.wouldRefundCoins, 100);
  assert.equal(preview.buyers[0].buyerUid, 'uidBuyer1');
  assert.equal(preview.buyers[0].alreadyRefunded, false);
  // The Postgres twin is exercised in the database-gated suite; this asserts the memory half is
  // wired and that the shape the route reads is the shape the store answers.
});

test('the Postgres preview binds its parameters and writes nothing', async () => {
  // Same shim the refund queue uses: Postgres refuses a statement whose $n placeholders do not
  // match the bound parameters, and that class of bug is invisible to a harness that ignores it.
  const seen = [];
  const rowsFor = (sql) => {
    if (/entry_type = 'GIFT_SENT'/.test(sql)) {
      return [{ uid: 'buyerA', delta: -100, metadata: { giftId: `media_${MSG}`, recipientUid: 'uidSeller1', fundedPaidCoins: 100 } }];
    }
    return [];
  };
  const client = {
    query: async (sql, params = []) => {
      const text = String(sql).trim();
      seen.push({ sql: text, params });
      if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(text)) return { rows: [], rowCount: 0 };
      const placeholders = new Set([...text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
      if (placeholders.size !== params.length) {
        const err = new Error(`bind message supplies ${params.length} parameters, but prepared statement requires ${placeholders.size}`);
        err.code = '08P01';
        throw err;
      }
      const rows = rowsFor(text) || [];
      return { rows, rowCount: rows.length };
    },
    release: () => {}
  };
  const pool = { query: (sql, params) => client.query(sql, params), connect: async () => client, end: async () => {} };
  const store = new PostgresLedgerStore({ pool, env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32) } });

  const preview = await store.previewTakenDownPaidMedia({ messageId: MSG, sellerUid: 'uidSeller1' });

  assert.equal(preview.wouldRefundBuyers, 1);
  assert.equal(preview.wouldRefundCoins, 100);
  assert.equal(preview.alreadyRefundedBuyers, 0);
  assert.equal(
    seen.some((entry) => /\b(INSERT|UPDATE|DELETE)\b/i.test(entry.sql)),
    false,
    'the preview is read-only in the Postgres store too'
  );
});
