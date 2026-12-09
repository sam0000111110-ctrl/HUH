// The failure modes a reviewer probed on the takedown audit: what a failed audit write leaves behind,
// whether a retry recovers it, whether a repeat call writes a second row for one removal, and what a
// caller that brings no audit context can do. The first three used to be answered "content removed,
// no row", "the retry writes it", "yes, a second row". A retry that re-tombstones must not multiply
// rows, and a removal with nowhere to record it must not happen at all.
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

test('a failed audit write rejects the takedown, and the retry writes the missing row once', async () => {
  const ledger = new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: BANK_KEY } });
  const bridge = makeBridge();
  let attempts = 0;
  const flaky = {
    recordModerationTakedownAudit: async (args) => {
      attempts += 1;
      if (attempts === 1) throw new Error('audit backend down');
      return ledger.recordModerationTakedownAudit(args);
    }
  };

  await assert.rejects(
    () => takedownPaidMedia({ adminBridge: bridge, fetchImpl: okFetch, chatId: CHAT, messageId: MSG, ledger: flaky, actorUid: 'admin_1', source: 'ADMIN_PAID_MEDIA_TAKEDOWN' }),
    /audit backend down/
  );
  assert.equal(bridge.store.get(`private_chats/${CHAT}/protected/${MSG}`), undefined, 'the protected payload is gone');
  assert.equal(bridge.store.get(`private_chats/${CHAT}/messages/${MSG}`).mediaRemovedByModeration, true, 'the message is tombstoned');
  assert.equal((await ledger.getAuditLogs({ action: 'MODERATION_CONTENT_TAKEN_DOWN' })).length, 0, 'and no row was written');

  const retry = await takedownPaidMedia({ adminBridge: bridge, fetchImpl: okFetch, chatId: CHAT, messageId: MSG, ledger: flaky, actorUid: 'admin_1', source: 'ADMIN_PAID_MEDIA_TAKEDOWN' });
  assert.equal(attempts, 2, 'the retry reached the audit write');
  assert.deepEqual(retry.removedObjects, [], 'with nothing left to delete');
  assert.equal((await ledger.getAuditLogs({ action: 'MODERATION_CONTENT_TAKEN_DOWN' })).length, 1, 'so the retry does write the missing row');
});

test('a third call for the same removal writes no second row', async () => {
  const ledger = new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: BANK_KEY } });
  const bridge = makeBridge();
  const call = () => takedownPaidMedia({ adminBridge: bridge, fetchImpl: okFetch, chatId: CHAT, messageId: MSG, ledger, actorUid: 'admin_1', source: 'ADMIN_PAID_MEDIA_TAKEDOWN' });
  await call();
  await call();
  await call();
  const rows = await ledger.getAuditLogs({ action: 'MODERATION_CONTENT_TAKEN_DOWN' });
  assert.equal(rows.length, 1, `one removal is one row, got ${rows.length}`);
  assert.equal(rows[0].details.dedupeKey, `takedown:${CHAT}:${MSG}`, 'keyed to the removal it records');
});

test('a caller with no audit context is refused before anything is removed', async () => {
  const ledger = new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: BANK_KEY } });
  const bridge = makeBridge();
  await assert.rejects(
    () => takedownPaidMedia({ adminBridge: bridge, fetchImpl: okFetch, chatId: CHAT, messageId: MSG }),
    /TAKEDOWN_AUDIT_CONTEXT_REQUIRED|سجل تدقيق/
  );
  await assert.rejects(
    () => takedownPaidMedia({ adminBridge: bridge, fetchImpl: okFetch, chatId: CHAT, messageId: MSG, ledger, actorUid: '' }),
    /TAKEDOWN_ACTOR_REQUIRED|فاعلاً/
  );
  assert.equal(bridge.store.get(`private_chats/${CHAT}/protected/${MSG}`) !== undefined, true, 'the payload is still there');
  assert.equal(bridge.store.get(`private_chats/${CHAT}/messages/${MSG}`).mediaRemovedByModeration, undefined, 'and the message is not tombstoned');
  assert.equal((await ledger.getAuditLogs({ action: 'MODERATION_CONTENT_TAKEN_DOWN' })).length, 0);
});
