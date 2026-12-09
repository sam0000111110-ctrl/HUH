import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeLedgerForAbuse, resolveMonitorConfig } from '../src/paymentsMonitor.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { createCallServer } from '../src/server.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

const T = 1_750_000_000_000;
const free = (uid) => ({ uid, entryType: 'DAILY_FREE', delta: 50, createdAtMs: T });
const gift = (from, to, coins) => ({ uid: from, entryType: 'GIFT_SENT', delta: -coins, createdAtMs: T, metadata: { recipientUid: to } });
const cfg = resolveMonitorConfig({});

test('flags many free-coin accounts gifting one host, and the host withdrawing it', () => {
  const entries = [];
  for (let i = 0; i < 5; i++) { entries.push(free(`g${i}`), gift(`g${i}`, 'hostA', 100)); }
  entries.push({ uid: 'hostA', entryType: 'WITHDRAWAL_RESERVE', delta: 500, createdAtMs: T });
  const { alerts } = analyzeLedgerForAbuse(entries, cfg);
  const types = alerts.map((a) => a.type);
  assert.ok(types.includes('FREE_COIN_LAUNDERING'));
  assert.ok(types.includes('WITHDRAWAL_OF_SUSPECT_EARNINGS'));
  assert.equal(alerts[0].severity, 'high');
  const l = alerts.find((a) => a.type === 'FREE_COIN_LAUNDERING');
  assert.equal(l.uid, 'hostA');
  assert.equal(l.details.freeOnlySenders, 5);
});

test('does not flag normal paying fans, a small free gift, or too few senders', () => {
  const paying = [];
  for (let i = 0; i < 6; i++) paying.push({ uid: `p${i}`, entryType: 'PURCHASE', delta: 500, createdAtMs: T }, free(`p${i}`), gift(`p${i}`, 'hostB', 100));
  assert.equal(analyzeLedgerForAbuse(paying, cfg).alerts.length, 0);
  const few = [free('a'), gift('a', 'hostC', 1000), free('b'), gift('b', 'hostC', 1000)];
  assert.equal(analyzeLedgerForAbuse(few, cfg).alerts.length, 0);
  const small = [];
  for (let i = 0; i < 4; i++) small.push(free(`s${i}`), gift(`s${i}`, 'hostD', 10));
  assert.equal(analyzeLedgerForAbuse(small, cfg).alerts.length, 0);
});

test('a paid-heavy host with a few free senders stays under the free-share threshold', () => {
  const e = [];
  for (let i = 0; i < 3; i++) e.push(free(`f${i}`), gift(`f${i}`, 'hostE', 100));
  e.push({ uid: 'whale', entryType: 'PURCHASE', delta: 9000, createdAtMs: T }, gift('whale', 'hostE', 5000));
  assert.equal(analyzeLedgerForAbuse(e, cfg).alerts.some((a) => a.type === 'FREE_COIN_LAUNDERING'), false);
});

test('flags large and repeated withdrawals; bad env values fall back to defaults', () => {
  const e = [1, 2, 3].map(() => ({ uid: 'w1', entryType: 'WITHDRAWAL_RESERVE', delta: 25000, createdAtMs: T }));
  const types = analyzeLedgerForAbuse(e, cfg).alerts.map((a) => a.type);
  assert.ok(types.includes('LARGE_WITHDRAWAL') && types.includes('REPEAT_WITHDRAWALS'));
  const bad = resolveMonitorConfig({ ALERT_LAUNDER_MIN_SENDERS: '0', ALERT_WINDOW_HOURS: 'x', ALERT_LAUNDER_FREE_SHARE_PERCENT: '500' });
  assert.equal(bad.launderMinSenders, 3);
  assert.equal(bad.windowHours, 168);
  assert.equal(bad.launderFreeShare, 100);
});

test('memory store returns real ledger entries for the monitor, and the admin route is admin-only', async () => {
  const store = new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), FIRST_PURCHASE_BONUS_PERCENT: '0' } });
  // Authority lives in the ledger, so the fixture puts the admin role there rather than on
  // a token: the token claim is a mirror of this, not the source of it.
  seedLedgerAdminRolesSync(store, {
    adm1: 'SUPER_ADMIN'
  });
  await store.creditPlayPurchase({ uid: 'u1', packageId: 'pkg_1', productId: 'ayer_coins_100', coinsCredited: 100, priceUsd: 1, purchaseToken: 'pt_mon' });
  const rows = await store.listLedgerEntriesSince({ sinceMs: 0, entryTypes: ['PURCHASE'] });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].entryType, 'PURCHASE');
  assert.equal((await store.listLedgerEntriesSince({ sinceMs: Date.now() + 1000, entryTypes: ['PURCHASE'] })).length, 0);

  const { server } = createCallServer({
    env: { LIVEKIT_URL: 'wss://t.local', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's-12345678901234567890', ADMIN_UIDS: 'adm1' },
    ledger: store,
    tokenVerifier: async (t) => ({ adm: { uid: 'adm1', name: 'A', email: 'a@huh.app', isAdmin: true }, usr: { uid: 'u1', name: 'U', email: 'u@huh.app', isAdmin: false } }[t] || null)
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const get = (tok) => fetch(`${base}/api/admin/payments-alerts`, { headers: { Authorization: `Bearer ${tok}` } });
    const user = await get('usr');
    assert.ok([401, 403].includes(user.status), `normal user got ${user.status}`);
    const adm = await get('adm');
    assert.equal(adm.status, 200);
    const body = await adm.json();
    assert.ok(Array.isArray(body.alerts));
    assert.equal(body.summary.entriesScanned, 1);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
