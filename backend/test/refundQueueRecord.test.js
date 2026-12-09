// A refund the caller was not allowed to pay used to live only in the response body: the buyer was
// owed coins, the image was gone, and the only statement of it was a field in a request a moderator
// may never open again. A skipped refund is now written to the refund queue an admin already reads,
// one PENDING row per buyer with the reason in its note, so approving it later is a queue item.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PostgresLedgerStore } from '../src/ledgerStore.js';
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

test('a skipped refund is written to the refund queue, with the reason, so approving it is a queue item', async () => {
  // The lever on, so the skip is about the caller's permission rather than the deployment's switch.
  const srv = await startServer({ PAID_MEDIA_TAKEDOWN_REFUND_ENABLED: 'true' });
  try {
    const ledger = await srv.getLedger();
    await seedPurchase(ledger);
    const sample = await queuedChatMediaSample(ledger);

    // A moderator: the removal is theirs, the refund is not, so this is the skip path.
    const res = await api(srv.baseUrl, 'POST', `/api/admin/moderation/samples/${sample.id}/review`, 'u:mod_admin', { decision: 'CONFIRMED' });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.refundSkipped, 'PAYOUTS_REVIEW_REQUIRED');
    assert.equal(refundRows(ledger).length, 0, 'still nothing paid');

    // The row in the queue is the point: without it the debt exists only in the response body.
    const queue = await api(srv.baseUrl, 'GET', '/api/admin/paid-media/refunds?status=PENDING', 'u:sup_admin');
    assert.equal(queue.status, 200, JSON.stringify(queue.json));
    assert.equal(queue.json.rows.length, 1, 'the admin queue shows it');
    const row = queue.json.rows[0];
    assert.equal(row.messageId, MSG);
    assert.equal(row.buyerUid, 'uidBuyer1');
    assert.equal(row.sellerUid, 'uidSeller1');
    assert.equal(row.coins, 100);
    assert.equal(row.status, 'PENDING');
    assert.equal(row.note, 'PAYOUTS_REVIEW_REQUIRED', 'the row says why it is there');
    assert.equal(row.reviewerUid, null, 'nobody reviewed it yet');
    assert.equal(res.json.cascade.refundQueued, 1, 'the response says it was queued, not just mentioned');

    // A second confirmation of the same message does not queue the buyer twice.
    const again = await api(srv.baseUrl, 'POST', `/api/admin/moderation/samples/${sample.id}/review`, 'u:mod_admin', { decision: 'CONFIRMED' });
    assert.equal(again.status, 200);
    assert.equal(again.json.cascade.refundQueued, 0, 'the pending row is found, not duplicated');
    const queue2 = await api(srv.baseUrl, 'GET', '/api/admin/paid-media/refunds?status=PENDING', 'u:sup_admin');
    assert.equal(queue2.json.rows.length, 1);

    // And approving it pays: the money moves through the queue an admin already reads.
    const decided = await api(srv.baseUrl, 'POST', '/api/admin/paid-media/refunds/decide', 'u:sup_admin', {
      requestId: row.id,
      refundType: 'GOODWILL',
      approve: true
    });
    assert.equal(decided.status, 200, JSON.stringify(decided.json));
    assert.equal(refundRows(ledger).length > 0, true, 'the approval paid the buyer');
    const queue3 = await api(srv.baseUrl, 'GET', '/api/admin/paid-media/refunds?status=PENDING', 'u:sup_admin');
    assert.equal(queue3.json.rows.length, 0, 'the row left the pending queue');
  } finally {
    await srv.close();
  }
});

