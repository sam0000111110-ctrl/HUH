import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const env = { PAYOUT_SETTLEMENT_HOLD_HOURS: '0', BANK_ENCRYPTION_KEY: 'snapshot-test-key' };

test('the entitlement snapshot carries the subscription and the badge level', async () => {
  let nowMs = Date.UTC(2026, 11, 7, 12, 0, 0);
  const store = new MemoryLedgerStore({ env, nowProvider: () => nowMs });
  await store.init();
  await store.ensureUser({ uid: 'vip_host', displayName: 'Vip', email: 'v@example.test' });
  await store.ensureUser({ uid: 'plain_user', displayName: 'Plain', email: 'p@example.test' });
  await store.grantSubscriptionPeriod({
    uid: 'vip_host',
    displayName: 'Vip',
    email: 'v@example.test',
    planId: 'sub_vip_monthly',
    productId: 'huh_sub_monthly',
    purchaseToken: 'tok_1',
    orderId: 'order_1',
    activeUntilMs: nowMs + 30 * 24 * 3600 * 1000,
    autoRenewing: true,
    priceUsd: 4.99
  });
  await store.recordBroadcastSession({
    streamId: 's1',
    hostUid: 'vip_host',
    startedAtMs: 0,
    endedAtMs: 5 * 3600 * 1000 + 1000,
    totalJoins: 150,
    peakViewers: 40
  });

  const rows = await store.listEntitlementSnapshot({ limit: 10, offset: 0 });
  const byUid = Object.fromEntries(rows.map((r) => [r.uid, r]));
  assert.equal(byUid.vip_host.vipActive, true);
  assert.ok(byUid.vip_host.broadcastLevel >= 1);
  assert.equal(byUid.plain_user.vipActive, false);
  assert.equal(byUid.plain_user.broadcastLevel, 0);

  // A lapse is reflected without any write: the view is computed from activeUntil.
  nowMs += 40 * 24 * 3600 * 1000;
  const lapsed = await store.listEntitlementSnapshot({ limit: 10, offset: 0 });
  assert.equal(lapsed.find((r) => r.uid === 'vip_host').vipActive, false);
});

test('the snapshot pages by uid and does not repeat', async () => {
  const store = new MemoryLedgerStore({ env });
  await store.init();
  for (const uid of ['a', 'b', 'c']) await store.ensureUser({ uid, displayName: uid, email: `${uid}@example.test` });
  const first = await store.listEntitlementSnapshot({ limit: 2, offset: 0 });
  const second = await store.listEntitlementSnapshot({ limit: 2, offset: 2 });
  assert.equal(first.length, 2);
  assert.equal(second.length, 1);
  const all = [...first, ...second].map((r) => r.uid);
  assert.deepEqual(all, [...new Set(all)]);
});
