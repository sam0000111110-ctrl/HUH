// Platform revenue is the treasury's number: every coin a spend, a match capture or a gift sends to
// the platform lands in wallet_accounts.platform_revenue_coins and in a PLATFORM_REVENUE ledger row.
//
// The ledger row is the record of the move, so the balance has to move only when a row was actually
// written. It used to move first and write the row second with ON CONFLICT (idempotency_key) DO
// NOTHING: a repeated key credited the treasury again while the ledger kept one row, and nothing
// could see the difference until a reconciliation ran.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MemoryLedgerStore, PLATFORM_TREASURY_UID } from '../src/ledgerStore.js';

function treasuryCoins(store) {
  return Number(store.wallets.get(PLATFORM_TREASURY_UID)?.platformRevenueCoins || 0);
}

function platformRows(store, key) {
  return store.ledger.filter((e) => e.idempotencyKey === key && e.entryType === 'PLATFORM_REVENUE');
}

function newStore() {
  return new MemoryLedgerStore({});
}

test('the same revenue key twice moves the treasury once and writes one ledger row', () => {
  const store = newStore();
  store._creditPlatformRevenueSync({ amount: 100, idempotencyKey: 'spend_a_plat', description: 'revenue' });
  const afterFirst = treasuryCoins(store);
  assert.equal(afterFirst, 100);

  store._creditPlatformRevenueSync({ amount: 100, idempotencyKey: 'spend_a_plat', description: 'revenue' });

  assert.equal(treasuryCoins(store), afterFirst, 'the second call must not move the treasury again');
  assert.equal(platformRows(store, 'spend_a_plat').length, 1, 'one row for one key');
});

test('the ledger row and the balance still agree after a repeated key', () => {
  const store = newStore();
  store._creditPlatformRevenueSync({ amount: 70, idempotencyKey: 'gift_plat' });
  store._creditPlatformRevenueSync({ amount: 70, idempotencyKey: 'gift_plat' });

  const rows = platformRows(store, 'gift_plat');
  const ledgerSum = rows.reduce((sum, e) => sum + Number(e.delta), 0);
  assert.equal(ledgerSum, 70, 'the ledger records the move once');
  assert.equal(treasuryCoins(store), ledgerSum, 'the balance is what the ledger says it is');
  assert.equal(rows[0].balanceAfter, 70, 'balance_after is the balance after the row, not before it');
});

test('two different keys both land', () => {
  const store = newStore();
  store._creditPlatformRevenueSync({ amount: 40, idempotencyKey: 'spend_one_plat' });
  store._creditPlatformRevenueSync({ amount: 60, idempotencyKey: 'spend_two_plat' });
  assert.equal(treasuryCoins(store), 100);
});

test('a reversal still moves the treasury the other way', () => {
  const store = newStore();
  store._creditPlatformRevenueSync({ amount: 50, idempotencyKey: 'spend_c_plat' });
  store._creditPlatformRevenueSync({ amount: -50, idempotencyKey: 'refund_c_plat', allowNegative: true });
  assert.equal(treasuryCoins(store), 0);
});

test('the postgres helper writes the ledger row before it moves the balance', () => {
  // No Postgres instance in this suite, so the order is checked at the source: the insert that
  // decides whether the key was already used has to come first, and a conflict has to return
  // before the balance update. Reading the order is weaker than running it, and the postgres
  // suite is where the behaviour itself is exercised.
  const source = readFileSync(new URL('../src/ledger/postgresLedgerStore.js', import.meta.url), 'utf8');
  const start = source.indexOf('async _creditPlatformRevenueTx(');
  assert.ok(start > 0, 'the helper exists');
  const body = source.slice(start, source.indexOf('async _recordActivityTx(', start));
  const insertAt = body.indexOf('INSERT INTO ledger_entries');
  const updateAt = body.indexOf('UPDATE wallet_accounts');
  assert.ok(insertAt > 0 && updateAt > 0, 'both statements are in the helper');
  assert.ok(insertAt < updateAt, 'the ledger insert comes before the balance update');
  assert.match(body, /RETURNING entry_uuid/, 'the insert reports whether it wrote a row');
  assert.match(body, /if \(ins\.rowCount === 0\)/, 'a key that was already used returns before the update');
});
