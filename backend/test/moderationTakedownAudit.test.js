// A moderation decision that removes content was recorded on the report or the sample and nowhere
// else: getAuditLogs could show the decision and never the removal, so "was this image taken down,
// by whom, and when" was unanswerable from the audit trail.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { resolveChatMediaReview } from '../src/chatMediaClearance.js';
import { takedownPaidMedia } from '../src/paidMediaTakedown.js';
import { createCallServer } from '../src/server.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';
import pg from 'pg';
import { PostgresLedgerStore } from '../src/ledgerStore.js';
import { runMigrations } from '../src/migrator.js';
import { closePoolAndDropDatabase } from './helpers/pgTeardown.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skipPg = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

const BANK_KEY = 'b'.repeat(64);
const CHAT = 'uidBuyer1_uidSeller1';
const MSG = 'msg_paid_1';

function makeBridge(docs = {}) {
  const store = new Map(Object.entries(docs));
  const writes = [];
  const clean = (p) => String(p || '').replace(/^\/+/, '');
  return {
    writes,
    store,
    getStorageBucket: () => 'huh-test.appspot.com',
    getAccessTokenForScope: async () => 'scoped_tok',
    getDocument: async ({ path }) => {
      const doc = store.get(clean(path));
      return doc ? { configured: true, exists: true, fields: doc } : { configured: true, exists: false, fields: {} };
    },
    setDocument: async ({ path, fields }) => {
      writes.push({ path, fields });
      store.set(clean(path), { ...(store.get(clean(path)) || {}), ...fields });
      return { configured: true, ok: true };
    },
    deleteDocument: async ({ path }) => {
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

test('a takedown through the paid-media route writes the removal to the audit log', async () => {
  const ledger = new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: BANK_KEY } });
  const bridge = makeBridge(paidDoc);

  await takedownPaidMedia({
    adminBridge: bridge,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    chatId: CHAT,
    messageId: MSG,
    ledger,
    actorUid: 'admin_1',
    source: 'ADMIN_PAID_MEDIA_TAKEDOWN'
  });

  const rows = await ledger.getAuditLogs({ action: 'MODERATION_CONTENT_TAKEN_DOWN' });
  assert.equal(rows.length, 1, 'the removal is in the audit log');
  assert.equal(rows[0].actorUid, 'admin_1', 'naming who removed it');
  assert.equal(rows[0].targetId, MSG, 'and which message');
  assert.equal(rows[0].details.tombstoned, true, 'with what happened to the document');
});

test('confirming a chat media sample writes the removal to the audit log', async () => {
  const ledger = new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: BANK_KEY } });
  const bridge = makeBridge(paidDoc);

  const result = await resolveChatMediaReview({
    adminBridge: bridge,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    bucket: 'huh-test.appspot.com',
    details: `chat=${CHAT};message=${MSG}`,
    decision: 'CONFIRMED',
    sellerUid: 'uidSeller1',
    ledger,
    actorUid: 'admin_1',
    sampleId: 'sample_9'
  });
  assert.equal(result.applied, true, JSON.stringify(result));

  const rows = await ledger.getAuditLogs({ action: 'MODERATION_CONTENT_TAKEN_DOWN' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].actorUid, 'admin_1');
  assert.equal(rows[0].targetId, MSG);
  assert.equal(rows[0].details.source, 'CHAT_MEDIA_VIOLATION_CASCADE');
  assert.equal(rows[0].details.sampleId, 'sample_9', 'and which sample it was');
});

