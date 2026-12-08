// releaseHold: the ledger row goes in before the wallet moves, in the memory half of the store.
// The Postgres half is pinned by the statement-order assertions in wp1MoneySafetyAndProperty.test.js
// and wp3PostgresParityAndMigrations.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const UID = 'u_release_hold';

function storeWithCoins(coins = 100) {
  const store = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  const { user, wallet } = store._ensureUserSync({ uid: UID });
  user.ageVerified = true;
  wallet.pointsBalance = coins;
  return { store, wallet };
}

test('the same release key used twice credits once and writes one row', async () => {
  const { store } = storeWithCoins(100);

  const { hold } = await store.holdCoins({ uid: UID, amount: 30, purpose: 'MATCH_HOLD', idempotencyKey: 'hold_a' });
  const first = await store.releaseHold({ holdId: hold.holdId, idempotencyKey: 'rel_shared' });
  assert.equal(first.duplicate, false);

  const { hold: hold2 } = await store.holdCoins({ uid: UID, amount: 20, purpose: 'MATCH_HOLD', idempotencyKey: 'hold_b' });
  const beforeSecond = (await store.getWalletSummary(UID)).wallet.pointsBalance;
  const second = await store.releaseHold({ holdId: hold2.holdId, idempotencyKey: 'rel_shared' });

  assert.equal(second.duplicate, true, 'a spent release key answers duplicate');
  const rows = store.ledger.filter((e) => e.idempotencyKey === 'rel_shared');
  assert.equal(rows.length, 1, 'one ledger row for one release key');
  const after = (await store.getWalletSummary(UID)).wallet;
  assert.equal(after.pointsBalance, beforeSecond, 'the second release credited nothing');
  assert.equal(after.heldCoins, 20, 'the second hold is still held');
});

test('a hold short of its own release throws instead of crediting', async () => {
  const { store, wallet } = storeWithCoins(100);
  const { hold } = await store.holdCoins({ uid: UID, amount: 30, purpose: 'MATCH_HOLD', idempotencyKey: 'hold_c' });

  // The corruption: the hold says 30, the wallet only carries 10 of it. The old code clamped to
  // zero and credited the full 30 anyway.
  wallet.heldCoins = 10;
  await assert.rejects(
    store.releaseHold({ holdId: hold.holdId, idempotencyKey: 'rel_short' }),
    (e) => e.code === 'HELD_BALANCE_CORRUPT'
  );
  assert.equal(wallet.pointsBalance, 70, 'nothing was credited');
  assert.equal(store.ledger.filter((e) => e.idempotencyKey === 'rel_short').length, 0, 'no row was written');
  assert.equal(wallet.heldCoins, 10, 'the wallet was not touched');
});
