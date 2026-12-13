// Per-account media quota: the sweep has to read the bucket, count what each account stored, delete
// the oldest objects of an account that is over, and leave one moderation report behind. The
// counting is the part that must be right: a tally that reads the wrong path segment would delete
// someone else's media or blame the wrong account.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DELIVERED_PAID_SCOPE,
  MEDIA_QUOTA_DELIVERED_PAID_OBJECTS,
  MEDIA_QUOTA_DELIVERED_PAID_BYTES,
  accountForObject,
  tallyByAccount,
  planAccountDeletions,
  runMediaQuotaSweep
} from '../src/mediaQuota.js';
import { MemoryLedgerStore, createLedgerStore } from '../src/ledgerStore.js';

const obj = (name, size, timeCreated) => ({ name, size: String(size), timeCreated });

test('the account is the uid segment the rules tie to the writer', () => {
  assert.equal(accountForObject('private_chats/alice_bob/alice/m1.jpg'), 'alice');
  assert.equal(accountForObject('paid_media/alice_bob/bob/m1.mp4'), 'bob');
  // Server-written delivered copies belong to no account, and a short path names nobody.
  assert.equal(accountForObject('delivered_paid/alice_bob/m1.jpg'), '');
  assert.equal(accountForObject('private_chats/alice_bob/m1.jpg'), '');
  assert.equal(accountForObject(''), '');
});

test('objects and bytes are tallied per account and nothing else is counted', () => {
  const tally = tallyByAccount([
    obj('private_chats/a_b/a/1.jpg', 100, '2026-12-01T00:00:00Z'),
    obj('private_chats/a_b/a/2.jpg', 200, '2026-12-02T00:00:00Z'),
    obj('paid_media/a_b/b/3.mp4', 1000, '2026-12-03T00:00:00Z'),
    obj('delivered_paid/a_b/4.jpg', 5000, '2026-12-04T00:00:00Z')
  ]);
  assert.equal(tally.size, 2);
  assert.deepEqual(
    { objects: tally.get('a').objects, bytes: tally.get('a').bytes },
    { objects: 2, bytes: 300 }
  );
  assert.deepEqual(
    { objects: tally.get('b').objects, bytes: tally.get('b').bytes },
    { objects: 1, bytes: 1000 }
  );
});

test('a plan deletes the oldest objects until the account is back inside both caps', () => {
  const entry = tallyByAccount([
    obj('private_chats/a_b/a/old.jpg', 400, '2026-12-01T00:00:00Z'),
    obj('private_chats/a_b/a/mid.jpg', 400, '2026-12-02T00:00:00Z'),
    obj('private_chats/a_b/a/new.jpg', 400, '2026-12-03T00:00:00Z')
  ]).get('a');
  const byCount = planAccountDeletions(entry, { maxObjects: 1, maxBytes: 1e9 });
  assert.equal(byCount.over, true);
  assert.deepEqual(byCount.remove.map((i) => i.name), [
    'private_chats/a_b/a/old.jpg',
    'private_chats/a_b/a/mid.jpg'
  ]);
  assert.equal(byCount.keptObjects, 1);

  const byBytes = planAccountDeletions(entry, { maxObjects: 100, maxBytes: 500 });
  assert.deepEqual(byBytes.remove.map((i) => i.name), [
    'private_chats/a_b/a/old.jpg',
    'private_chats/a_b/a/mid.jpg'
  ]);
  assert.equal(byBytes.keptBytes, 400);

  const inside = planAccountDeletions(entry, { maxObjects: 10, maxBytes: 1e9 });
  assert.equal(inside.over, false);
  assert.deepEqual(inside.remove, []);
});

function fakeBucket({ objects, failList = false, failDelete = false }) {
  const calls = { list: 0, del: [] };
  const fetchImpl = async (url, init = {}) => {
    if (init.method === 'DELETE') {
      calls.del.push(decodeURIComponent(url.split('/o/')[1]));
      return failDelete ? { ok: false, status: 500 } : { ok: true, status: 204 };
    }
    calls.list += 1;
    if (failList) return { ok: false, status: 403, json: async () => ({}) };
    const prefix = decodeURIComponent(/prefix=([^&]+)/.exec(url)[1]);
    const items = objects.filter((o) => o.name.startsWith(prefix));
    return { ok: true, status: 200, json: async () => ({ items }) };
  };
  return { fetchImpl, calls };
}

