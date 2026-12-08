// A rename has to reach the record. The first-write-wins guard kept the name from the first sync
// forever, and every screen that renders a name read that stale value.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, PLATFORM_TREASURY_UID } from '../src/ledgerStore.js';

const UID = 'u_rename';

test('a later non-blank name replaces the stored one', async () => {
  const store = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  store._ensureUserSync({ uid: UID, displayName: 'الاسم القديم' });
  const { user } = store._ensureUserSync({ uid: UID, displayName: 'الاسم الجديد' });
  assert.equal(user.displayName, 'الاسم الجديد');
});

test('a blank name never overwrites a real one', async () => {
  const store = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  store._ensureUserSync({ uid: UID, displayName: 'اسم حقيقي' });
  const { user } = store._ensureUserSync({ uid: UID });
  assert.equal(user.displayName, 'اسم حقيقي');
  store._ensureUserSync({ uid: UID, displayName: '   ' });
  assert.equal(store._ensureUserSync({ uid: UID }).user.displayName, 'اسم حقيقي');
});

test('the treasury keeps its own name whatever a sync passes', async () => {
  const store = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  const { user } = store._ensureUserSync({ uid: PLATFORM_TREASURY_UID, displayName: 'not the treasury' });
  assert.equal(user.displayName, 'خزينة المنصة');
});
