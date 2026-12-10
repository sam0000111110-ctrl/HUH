// A deleted host reassigned through the memory store must answer DELETED, the same answer the
// Postgres half gives for the same call (`_mapUser` at the return of `assignHostToSubAgent`).
//
// This is the one line of #832's fix that is a code change rather than a docs edit, and the PR's
// own test file does not touch it: `deletedAccountStatus.test.js` never calls `assignHostToSubAgent`.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const ENV = {
  BANK_ENCRYPTION_KEY: 'k'.repeat(32),
  FIRST_PURCHASE_BONUS_PERCENT: '0',
  RANK_GIFT_DISCOUNT_ENABLED: 'false'
};

const store = () => new MemoryLedgerStore({ env: ENV, nowProvider: () => 1_750_000_000_000 });

test('a deleted host reassigned through the memory store answers DELETED', async () => {
  const s = store();
  await s.ensureUser({ uid: 'admin', displayName: 'admin' });
  await s.ensureUser({ uid: 'host', displayName: 'host' });

  assert.equal((await s.ensureUser({ uid: 'host' })).user.status, 'ACTIVE', 'before deletion');

  await s.deleteUserAccount({ uid: 'host' });
  const res = await s.assignHostToSubAgent({ actorUid: 'admin', hostUid: 'host', subAgentUid: null, isAdmin: true });

  assert.equal(res.user.status, 'DELETED');
  assert.ok(res.user.deletedAt, 'the deletion is still recorded on the object');
});

test('a live host reassigned through the memory store still answers ACTIVE', async () => {
  const s = store();
  await s.ensureUser({ uid: 'admin', displayName: 'admin' });
  await s.ensureUser({ uid: 'host2', displayName: 'host2' });

  const res = await s.assignHostToSubAgent({ actorUid: 'admin', hostUid: 'host2', subAgentUid: null, isAdmin: true });
  assert.equal(res.user.status, 'ACTIVE');
  assert.equal(res.user.deletedAt, null);
});
