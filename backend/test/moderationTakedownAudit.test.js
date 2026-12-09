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
    audit: (facts) => ledger.recordModerationTakedownAudit({
      actorUid: 'admin_1',
      targetId: MSG,
      details: { ...facts, source: 'ADMIN_PAID_MEDIA_TAKEDOWN' }
    })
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
    actorUid: 'admin_1'
  });
  assert.equal(result.applied, true, JSON.stringify(result));

  const rows = await ledger.getAuditLogs({ action: 'MODERATION_CONTENT_TAKEN_DOWN' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].actorUid, 'admin_1');
  assert.equal(rows[0].targetId, MSG);
  assert.equal(rows[0].details.source, 'MODERATION_SAMPLE_CHAT_MEDIA_CONFIRMED');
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