const bridge = { getStorageBucket: () => 'demo.appspot.com', getAccessTokenForScope: async () => 'tok' };

test('a sweep deletes over-quota objects and files one flag for the account', async () => {
  const store = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000, env: {} });
  const { fetchImpl, calls } = fakeBucket({
    objects: [
      obj('private_chats/a_b/a/1.jpg', 10, '2026-12-01T00:00:00Z'),
      obj('private_chats/a_b/a/2.jpg', 10, '2026-12-02T00:00:00Z'),
      obj('private_chats/a_b/a/3.jpg', 10, '2026-12-03T00:00:00Z'),
      obj('private_chats/a_b/b/1.jpg', 10, '2026-12-01T00:00:00Z')
    ]
  });
  const readingBridge = {
    ...bridge,
    getDocument: async ({ path }) => (path.startsWith('private_chats/a_b/messages/')
      ? { exists: true, fields: { senderId: 'a' } }
      : { exists: false, fields: {} })
  };
  const summary = await runMediaQuotaSweep({
    adminBridge: readingBridge, ledger: store, fetchImpl, maxObjects: 2, maxBytes: 1e9, deleteEnabled: true
  });
  assert.equal(summary.ok, true);
  assert.equal(summary.accounts, 2);
  assert.equal(summary.overQuota, 1);
  assert.equal(summary.deleted, 1);
  assert.deepEqual(calls.del, ['private_chats/a_b/a/1.jpg']);
  assert.equal(summary.flagged, 1);
  assert.deepEqual(summary.flaggedUids, ['a']);

  const report = Array.from(store.moderationReports.values())[0];
  assert.equal(report.reportType, 'MEDIA_QUOTA');
  assert.equal(report.targetUserId, 'a');
  assert.equal(report.status, 'PENDING_REVIEW');
  const details = JSON.parse(report.details);
  assert.equal(details.objects, 3);
  assert.equal(details.deletedObjects, 1);
});

test('flagging twice leaves one open report, and deletion off leaves the objects alone', async () => {
  const store = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000, env: {} });
  const { fetchImpl, calls } = fakeBucket({
    objects: [
      obj('private_chats/a_b/a/1.jpg', 10, '2026-12-01T00:00:00Z'),
      obj('private_chats/a_b/a/2.jpg', 10, '2026-12-02T00:00:00Z')
    ]
  });
  const opts = { adminBridge: bridge, ledger: store, fetchImpl, maxObjects: 1, maxBytes: 1e9, deleteEnabled: false };
  const first = await runMediaQuotaSweep(opts);
  const second = await runMediaQuotaSweep(opts);
  assert.equal(first.flagged, 1);
  assert.equal(second.flagged, 0, 'the second pass finds the open report');
  assert.equal(store.moderationReports.size, 1);
  assert.deepEqual(calls.del, [], 'nothing deleted while deletion is off');
});

test('a deleted object leaves its message honest, so the read refuses instead of signing a dead URL', async () => {
  // The media route signs the object path without asking Storage whether the object is still there,
  // so a message whose bytes the sweep deleted would keep handing out URLs that 404. The takedown
  // path already marks the message; the sweep has to mark it the same way, and this is the
  // precondition for turning MEDIA_QUOTA_DELETE on at all.
  const store = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000, env: {} });
  const { fetchImpl, calls } = fakeBucket({
    objects: [
      obj('private_chats/a_b/a/m_old.jpg', 10, '2026-12-01T00:00:00Z'),
      obj('private_chats/a_b/a/m_new.jpg', 10, '2026-12-02T00:00:00Z')
    ]
  });
  const writes = [];
  const writingBridge = {
    ...bridge,
    // The message exists and carries no paid media, which is the only case the sweep may mark.
    getDocument: async ({ path }) => (path.startsWith('private_chats/a_b/messages/')
      ? { exists: true, fields: { senderId: 'a' } }
      : { exists: false, fields: {} }),
    setDocument: async ({ path, fields }) => {
      writes.push({ path, fields });
      return { configured: true, ok: true };
    }
  };
  const summary = await runMediaQuotaSweep({
    adminBridge: writingBridge, ledger: store, fetchImpl, maxObjects: 1, maxBytes: 1e9, deleteEnabled: true
  });
  assert.deepEqual(calls.del, ['private_chats/a_b/a/m_old.jpg'], 'the oldest object is the one deleted');
  assert.equal(summary.marked, 1, 'one message was marked');
  assert.deepEqual(writes, [
    { path: 'private_chats/a_b/messages/m_old', fields: { mediaRemovedByModeration: true } }
  ]);
});

