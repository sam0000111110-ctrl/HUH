// The resolve route decided every side effect from the string the request sent, while the store
// recorded the normalised action. So "ban_user" from a client resolved the report, set the ledger to
// BANNED, and returned 200 - with no claims written, no users/{uid} write, and no token revoked. The
// account kept a working Firestore session, because firestore.rules gates on the token claim rather
// than on the ledger. These cases send every action in lowercase and assert the side effect, not the
// spelling.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

const BANK_KEY = 'b'.repeat(64);
const CHAT = 'uidBuyer1_uidSeller1';
const MSG = 'msg_paid_1';

function makeBridge(docs = {}) {
  const store = new Map(Object.entries(docs));
  const writes = [];
  const deletes = [];
  const claims = [];
  const revokes = [];
  const clean = (p) => String(p || '').replace(/^\/+/, '');
  return {
    writes,
    deletes,
    claims,
    revokes,
    getStorageBucket: () => 'huh-test.appspot.com',
    getAccessTokenForScope: async () => 'scoped_tok',
    syncUserClaims: async ({ uid, ...payload }) => {
      claims.push({ uid, ...payload });
      return { ok: true };
    },
    disableAndRevokeUser: async (payload) => {
      revokes.push(payload);
      return { ok: true };
    },
    getDocument: async ({ path }) => {
      const doc = store.get(clean(path));
      return doc ? { configured: true, exists: true, fields: doc } : { configured: true, exists: false, fields: {} };
    },
    setDocument: async ({ path, fields }) => {
      writes.push({ path: clean(path), fields });
      store.set(clean(path), { ...(store.get(clean(path)) || {}), ...fields });
      return { configured: true, ok: true };
    },
    deleteDocument: async ({ path }) => {
      deletes.push(clean(path));
      store.delete(clean(path));
      return { configured: true, ok: true };
    }
  };
}

const paidDoc = {
  [`private_chats/${CHAT}/protected/${MSG}`]: {
    senderId: 'uidSeller1',
    mediaStoragePath: `paid_media/${CHAT}/uidSeller1/${MSG}.jpg`
  },
  [`private_chats/${CHAT}/messages/${MSG}`]: { senderId: 'uidSeller1', hasPaidMedia: true }
};

async function boot() {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000, env: { BANK_ENCRYPTION_KEY: BANK_KEY } });
  const bridge = makeBridge(paidDoc);
  const tokens = { mod_tok: { uid: 'mod_1', name: 'Mod', isAdmin: true, adminRole: 'MODERATION_ADMIN' } };
  const { server, getLedger } = createCallServer({
    env: {
      LIVEKIT_URL: 'wss://livekit.test.invalid',
      LIVEKIT_API_KEY: 'lk_key',
      LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
      ADMIN_ROLE_MAP: 'mod_1:MODERATION_ADMIN',
      BANK_ENCRYPTION_KEY: BANK_KEY
    },
    ledger,
    tokenVerifier: async (token) => tokens[token] || null,
    firebaseAdminBridge: bridge,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) })
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  seedLedgerAdminRolesSync(await getLedger(), { mod_1: 'MODERATION_ADMIN' });
  return { ledger, bridge, baseUrl: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

async function postResolve(srv, reportId, body) {
  const res = await fetch(`${srv.baseUrl}/api/admin/reports/${encodeURIComponent(reportId)}/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer mod_tok' },
    body: JSON.stringify(body)
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

test('ban_user in lowercase still writes the claims, the access write and the revocation', async () => {
  const srv = await boot();
  try {
    await srv.ledger.ensureUser({ uid: 'target_ban', displayName: 'target_ban' });
    const report = await srv.ledger.createModerationReport({
      reportType: 'USER_PROFILE', targetUserId: 'target_ban', reporterUid: 'someone', reason: 'abuse'
    });

    const res = await postResolve(srv, report.id, { status: 'RESOLVED', actionTaken: 'ban_user' });
    assert.equal(res.status, 200, 'the store accepted the action; the route must act on it');
    assert.equal(res.json.report.actionTaken, 'BAN_USER', 'the report records the normalised action');
    assert.equal(srv.ledger.users.get('target_ban').status, 'BANNED', 'and the ledger banned the account');

    assert.equal(srv.bridge.claims.length, 1, 'the claim was written');
    assert.equal(srv.bridge.claims[0].status, 'BANNED');
    assert.equal(srv.bridge.claims[0].banned, true);
    assert.ok(srv.bridge.writes.some((w) => w.path === 'users/target_ban'), 'the access doc was written, which is what ends open listeners');
    assert.equal(srv.bridge.revokes.length, 1, 'and the token was revoked');
    assert.equal(srv.bridge.revokes[0].revokeTokens, true);
  } finally {
    await srv.close();
  }
});

test('suspend_user in lowercase writes the claims and revokes too', async () => {
  const srv = await boot();
  try {
    await srv.ledger.ensureUser({ uid: 'target_suspend', displayName: 'target_suspend' });
    const report = await srv.ledger.createModerationReport({
      reportType: 'USER_PROFILE', targetUserId: 'target_suspend', reporterUid: 'someone', reason: 'abuse'
    });

    const res = await postResolve(srv, report.id, { status: 'RESOLVED', actionTaken: 'suspend_user' });
    assert.equal(res.status, 200);
    assert.equal(res.json.report.actionTaken, 'SUSPEND_USER');
    assert.equal(srv.ledger.users.get('target_suspend').status, 'SUSPENDED');
    assert.equal(srv.bridge.claims.length, 1, 'the claim was written');
    assert.equal(srv.bridge.claims[0].status, 'SUSPENDED');
    assert.equal(srv.bridge.revokes.length, 1, 'and the token was revoked');
  } finally {
    await srv.close();
  }
});

test('remove_media in lowercase still takes the content down', async () => {
  const srv = await boot();
  try {
    const report = await srv.ledger.createModerationReport({
      reportType: 'PAID_MEDIA', targetUserId: 'uidSeller1', reporterUid: 'uidBuyer1', reason: 'abuse',
      chatId: CHAT, messageId: MSG
    });

    const res = await postResolve(srv, report.id, { status: 'RESOLVED', actionTaken: 'remove_media' });
    assert.equal(res.status, 200);
    assert.equal(res.json.report.actionTaken, 'REMOVE_MEDIA', 'the report records the normalised action');
    assert.ok(
      srv.bridge.deletes.some((p) => p.includes('/protected/')) || srv.bridge.writes.some((w) => w.path.includes('/messages/')),
      'the takedown ran: the protected payload was deleted or the message was tombstoned'
    );
  } finally {
    await srv.close();
  }
});

test('end_stream in lowercase still ends the room', async () => {
  const srv = await boot();
  try {
    await srv.ledger.ensureUser({ uid: 'host_stream', displayName: 'host_stream' });
    const report = await srv.ledger.createModerationReport({
      reportType: 'STREAM', targetUserId: 'host_stream', streamId: 'stream_lower', reporterUid: 'someone', reason: 'abuse'
    });

    const res = await postResolve(srv, report.id, { status: 'RESOLVED', actionTaken: 'end_stream' });
    assert.equal(res.status, 200);
    assert.equal(res.json.report.actionTaken, 'END_STREAM', 'the report records the normalised action');
    assert.ok(res.json.streamEnd, 'the route answered with a stream end, which is the room being ended');
  } finally {
    await srv.close();
  }
});
