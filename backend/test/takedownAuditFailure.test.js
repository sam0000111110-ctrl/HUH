// Reviewer probe v2 for #786 at 079d6a7e: the audit context is now required, so check what a caller
// that omits it gets, what a failed write leaves, and whether the dedupe key holds one removal to one row.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { takedownPaidMedia } from '../src/paidMediaTakedown.js';

const BANK_KEY = 'b'.repeat(64);
const CHAT = 'uidBuyer1_uidSeller1';
const MSG = 'msg_paid_1';

function makeBridge() {
  const store = new Map(Object.entries({
    [`private_chats/${CHAT}/protected/${MSG}`]: { senderId: 'uidSeller1', mediaStoragePath: `paid_media/${CHAT}/uidSeller1/${MSG}.jpg` },
    [`private_chats/${CHAT}/messages/${MSG}`]: { senderId: 'uidSeller1', hasPaidMedia: true }
  }));
  return {
    store,
    getStorageBucket: () => 'huh-test.appspot.com',
    getAccessTokenForScope: async () => 'scoped_tok',
    getDocument: async ({ path }) => {
      const doc = store.get(String(path).replace(/^\/+/, ''));
      return doc ? { configured: true, exists: true, fields: doc } : { configured: true, exists: false, fields: {} };
    },
    setDocument: async ({ path, fields }) => { const k = String(path).replace(/^\/+/, ''); store.set(k, { ...(store.get(k) || {}), ...fields }); return { ok: true }; },
    deleteDocument: async ({ path }) => { store.delete(String(path).replace(/^\/+/, '')); return { ok: true }; }
  };
}
const okFetch = async () => ({ ok: true, status: 200, json: async () => ({}) });
const newLedger = () => new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: BANK_KEY } });

test('probe: a caller that omits the ledger or the actor cannot take content down', async () => {
  const bridge = makeBridge();
  await assert.rejects(
    () => takedownPaidMedia({ adminBridge: bridge, fetchImpl: okFetch, chatId: CHAT, messageId: MSG }),
    (e) => e.code === 'TAKEDOWN_AUDIT_CONTEXT_REQUIRED'
  );
  await assert.rejects(
    () => takedownPaidMedia({ adminBridge: bridge, fetchImpl: okFetch, chatId: CHAT, messageId: MSG, ledger: newLedger(), actorUid: '  ' }),
    (e) => e.code === 'TAKEDOWN_ACTOR_REQUIRED'
  );
  assert.ok(bridge.store.get(`private_chats/${CHAT}/messages/${MSG}`), 'nothing was removed');
});

test('probe: a failed audit write leaves the content removed and the call rejected, and a retry writes the row', async () => {
  const ledger = newLedger();
  const bridge = makeBridge();
  let calls = 0;
  const flaky = {
    recordModerationTakedownAudit: async (args) => {
      calls += 1;
      if (calls === 1) throw new Error('audit backend down');
      return ledger.recordModerationTakedownAudit(args);
    }
  };
  await assert.rejects(() => takedownPaidMedia({ adminBridge: bridge, fetchImpl: okFetch, chatId: CHAT, messageId: MSG, ledger: flaky, actorUid: 'admin_1' }), /audit backend down/);
  assert.equal(bridge.store.get(`private_chats/${CHAT}/protected/${MSG}`), undefined, 'protected payload gone');
  assert.equal(bridge.store.get(`private_chats/${CHAT}/messages/${MSG}`).mediaRemovedByModeration, true, 'message tombstoned');
  assert.equal((await ledger.getAuditLogs({ action: 'MODERATION_CONTENT_TAKEN_DOWN' })).length, 0, 'no row');

  await takedownPaidMedia({ adminBridge: bridge, fetchImpl: okFetch, chatId: CHAT, messageId: MSG, ledger: flaky, actorUid: 'admin_1' });
  const rows = await ledger.getAuditLogs({ action: 'MODERATION_CONTENT_TAKEN_DOWN' });
  assert.equal(rows.length, 1, 'the retry wrote the missing row');
  assert.equal(rows[0].actorUid, 'admin_1');
});

test('probe: the dedupe key holds one removal to one row across repeated calls', async () => {
  const ledger = newLedger();
  const bridge = makeBridge();
  const args = { adminBridge: bridge, fetchImpl: okFetch, chatId: CHAT, messageId: MSG, ledger, actorUid: 'admin_1' };
  await takedownPaidMedia(args);
  const second = await takedownPaidMedia(args);
  const third = await takedownPaidMedia(args);
  const rows = await ledger.getAuditLogs({ action: 'MODERATION_CONTENT_TAKEN_DOWN' });
  assert.equal(rows.length, 1, 'still one row');
  assert.deepEqual(second.removedObjects, []);
  assert.deepEqual(third.removedObjects, []);
  assert.equal(rows[0].details.source, 'ADMIN_TAKEDOWN');
  assert.equal(rows[0].details.dedupeKey, `takedown:${CHAT}:${MSG}`);
});

test('probe: the row carries the source and the extra details the caller named', async () => {
  const ledger = newLedger();
  const bridge = makeBridge();
  await takedownPaidMedia({ adminBridge: bridge, fetchImpl: okFetch, chatId: CHAT, messageId: MSG, ledger, actorUid: 'admin_1', source: 'REPORT_RESOLVED_REMOVE_MEDIA', extraDetails: { reportId: 'rep_1' } });
  const [row] = await ledger.getAuditLogs({ action: 'MODERATION_CONTENT_TAKEN_DOWN' });
  assert.equal(row.details.source, 'REPORT_RESOLVED_REMOVE_MEDIA');
  assert.equal(row.details.reportId, 'rep_1');
  assert.equal(row.targetId, MSG);
  assert.equal(row.details.tombstoned, true);
});