test('a tier object marks the message it belongs to, not a document named after the tier', async () => {
  // private_chats/{chatId}/{seller}/{messageId}_t1.jpg is the tier copy of message {messageId}. Taking
  // everything before the first dot names a message {messageId}_t1, so the sweep deleted the copy,
  // reported one mark, and wrote the flag on a document that does not exist while the real message
  // kept handing out signed URLs.
  const store = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000, env: {} });
  const { fetchImpl, calls } = fakeBucket({
    objects: [
      obj('private_chats/a_b/a/m_t1.jpg', 10, '2026-12-01T00:00:00Z'),
      obj('private_chats/a_b/a/m_new.jpg', 10, '2026-12-02T00:00:00Z')
    ]
  });
  const writes = [];
  const writingBridge = {
    ...bridge,
    getDocument: async ({ path }) => (path === 'private_chats/a_b/messages/m'
      ? { exists: true, fields: { senderId: 'a' } }
      : { exists: false, fields: {} }),
    setDocument: async ({ path, fields }) => { writes.push({ path, fields }); return { configured: true, ok: true }; }
  };
  const summary = await runMediaQuotaSweep({
    adminBridge: writingBridge, ledger: store, fetchImpl, maxObjects: 1, maxBytes: 1e9, deleteEnabled: true
  });
  assert.deepEqual(calls.del, ['private_chats/a_b/a/m_t1.jpg'], 'the tier copy is the oldest, so it is the one deleted');
  assert.deepEqual(writes.map((w) => w.path), ['private_chats/a_b/messages/m'], 'the message, not {messageId}_t1');
  assert.equal(summary.marked, 1);
});

test('a message with paid media behind it is skipped and counted, never marked', async () => {
  // mediaRemovedByModeration is the client's "this was taken down by moderation" flag: it replaces the
  // media and hides the refund link. A quota deletion is not a moderation decision, and the sweep
  // leaves paid_media/ alone, so a paid buyer would lose the image and the way to ask for the coins
  // back while the bytes were still there.
  const store = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000, env: {} });
  const { fetchImpl, calls } = fakeBucket({
    objects: [
      obj('private_chats/a_b/a/m_paid.jpg', 10, '2026-12-01T00:00:00Z'),
      obj('private_chats/a_b/a/m_plain.jpg', 10, '2026-12-02T00:00:00Z'),
      obj('private_chats/a_b/a/m_plain2.jpg', 10, '2026-12-03T00:00:00Z')
    ]
  });
  const writes = [];
  const writingBridge = {
    ...bridge,
    getDocument: async ({ path }) => {
      if (path === 'private_chats/a_b/messages/m_paid') return { exists: true, fields: { senderId: 'a', hasPaidMedia: true } };
      if (path === 'private_chats/a_b/messages/m_plain') return { exists: true, fields: { senderId: 'a' } };
      if (path === 'private_chats/a_b/messages/m_plain2') return { exists: true, fields: { senderId: 'a' } };
      return { exists: false, fields: {} };
    },
    setDocument: async ({ path, fields }) => { writes.push({ path, fields }); return { configured: true, ok: true }; }
  };
  const summary = await runMediaQuotaSweep({
    adminBridge: writingBridge, ledger: store, fetchImpl, maxObjects: 1, maxBytes: 1e9, deleteEnabled: true
  });
  assert.deepEqual(calls.del, ['private_chats/a_b/a/m_plain.jpg'], 'the paid copy is left alone, the ordinary one goes');
  assert.equal(summary.skippedPaidBacked, 1, 'the paid-backed object is counted, not implied');
  assert.deepEqual(writes.map((w) => w.path), ['private_chats/a_b/messages/m_plain'], 'only the ordinary message is marked');
});

