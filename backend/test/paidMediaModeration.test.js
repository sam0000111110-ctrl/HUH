import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const CHAT_ID = 'uidBuyer1_uidSeller1';
const MSG = 'msg_reported_1';
const BUCKET_URL = 'https://firebasestorage.googleapis.com/v0/b/huh-test.appspot.com/o/';

function startTestServer() {
  const env = {
    LIVEKIT_URL: 'wss://test.livekit.local',
    LIVEKIT_API_KEY: 'lk_test_key',
    LIVEKIT_API_SECRET: 'lk-test',
    PAID_MEDIA_ENABLED: 'true',
    ADMIN_ROLE_MAP: 'mod_admin:MODERATION_ADMIN'
  };
  const documents = [];
  const deletedDocs = [];
  const store = new Map(Object.entries({
    [`private_chats/${CHAT_ID}/protected/${MSG}`]: {
      senderId: 'uidSeller1',
      participantIds: ['uidBuyer1', 'uidSeller1'],
      mediaUri: `${BUCKET_URL}paid_media%2F${CHAT_ID}%2FuidSeller1%2F${MSG}_t4.jpg?alt=media&token=sellerTok`,
      mediaStoragePath: `paid_media/${CHAT_ID}/uidSeller1/${MSG}_t4.jpg`,
      mediaTierPaths: [1, 2, 3, 4].map((k) => `paid_media/${CHAT_ID}/uidSeller1/${MSG}_t${k}.jpg`),
      mediaPriceCoins: 100
    },
    [`private_chats/${CHAT_ID}/messages/${MSG}`]: {
      senderId: 'uidSeller1',
      mediaUri: `${BUCKET_URL}private_chats%2F${CHAT_ID}%2FuidSeller1%2F${MSG}.jpg?alt=media&token=buyerTok`,
      isUnlocked: true,
      hasPaidMedia: true,
      mediaPriceCoins: 100
    }
  }));
  const gcsDeletes = [];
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
      return doc
        ? { configured: true, exists: true, fields: doc }
        : { configured: true, exists: false, fields: {} };
    },
    deleteDocument: async ({ path }) => {
      const clean = String(path).replace(/^\/+/, '');
      deletedDocs.push(clean);
      store.delete(clean);
      return { configured: true, ok: true, existed: true };
    },
    getAccessTokenForScope: async () => 'scoped_tok'
  };
  const fetchImpl = async (url, opts = {}) => {
    if (opts.method === 'DELETE' && url.includes('storage.googleapis.com')) {
      gcsDeletes.push(url);
      return { ok: true, status: 204, json: async () => ({}) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const tokens = {
    'u:mod_admin': { uid: 'mod_admin', name: 'Mod', email: 'mod@huh.app', isAdmin: false },
    buyer_tok: { uid: 'uidBuyer1', name: 'Buyer', email: 'buyer@huh.app', isAdmin: false }
  };
  const { server, getLedger, realtimeEngine } = createCallServer({
    env,
    tokenVerifier: async (token) => tokens[token] || null,
    firebaseAdminBridge: adminBridge,
    fetchImpl
  });
  realtimeEngine.roomCloser = async () => ({ ok: true });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', async () => {
      // The gate reads the admin role from the ledger; the env map only names who may adopt one.
      seedLedgerAdminRolesSync(await getLedger(), { mod_admin: 'MODERATION_ADMIN' });
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        getLedger, documents, deletedDocs, gcsDeletes, store,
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

test('a report carries the chat/message reference of the reported paid image', async () => {
  const srv = await startTestServer();
  try {
    const rep = await api(srv.baseUrl, 'POST', '/api/reports', 'buyer_tok', {
      reportType: 'USER_PROFILE',
      targetUserId: 'uidSeller1',
      chatId: CHAT_ID,
      messageId: MSG,
      reason: 'محتوى مدفوع غير لائق'
    });
    assert.equal(rep.status, 201);
    assert.equal(rep.json.report.chatId, CHAT_ID);
    assert.equal(rep.json.report.messageId, MSG);
    // The moderator sees the same reference in the queue.
    const queue = await api(srv.baseUrl, 'GET', '/api/admin/reports', 'u:mod_admin');
    assert.equal(queue.status, 200);
    const listed = queue.json.reports.find((r) => r.id === rep.json.report.id);
    assert.equal(listed.chatId, CHAT_ID);
    assert.equal(listed.messageId, MSG);
  } finally {
    await srv.close();
  }
});

test('takedown deletes every object, removes the protected doc and tombstones the message', async () => {
  const srv = await startTestServer();
  try {
    // Non-moderators cannot take media down.
    const forbidden = await api(srv.baseUrl, 'POST', '/api/admin/paid-media/takedown', 'buyer_tok', { chatId: CHAT_ID, messageId: MSG });
    assert.equal(forbidden.status, 403);

    const res = await api(srv.baseUrl, 'POST', '/api/admin/paid-media/takedown', 'u:mod_admin', { chatId: CHAT_ID, messageId: MSG });
    assert.equal(res.status, 200);
    assert.equal(res.body?.tombstoned, undefined); // body read via json below
    // Every gated tier and the delivered copies got a DELETE.
    const deletedPaths = srv.gcsDeletes.map((u) => decodeURIComponent(u));
    for (const k of [1, 2, 3, 4]) {
      assert.ok(deletedPaths.some((u) => u.includes(`paid_media/${CHAT_ID}/uidSeller1/${MSG}_t${k}.jpg`)), `gated tier ${k} deleted`);
    }
    assert.ok(deletedPaths.some((u) => u.includes(`delivered_paid/${CHAT_ID}/${MSG}.jpg`)), 'delivered original deleted');
    assert.ok(deletedPaths.some((u) => u.includes(`private_chats/${CHAT_ID}/uidSeller1/${MSG}.jpg`)), 'pre-ownership delivered copy deleted');
    // The sender-only protected document is gone.
    assert.ok(srv.deletedDocs.includes(`private_chats/${CHAT_ID}/protected/${MSG}`));
    // The message is tombstoned: no URI, no unlock, removal flag set.
    const msgWrite = srv.documents.filter((d) => d.path.includes('/messages/')).at(-1);
    assert.equal(msgWrite.fields.mediaUri, null);
    assert.equal(msgWrite.fields.isUnlocked, false);
    assert.equal(msgWrite.fields.mediaRemovedByModeration, true);

    // Unknown media 404s.
    const missing = await api(srv.baseUrl, 'POST', '/api/admin/paid-media/takedown', 'u:mod_admin', { chatId: CHAT_ID, messageId: 'msg_nope' });
    assert.equal(missing.status, 404);
  } finally {
    await srv.close();
  }
});

test('resolving a media report with REMOVE_MEDIA takes the image down', async () => {
  const srv = await startTestServer();
  try {
    const rep = await api(srv.baseUrl, 'POST', '/api/reports', 'buyer_tok', {
      reportType: 'USER_PROFILE',
      targetUserId: 'uidSeller1',
      chatId: CHAT_ID,
      messageId: MSG,
      reason: 'محتوى مدفوع غير لائق'
    });
    const resolved = await api(srv.baseUrl, 'POST', `/api/admin/reports/${rep.json.report.id}/resolve`, 'u:mod_admin', {
      status: 'RESOLVED',
      actionTaken: 'REMOVE_MEDIA'
    });
    assert.equal(resolved.status, 200);
    assert.ok(srv.deletedDocs.includes(`private_chats/${CHAT_ID}/protected/${MSG}`));
    const msgWrite = srv.documents.filter((d) => d.path.includes('/messages/')).at(-1);
    assert.equal(msgWrite.fields.mediaRemovedByModeration, true);
  } finally {
    await srv.close();
  }
});