test('resolving a report with REMOVE_MEDIA writes the removal to the audit log', async () => {
  const ledger = new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: BANK_KEY } });
  seedLedgerAdminRolesSync(ledger, { admin_1: 'SUPER_ADMIN' });
  const bridge = makeBridge(paidDoc);
  const env = {
    NODE_ENV: 'test',
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    BANK_ENCRYPTION_KEY: BANK_KEY
  };
  const tokens = { 'admin_tok': { uid: 'admin_1', name: 'Admin', email: 'a@huh.app', isAdmin: true, adminRole: 'SUPER_ADMIN' } };
  const { server } = createCallServer({ env, ledger, tokenVerifier: async (t) => tokens[t] || null, firebaseAdminBridge: bridge, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }) });
  const base = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
  try {
    const report = await ledger.createModerationReport({
      reportType: 'CHAT_MESSAGE',
      reporterUid: 'uidBuyer1',
      reason: 'abuse',
      chatId: CHAT,
      messageId: MSG
    });
    const res = await fetch(`${base}/api/admin/reports/${report.id}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer admin_tok' },
      body: JSON.stringify({ status: 'RESOLVED', actionTaken: 'REMOVE_MEDIA' })
    });
    assert.equal(res.status, 200, `resolve answered ${res.status}`);

    const rows = await ledger.getAuditLogs({ action: 'MODERATION_CONTENT_TAKEN_DOWN' });
    assert.equal(rows.length, 1, 'the removal is in the audit log');
    assert.equal(rows[0].actorUid, 'admin_1');
    assert.equal(rows[0].targetId, MSG);
    assert.equal(rows[0].details.source, 'REPORT_RESOLVED_REMOVE_MEDIA');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('the standalone takedown route writes the removal to the audit log', async () => {
  const ledger = new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: BANK_KEY } });
  seedLedgerAdminRolesSync(ledger, { admin_1: 'SUPER_ADMIN' });
  const bridge = makeBridge(paidDoc);
  const env = {
    NODE_ENV: 'test',
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    BANK_ENCRYPTION_KEY: BANK_KEY
  };
  const tokens = { 'admin_tok': { uid: 'admin_1', name: 'Admin', email: 'a@huh.app', isAdmin: true, adminRole: 'SUPER_ADMIN' } };
  const { server } = createCallServer({ env, ledger, tokenVerifier: async (t) => tokens[t] || null, firebaseAdminBridge: bridge, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }) });
  const base = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
  try {
    const res = await fetch(`${base}/api/admin/paid-media/takedown`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer admin_tok' },
      body: JSON.stringify({ chatId: CHAT, messageId: MSG })
    });
    assert.equal(res.status, 200, `takedown answered ${res.status}`);
    const rows = await ledger.getAuditLogs({ action: 'MODERATION_CONTENT_TAKEN_DOWN' });
    assert.equal(rows.length, 1, 'the removal is in the audit log');
    assert.equal(rows[0].actorUid, 'admin_1');
    assert.equal(rows[0].targetId, MSG);
    assert.equal(rows[0].details.source, 'ADMIN_PAID_MEDIA_TAKEDOWN');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('taking the same message down twice writes one row, not two', async () => {
  const ledger = new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: BANK_KEY } });
  const bridge = makeBridge(paidDoc);
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({}) });
  const first = await takedownPaidMedia({ adminBridge: bridge, fetchImpl, chatId: CHAT, messageId: MSG, ledger, actorUid: 'admin_1', source: 'ADMIN_PAID_MEDIA_TAKEDOWN' });
  assert.equal(first.tombstoned, true, 'the first call tombstoned the message');
  await takedownPaidMedia({ adminBridge: bridge, fetchImpl, chatId: CHAT, messageId: MSG, ledger, actorUid: 'admin_1', source: 'ADMIN_PAID_MEDIA_TAKEDOWN' });
  await takedownPaidMedia({ adminBridge: bridge, fetchImpl, chatId: CHAT, messageId: MSG, ledger, actorUid: 'admin_2', source: 'ADMIN_PAID_MEDIA_TAKEDOWN' });
  const rows = await ledger.getAuditLogs({ action: 'MODERATION_CONTENT_TAKEN_DOWN' });
  assert.equal(rows.length, 1, `one removal is one row, got ${rows.length}`);
  assert.equal(rows[0].actorUid, 'admin_1', 'and it names the admin who took it down');
});

test('the audit store refuses a row with no actor', async () => {
  const ledger = new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: BANK_KEY } });
  await assert.rejects(() => ledger.recordModerationTakedownAudit({ actorUid: '   ', targetId: MSG, details: { source: 'X' } }), /AUDIT_ACTOR_REQUIRED|فاعلاً/);
  assert.equal((await ledger.getAuditLogs({ action: 'MODERATION_CONTENT_TAKEN_DOWN' })).length, 0, 'and writes nothing');
});

test('a real database writes one row per removal and refuses an empty actor', { skip: skipPg, timeout: 120_000 }, async () => {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const name = `huh_takedown_audit_${process.pid}_${Date.now().toString(36)}`;
  const freshUrl = new URL(URL_DB);
  freshUrl.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: freshUrl.toString(), max: 4 });
    await runMigrations(pool);
    const ledger = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test' } });
    const bridge = makeBridge(paidDoc);
    const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({}) });
    const call = (actorUid) => takedownPaidMedia({ adminBridge: bridge, fetchImpl, chatId: CHAT, messageId: MSG, ledger, actorUid, source: 'ADMIN_PAID_MEDIA_TAKEDOWN' });

    await call('admin_1');
    await call('admin_1');
    await call('admin_2');
    const rows = await pool.query(`SELECT actor_uid, target_id, details FROM audit_logs WHERE action = 'MODERATION_CONTENT_TAKEN_DOWN'`);
    assert.equal(rows.rowCount, 1, `one removal is one row, got ${rows.rowCount}`);
    assert.equal(rows.rows[0].actor_uid, 'admin_1', 'and it names the admin who took it down');
    assert.equal(rows.rows[0].details.dedupeKey, `takedown:${CHAT}:${MSG}`, 'keyed to the removal it records');

    await assert.rejects(() => ledger.recordModerationTakedownAudit({ actorUid: '   ', targetId: MSG, details: {} }), /AUDIT_ACTOR_REQUIRED|فاعلاً/);
    const after = await pool.query(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'MODERATION_CONTENT_TAKEN_DOWN'`);
    assert.equal(after.rows[0].n, 1, 'the refused write added nothing');
  } finally {
    await closePoolAndDropDatabase({ admin, pool, name }).catch((err) => { throw err; });
    await admin.end().catch(() => {});
  }
});