test('an object whose message is not there is skipped and counted, never deleted or marked', async () => {
  // The sweep must not delete what it cannot identify: a path under a chat's message tree whose
  // message is missing is a leftover or an id read wrong, and either way the bytes stay. Counting it
  // keeps an unexpected number visible instead of silent.
  const store = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000, env: {} });
  const { fetchImpl, calls } = fakeBucket({
    objects: [
      obj('private_chats/a_b/a/m_gone.jpg', 10, '2026-12-01T00:00:00Z'),
      obj('private_chats/a_b/a/m_kept.jpg', 10, '2026-12-02T00:00:00Z')
    ]
  });
  const writes = [];
  const writingBridge = {
    ...bridge,
    getDocument: async () => ({ exists: false, fields: {} }),
    setDocument: async ({ path, fields }) => { writes.push({ path, fields }); return { configured: true, ok: true }; }
  };
  const summary = await runMediaQuotaSweep({
    adminBridge: writingBridge, ledger: store, fetchImpl, maxObjects: 1, maxBytes: 1e9, deleteEnabled: true
  });
  assert.deepEqual(writes, [], 'no phantom message documents');
  assert.deepEqual(calls.del, [], 'nothing deleted on a guess');
  assert.equal(summary.marked, 0);
  assert.equal(summary.skippedOrphanObject, 1, 'a path whose message is gone is an orphan');
  assert.equal(summary.skippedNotChatMedia, 0, 'and not counted as something else');
  assert.equal(summary.skippedUnreadable, 0);
});

test('a sweep that cannot read messages deletes nothing', async () => {
  // Without a document reader every target is unidentified, and unidentified means untouched.
  const store = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000, env: {} });
  const { fetchImpl, calls } = fakeBucket({
    objects: [
      obj('private_chats/a_b/a/m_1.jpg', 10, '2026-12-01T00:00:00Z'),
      obj('private_chats/a_b/a/m_2.jpg', 10, '2026-12-02T00:00:00Z')
    ]
  });
  const summary = await runMediaQuotaSweep({
    adminBridge: bridge, ledger: store, fetchImpl, maxObjects: 1, maxBytes: 1e9, deleteEnabled: true
  });
  assert.deepEqual(calls.del, [], 'no reader, no deletion');
  assert.equal(summary.skippedUnreadable, 1, 'a missing document reader is a configuration fault, and says so');
  assert.equal(summary.skippedOrphanObject, 0, 'not an orphan-heavy bucket');
  assert.equal(summary.skippedNotChatMedia, 0);
});

test('a path that is not chat media is counted under its own name', async () => {
  // private_chats/{chatId}/{uid}/{file} is the shape the sweep can identify. Anything else under the
  // prefix is counted as what it is, so the three skip counters never stand in for each other.
  const store = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000, env: {} });
  const { fetchImpl, calls } = fakeBucket({
    objects: [
      obj('private_chats/a_b/a/nested/m_1.jpg', 10, '2026-12-01T00:00:00Z'),
      obj('private_chats/a_b/a/m_2.jpg', 10, '2026-12-02T00:00:00Z'),
      obj('private_chats/a_b/a/m_3.jpg', 10, '2026-12-03T00:00:00Z')
    ]
  });
  const writes = [];
  const writingBridge = {
    ...bridge,
    getDocument: async ({ path }) => (path.startsWith('private_chats/a_b/messages/')
      ? { exists: true, fields: { senderId: 'a' } }
      : { exists: false, fields: {} }),
    setDocument: async ({ path, fields }) => { writes.push({ path, fields }); return { configured: true, ok: true }; }
  };
  const summary = await runMediaQuotaSweep({
    adminBridge: writingBridge, ledger: store, fetchImpl, maxObjects: 1, maxBytes: 1e9, deleteEnabled: true
  });
  assert.deepEqual(calls.del, ['private_chats/a_b/a/m_2.jpg'], 'the nested path is not deleted');
  assert.equal(summary.skippedNotChatMedia, 1, 'and it is counted as not chat media');
  assert.equal(summary.skippedOrphanObject, 0);
  assert.equal(summary.skippedUnreadable, 0);
});