test('the Postgres queue insert binds its parameters and lets the index refuse a duplicate', async () => {
  const seen = [];
  const rowsFor = (sql) => {
    if (/entry_type = 'GIFT_SENT'/.test(sql)) {
      return [{ uid: 'buyerA', delta: -100, created_at: new Date(Date.now() - 60_000).toISOString(), metadata: { giftId: `media_${MSG}`, recipientUid: 'uidSeller1', fundedPaidCoins: 100 } }];
    }
    if (/INSERT INTO media_refund_requests/.test(sql)) return [{ id: 'refund_pg_1' }];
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

  const out = await store.queueTakedownRefundRequests({ messageId: MSG, sellerUid: 'uidSeller1', note: 'PAYOUTS_REVIEW_REQUIRED' });

  assert.equal(out.createdCount, 1);
  // The caller maps .id over the created rows, so a bare id here answered [null] on Postgres.
  assert.deepEqual(out.created, [{ id: 'refund_pg_1' }]);
  assert.deepEqual(out.existingRequestIds, []);
  const insert = seen.find((entry) => /INSERT INTO media_refund_requests/.test(entry.sql));
  assert.ok(insert, 'the row is written');
  assert.equal(insert.params[6], 'PAYOUTS_REVIEW_REQUIRED', 'the note travels with the row');
  assert.match(insert.sql, /ON CONFLICT \(message_id, buyer_uid\) WHERE status = 'PENDING' DO NOTHING/);
});

test('a buyer already in the queue is reported by id rather than skipped silently', async () => {
  const seen = [];
  const rowsFor = (sql) => {
    if (/entry_type = 'GIFT_SENT'/.test(sql)) {
      return [{ uid: 'buyerA', delta: -100, created_at: new Date(Date.now() - 60_000).toISOString(), metadata: { giftId: `media_${MSG}`, recipientUid: 'uidSeller1', fundedPaidCoins: 100 } }];
    }
    if (/FROM media_refund_requests/.test(sql)) return [{ id: 'refund_pending_9' }];
    return [];
  };
  const client = {
    query: async (sql, params = []) => {
      const text = String(sql).trim();
      seen.push({ sql: text, params });
      if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(text)) return { rows: [], rowCount: 0 };
      const rows = rowsFor(text) || [];
      return { rows, rowCount: rows.length };
    },
    release: () => {}
  };
  const pool = { query: (sql, params) => client.query(sql, params), connect: async () => client, end: async () => {} };
  const store = new PostgresLedgerStore({ pool, env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32) } });

  const out = await store.queueTakedownRefundRequests({ messageId: MSG, sellerUid: 'uidSeller1' });

  assert.equal(out.createdCount, 0, 'the pending row is found, not duplicated');
  assert.deepEqual(out.existingRequestIds, ['refund_pending_9'], 'the existing request is named');
  assert.equal(seen.some((entry) => /INSERT INTO media_refund_requests/.test(entry.sql)), false, 'no second row is written');
});

test('with the refund lever off the debt is still queued, and nothing is paid', async () => {
  const srv = await startServer(); // PAID_MEDIA_TAKEDOWN_REFUND_ENABLED unset, which is off
  try {
    const ledger = await srv.getLedger();
    await seedPurchase(ledger);
    const sample = await queuedChatMediaSample(ledger);

    const res = await api(srv.baseUrl, 'POST', `/api/admin/moderation/samples/${sample.id}/review`, 'u:sup_admin', { decision: 'CONFIRMED' });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.refundSkipped, 'PAID_MEDIA_REFUND_DISABLED', 'the lever is what stopped it, and the answer says so');
    assert.equal(refundRows(ledger).length, 0, 'the lever off pays nobody automatically');

    // The lever stops the money, not the record: the buyer is owed and a human decides later.
    const queue = await api(srv.baseUrl, 'GET', '/api/admin/paid-media/refunds?status=PENDING', 'u:sup_admin');
    assert.equal(queue.json.rows.length, 1, 'the debt is in the queue, not only in the response');
    assert.equal(queue.json.rows[0].note, 'PAID_MEDIA_REFUND_DISABLED', 'the row says why it is there');
    assert.equal(res.json.cascade.refundQueued, 1);
  } finally {
    await srv.close();
  }
});
