// Does the status backfill write the truth onto a deleted account's document?
//
// Deletion marks the profile document with status DELETED (server.js, markAccessRevoked(uid,
// 'DELETED')) and leaves the ledger row's status alone, because the ledger's status column accepts
// only ACTIVE, SUSPENDED and BANNED. The backfill walks the ledger. So the question is what it does
// when the document says DELETED and the ledger says ACTIVE.
//
// The second reader wrote this probe against ed60b422, where case 1 asserted the bug: the script
// wrote ACTIVE over DELETED and the document stopped saying the account was deleted. It is kept
// here with the same fixtures and the same case names, asserting what the script must do instead -
// a probe that demonstrated the hole is worth more as the regression test for its repair than as a
// record of the hole.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runBackfillUserStatus } from '../scripts/backfillUserStatus.mjs';

function fakes({ ledgerRows, docs }) {
  const writes = [];
  const store = {
    mode: 'fake',
    async listUserStatuses({ limit = 500, offset = 0 } = {}) {
      return ledgerRows.slice(offset, offset + limit);
    }
  };
  const bridge = {
    async getDocument({ path }) {
      const uid = path.split('/')[1];
      if (!(uid in docs)) return { exists: false, fields: {} };
      return { exists: true, fields: { status: docs[uid] } };
    },
    async setDocument({ path, fields }) {
      const uid = path.split('/')[1];
      writes.push({ uid, status: fields.status });
      docs[uid] = fields.status;
      return { ok: true };
    }
  };
  return { store, bridge, writes, docs };
}

test('a deleted account whose document says DELETED is not rewritten to the ledger status ACTIVE', async () => {
  const { store, bridge, writes, docs } = fakes({
    ledgerRows: [
      { uid: 'u_deleted', status: 'ACTIVE' },
      { uid: 'u_suspended', status: 'SUSPENDED' },
      { uid: 'u_active', status: 'ACTIVE' }
    ],
    docs: { u_deleted: 'DELETED', u_active: 'ACTIVE' }
  });

  const summary = await runBackfillUserStatus({ store, bridge, dryRun: false });

  assert.deepEqual(writes, [
    { uid: 'u_suspended', status: 'SUSPENDED' }
  ]);
  assert.equal(docs.u_deleted, 'DELETED', 'the document still says the account is deleted');
  assert.equal(summary.keptDeletedOnlyOnDocument, 1, 'and the script says it kept it rather than passing over it');
  assert.equal(summary.written, 1);
});

test('a uid that exists only in Firestore is never visited, so nothing is defaulted onto it', async () => {
  const { store, bridge, writes, docs } = fakes({
    ledgerRows: [{ uid: 'u_active', status: 'ACTIVE' }],
    docs: { u_active: 'ACTIVE', u_doc_only: undefined }
  });
  await runBackfillUserStatus({ store, bridge, dryRun: false });
  assert.deepEqual(writes, []);
  assert.equal('u_doc_only' in docs, true, 'the document-only uid is untouched');
});

test('a second run writes nothing, and a dry run writes nothing at all', async () => {
  const { store, bridge, writes } = fakes({
    ledgerRows: [{ uid: 'u_suspended', status: 'SUSPENDED' }],
    docs: {}
  });
  const dry = await runBackfillUserStatus({ store, bridge, dryRun: true });
  assert.deepEqual(writes, []);
  assert.equal(dry.missing, 1);
  await runBackfillUserStatus({ store, bridge, dryRun: false });
  assert.equal(writes.length, 1);
  await runBackfillUserStatus({ store, bridge, dryRun: false });
  assert.equal(writes.length, 1, 'the second real run wrote nothing');
});