test('a message with a paid offering behind it is skipped even before it is bought', async () => {
  // The protected document is the record of a paid offering; the message carries no paid flag until
  // it is bought, so the offering record is the only signal that these bytes are a product.
  const store = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000, env: {} });
  const { fetchImpl, calls } = fakeBucket({
    objects: [
      obj('private_chats/a_b/a/m_offer.jpg', 10, '2026-12-01T00:00:00Z'),
      obj('private_chats/a_b/a/m_free.jpg', 10, '2026-12-02T00:00:00Z'),
      obj('private_chats/a_b/a/m_keep.jpg', 10, '2026-12-03T00:00:00Z')
    ]
  });
  const writes = [];
  const writingBridge = {
    ...bridge,
    getDocument: async ({ path }) => {
      if (path === 'private_chats/a_b/protected/m_offer') return { exists: true, fields: { senderId: 'a' } };
      if (path.startsWith('private_chats/a_b/messages/')) return { exists: true, fields: { senderId: 'a' } };
      return { exists: false, fields: {} };
    },
    setDocument: async ({ path, fields }) => { writes.push({ path, fields }); return { configured: true, ok: true }; }
  };
  const summary = await runMediaQuotaSweep({
    adminBridge: writingBridge, ledger: store, fetchImpl, maxObjects: 1, maxBytes: 1e9, deleteEnabled: true
  });
  assert.deepEqual(calls.del, ['private_chats/a_b/a/m_free.jpg'], 'the offering is left alone');
  assert.equal(summary.skippedPaidBacked, 1);
  assert.deepEqual(writes.map((w) => w.path), ['private_chats/a_b/messages/m_free']);
});

test('the sweep never deletes paid media, and counts what it left alone', async () => {
  // A buyer paid coins for these bytes. Deleting them is a refund decision, not a storage decision,
  // so the sweep skips every paid_media/ object before any delete and says how many it skipped: when
  // deletion is ever armed, that count is the number the refund conversation starts from.
  const store = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000, env: {} });
  const { fetchImpl, calls } = fakeBucket({
    objects: [
      obj('paid_media/a_b/a/m_paid.mp4', 1000, '2026-12-01T00:00:00Z'),
      obj('private_chats/a_b/a/m_old.jpg', 10, '2026-12-02T00:00:00Z'),
      obj('private_chats/a_b/a/m_new.jpg', 10, '2026-12-03T00:00:00Z')
    ]
  });
  const writes = [];
  const writingBridge = {
    ...bridge,
    getDocument: async ({ path }) => (path.startsWith('private_chats/a_b/messages/')
      ? { exists: true, fields: { senderId: 'a' } }
      : { exists: false, fields: {} }),
    setDocument: async ({ path, fields }) => {
      writes.push({ path, fields });
      return { configured: true, ok: true };
    }
  };
  const summary = await runMediaQuotaSweep({
    adminBridge: writingBridge, ledger: store, fetchImpl, maxObjects: 1, maxBytes: 1e9, deleteEnabled: true
  });
  assert.deepEqual(calls.del, ['private_chats/a_b/a/m_old.jpg'], 'the paid object is not deleted, the chat object is');
  assert.equal(summary.deleted, 1);
  assert.equal(summary.skippedPaidMedia, 1, 'the skipped paid object is counted, not implied');
  assert.deepEqual(writes.map((w) => w.path), ['private_chats/a_b/messages/m_old'], 'only the chat message is marked');
  assert.equal(summary.flagged, 1, 'the account is still flagged for a reviewer');
});

test('delivered paid copies have their own ceiling and are flagged, never deleted', async () => {
  // delivered_paid/ is what a buyer was handed for coins. No account owns it, so it sat outside every
  // tally this sweep made: nothing counted it and nothing would ever have said it was growing. It
  // gets a ceiling of its own, and a breach is a flag rather than a deletion, because removing these
  // bytes is a refund decision and not a storage one.
  const store = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000, env: {} });
  const { fetchImpl, calls } = fakeBucket({
    objects: [
      obj('delivered_paid/a_b/m_one.jpg', 1000, '2026-12-01T00:00:00Z'),
      obj('delivered_paid/a_b/m_two.jpg', 1000, '2026-12-02T00:00:00Z')
    ]
  });
  const opts = {
    adminBridge: bridge, ledger: store, fetchImpl,
    maxObjects: 100, maxBytes: 1e9,
    deliveredPaidMaxObjects: 1, deliveredPaidMaxBytes: 1e9,
    deleteEnabled: true
  };
  const summary = await runMediaQuotaSweep(opts);
  assert.deepEqual(calls.del, [], 'nothing under delivered_paid/ is deleted, even with deletion armed');
  assert.equal(summary.deliveredPaid?.objects, 2, 'the delivered copies are counted');
  assert.equal(summary.deliveredPaid?.over, true, 'two copies against a ceiling of one is over');
  assert.equal(summary.deliveredPaid?.flagged, true);
  const filed = Array.from(store.moderationReports.values()).filter((r) => r.reportType === 'MEDIA_QUOTA');
  assert.equal(filed.length, 1, 'one flag, in the queue a reviewer already reads');
  assert.equal(filed[0].targetUserId, 'delivered_paid', 'filed against the scope, not against a person');

  // A second pass reuses the open flag instead of filing another one.
  const again = await runMediaQuotaSweep(opts);
  assert.equal(again.deliveredPaid?.flagged, false);
  assert.equal(Array.from(store.moderationReports.values()).length, 1, 'still one flag');});

test('deletion is off by default: the sweep flags an over-quota account and removes nothing', async () => {
  const store = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000, env: {} });
  const { fetchImpl, calls } = fakeBucket({
    objects: [
      obj('private_chats/a_b/a/1.jpg', 10, '2026-12-01T00:00:00Z'),
      obj('private_chats/a_b/a/2.jpg', 10, '2026-12-02T00:00:00Z')
    ]
  });
  const summary = await runMediaQuotaSweep({ adminBridge: bridge, ledger: store, fetchImpl, maxObjects: 1, maxBytes: 1e9 });
  assert.equal(summary.overQuota, 1);
  assert.equal(summary.deleteEnabled, false);
  assert.equal(summary.deleted, 0);
  assert.deepEqual(calls.del, []);
  assert.equal(summary.flagged, 1, 'the account is still flagged for a reviewer');
});

test('the ceiling that ships is the ceiling the sweep applies: 301 objects flags an account, 300 does not', async () => {
  // Every other test in this file passes maxObjects in, which is right for testing the planning and
  // wrong for testing the policy: the default could be raised to a million and every one of them
  // would stay green while the bucket filled. This one passes no limit at all.
  const objectsFor = (n) => Array.from({ length: n }, (_, i) => obj(
    `private_chats/a_b/a/${String(i).padStart(4, '0')}.jpg`,
    10,
    '2026-12-01T00:00:00Z'
  ));
  const at = async (n) => {
    const store = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000, env: {} });
    const { fetchImpl } = fakeBucket({ objects: objectsFor(n) });
    const summary = await runMediaQuotaSweep({ adminBridge: bridge, ledger: store, fetchImpl });
    return summary;
  };

  const inside = await at(300);
  assert.equal(inside.ok, true);
  assert.equal(inside.overQuota, 0, '300 objects is at the ceiling, not over it');
  assert.equal(inside.flagged, 0);

  const over = await at(301);
  assert.equal(over.overQuota, 1, 'the 301st object is what the shipped ceiling refuses to absorb');
  assert.deepEqual(over.flaggedUids, ['a']);
  assert.equal(over.deleted, 0, 'deletion is off by default, so the account is flagged and nothing is removed');
});

test('a sweep with no bucket or a failing listing says so instead of counting zero', async () => {
  const store = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000, env: {} });
  const noBucket = await runMediaQuotaSweep({ adminBridge: { getStorageBucket: () => '' }, ledger: store });
  assert.equal(noBucket.ok, false);
  assert.equal(noBucket.reason, 'NO_STORAGE_BUCKET');

  const { fetchImpl } = fakeBucket({ objects: [], failList: true });
  const failed = await runMediaQuotaSweep({ adminBridge: bridge, ledger: store, fetchImpl });
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, 'LIST_FAILED');
  assert.equal(failed.status, 403);
});

test('the postgres half files the flag with one read and one insert, and a second pass reuses it', async () => {
  const { PostgresLedgerStore } = await import('../src/ledgerStore.js');
  const seen = [];
  let stored = null;
  const pool = {
    query: async (sql, params) => {
      seen.push({ sql, params });
      if (/SELECT \* FROM moderation_reports WHERE report_type = 'MEDIA_QUOTA'/.test(sql)) {
        return { rows: stored ? [{ ...stored }] : [], rowCount: stored ? 1 : 0 };
      }
      if (sql.startsWith('INSERT INTO moderation_reports')) {
        stored = {
          id: params[0], report_type: 'MEDIA_QUOTA', target_user_id: params[1], reporter_uid: 'system',
          reason: 'MEDIA_QUOTA', details: params[2], priority: 'NORMAL', status: 'PENDING_REVIEW'
        };
        return { rows: [{ ...stored }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
  };
  const store = new PostgresLedgerStore({ pool, env: {} });
  const first = await store.flagMediaQuota({ uid: 'a', objects: 400, bytes: 1, limitObjects: 300, limitBytes: 2 });
  assert.equal(first.flagged, true);
  const insert = seen.find((s) => s.sql.startsWith('INSERT INTO moderation_reports'));
  assert.match(insert.sql, /report_type, target_user_id, reporter_uid, reason, details, priority/);
  assert.equal(insert.params[1], 'a');
  assert.equal(insert.params[2], JSON.stringify({ objects: 400, bytes: 1, limitObjects: 300, limitBytes: 2, deletedObjects: 0, deletedBytes: 0 }));

  const second = await store.flagMediaQuota({ uid: 'a', objects: 400, bytes: 1 });
  assert.equal(second.flagged, false);
  assert.equal(seen.filter((s) => s.sql.startsWith('INSERT INTO moderation_reports')).length, 1);
});

test('the delivered_paid scope files one open report in Postgres, and a second pass reuses it', {
  skip: (process.env.AUDIT_PG_URL || process.env.DATABASE_URL) ? false : 'no Postgres configured (set AUDIT_PG_URL)'
}, async () => {
  // The scope name is not a uid, so this proves the Postgres column takes it (moderation_reports.
  // target_user_id is TEXT with no foreign key) and that the open-report dedupe is the row's, not a
  // read this pass makes.
  const url = process.env.AUDIT_PG_URL || process.env.DATABASE_URL;
  const store = await createLedgerStore({ ...process.env, DATABASE_URL: url, NODE_ENV: 'test' });
  try {
    const first = await store.flagMediaQuota({
      uid: DELIVERED_PAID_SCOPE, objects: 6000, bytes: 6 * 1024 * 1024 * 1024,
      limitObjects: MEDIA_QUOTA_DELIVERED_PAID_OBJECTS, limitBytes: MEDIA_QUOTA_DELIVERED_PAID_BYTES,
      deletedObjects: 0, deletedBytes: 0, atMs: Date.now()
    });
    assert.equal(first.flagged, true, 'the first pass files a report');
    const second = await store.flagMediaQuota({
      uid: DELIVERED_PAID_SCOPE, objects: 6001, bytes: 6 * 1024 * 1024 * 1024,
      limitObjects: MEDIA_QUOTA_DELIVERED_PAID_OBJECTS, limitBytes: MEDIA_QUOTA_DELIVERED_PAID_BYTES,
      deletedObjects: 0, deletedBytes: 0, atMs: Date.now()
    });
    assert.equal(second.flagged, false, 'the second pass finds the open report');
    const rows = await store.pool.query(
      "SELECT target_user_id, status FROM moderation_reports WHERE report_type = 'MEDIA_QUOTA' AND target_user_id = $1",
      [DELIVERED_PAID_SCOPE]
    );
    assert.equal(rows.rows.length, 1, 'one row under the scope name');
    assert.equal(rows.rows[0].status, 'PENDING_REVIEW');
  } finally {
    await store.pool.query("DELETE FROM moderation_reports WHERE report_type = 'MEDIA_QUOTA' AND target_user_id = $1", [DELIVERED_PAID_SCOPE]).catch(() => {});
    await store.close?.();
  }
});

test('the delivered-paid ceiling is filed even when another prefix fails to list', async () => {
  // The ceiling used to be evaluated after the per-account loop, and a failed listing of any prefix
  // returned before it. One bucket hiccup on private_chats/ then hid a delivered-paid breach for the
  // whole run - the number nobody looks at is the number that was never computed.
  const store = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000, env: {} });
  const objects = [
    obj('delivered_paid/a_b/1.jpg', 10, '2026-12-01T00:00:00Z'),
    obj('delivered_paid/a_b/2.jpg', 10, '2026-12-02T00:00:00Z'),
    obj('delivered_paid/a_b/3.jpg', 10, '2026-12-03T00:00:00Z')
  ];
  const fetchImpl = async (url, init = {}) => {
    if (init.method === 'DELETE') return { ok: true, status: 204 };
    const prefix = decodeURIComponent(/prefix=([^&]+)/.exec(url)[1]);
    if (prefix === 'private_chats/') return { ok: false, status: 403, json: async () => ({}) };
    const items = objects.filter((o) => o.name.startsWith(prefix));
    return { ok: true, status: 200, json: async () => ({ items }) };
  };
  const summary = await runMediaQuotaSweep({
    adminBridge: bridge,
    ledger: store,
    fetchImpl,
    deliveredPaidMaxObjects: 2,
    deliveredPaidMaxBytes: 1e9
  });
  assert.equal(summary.ok, false);
  assert.equal(summary.reason, 'LIST_FAILED');
  assert.equal(summary.deliveredPaid?.over, true, 'the breach is still reported');
  assert.equal(summary.deliveredPaid?.flagged, true, 'and still filed as a report');
  const reports = await store.listModerationReports('PENDING_REVIEW');
  assert.ok(
    reports.some((r) => r.targetUserId === DELIVERED_PAID_SCOPE),
    'a reviewer can see it'
  );
});

test('a delivered-paid report failure is surfaced without dropping the rest of the quota pass', async () => {
  const { fetchImpl, calls } = fakeBucket({ objects: [
    obj('delivered_paid/a_b/1.jpg', 10, '2026-12-01T00:00:00Z'),
    obj('delivered_paid/a_b/2.jpg', 10, '2026-12-02T00:00:00Z'),
    obj('private_chats/a_b/b/1.jpg', 10, '2026-12-01T00:00:00Z')
  ] });
  const flagUids = [];
  const ledger = { async flagMediaQuota({ uid }) {
    flagUids.push(uid);
    if (uid === DELIVERED_PAID_SCOPE) throw new Error('report store unavailable');
    return { flagged: true };
  } };
  const summary = await runMediaQuotaSweep({ adminBridge: bridge, ledger, fetchImpl, deliveredPaidMaxObjects: 1 });
  assert.equal(summary.deliveredPaid.over, true);
  assert.equal(summary.deliveredPaid.flagged, false);
  assert.deepEqual(summary.errors, [{ uid: DELIVERED_PAID_SCOPE, error: 'report store unavailable' }]);
  assert.equal(summary.accounts, 1, 'the account tally still completes');
  assert.deepEqual(flagUids, [DELIVERED_PAID_SCOPE]);
  assert.deepEqual(calls.del, []);
});
