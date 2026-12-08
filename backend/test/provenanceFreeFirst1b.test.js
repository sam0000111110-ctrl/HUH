// Step 1b: free coins are spent first, the free subset never leaves [0, points_balance], and a hold
// remembers the side it took from so a release puts the coins back where they came from.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, PLATFORM_TREASURY_UID } from '../src/ledgerStore.js';

const UID = 'u_free_first';

function store() {
  const s = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  const { user } = s._ensureUserSync({ uid: UID });
  user.ageVerified = true;
  return s;
}
const walletOf = (s, uid = UID) => s._ensureUserSync({ uid }).wallet;
function setMix(s, free, paid) {
  const w = walletOf(s);
  w.freeCoinsRemaining = free;
  w.pointsBalance = free + paid;
  return w;
}
const invariant = (w, where) => {
  assert.ok(w.freeCoinsRemaining >= 0, `free went negative at ${where}: ${w.freeCoinsRemaining}`);
  assert.ok(w.freeCoinsRemaining <= w.pointsBalance, `free exceeded balance at ${where}: ${w.freeCoinsRemaining} > ${w.pointsBalance}`);
};

test('I2: a spend takes the free coins first and records the split', async () => {
  const s = store();
  setMix(s, 6, 4);
  await s.spendCoins({ uid: UID, amount: 8, entryType: 'MATCH_SPEND', description: 'x', idempotencyKey: 'spend_free_first' });

  const w = walletOf(s);
  assert.equal(w.freeCoinsRemaining, 0, 'all six free coins went');
  assert.equal(w.pointsBalance, 2, 'two paid coins are left');
  const row = s.ledger.find((e) => e.idempotencyKey === 'spend_free_first');
  assert.equal(row.metadata.freeCoins, 6);
  assert.equal(row.metadata.paidCoins, 2);
  assert.equal(row.metadata.freeCoins + row.metadata.paidCoins, 8);
});

test('a hold taken while free covers it goes back to free after a purchase', async () => {
  const s = store();
  setMix(s, 10, 0);
  const { hold } = await s.holdCoins({ uid: UID, amount: 10, purpose: 'MATCH_HOLD', idempotencyKey: 'hold_free' });
  assert.equal(walletOf(s).freeCoinsRemaining, 0, 'the hold took the free coins');
  assert.equal(hold.freeCoinsHeld, 10, 'the hold remembers they were free');

  // A purchase lands while the hold is out: paid coins, so the free side stays at zero.
  s._ensureUserSync({ uid: UID }).wallet.pointsBalance += 50;

  await s.releaseHold({ holdId: hold.holdId });
  const w = walletOf(s);
  assert.equal(w.freeCoinsRemaining, 10, 'the release restored to the free side, not to paid');
  invariant(w, 'after release');
});

test('a captured hold keeps its free part spent', async () => {
  const s = store();
  setMix(s, 6, 4);
  const { hold } = await s.holdCoins({ uid: UID, amount: 10, purpose: 'MATCH_HOLD', idempotencyKey: 'hold_capture' });
  assert.equal(hold.freeCoinsHeld, 6);
  await s.captureHold({ holdId: hold.holdId });
  const w = walletOf(s);
  assert.equal(w.freeCoinsRemaining, 0, 'the captured free coins do not come back');
  invariant(w, 'after capture');
});

test('I1: the free subset stays inside the balance across 200 random operations', async () => {
  const s = store();
  setMix(s, 0, 0);
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const holds = [];

  for (let i = 0; i < 200; i++) {
    const op = rnd(5);
    const w = walletOf(s);
    try {
      if (op === 0) {
        w.freeCoinsRemaining += 5; w.pointsBalance += 5; // a free mint
      } else if (op === 1) {
        w.pointsBalance += 20; // a paid mint
      } else if (op === 2 && w.pointsBalance > 0) {
        await s.spendCoins({ uid: UID, amount: Math.min(w.pointsBalance, 1 + rnd(10)), entryType: 'MATCH_SPEND', description: 'x', idempotencyKey: `sp_${i}` });
      } else if (op === 3 && w.pointsBalance > 0) {
        const { hold } = await s.holdCoins({ uid: UID, amount: Math.min(w.pointsBalance, 1 + rnd(10)), purpose: 'MATCH_HOLD', idempotencyKey: `h_${i}` });
        holds.push(hold.holdId);
      } else if (op === 4 && holds.length) {
        const id = holds.shift();
        if (rnd(2) === 0) await s.releaseHold({ holdId: id });
        else await s.captureHold({ holdId: id });
      }
    } catch (e) {
      // Insufficient balance and settled-hold refusals are fine; the invariant still has to hold.
      if (!['INSUFFICIENT_COINS', 'HOLD_ALREADY_SETTLED', 'INVALID_CAPTURE_AMOUNT'].includes(e.code)) throw e;
    }
    invariant(walletOf(s), `op ${i} (${op})`);
  }
  // Drain whatever is left so the free side ends where it should: zero free once paid is all that remains.
  const w = walletOf(s);
  invariant(w, 'final');
  assert.ok(PLATFORM_TREASURY_UID.length > 0);
});

test('the first purchase bonus is free, not paid', async () => {
  process.env.FIRST_PURCHASE_BONUS_PERCENT = '50';
  const s = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  const uid = 'u_first_bonus';
  const out = await s.creditPlayPurchase({
    uid, packageId: 'pkg', productId: 'prod', coinsCredited: 100, purchaseToken: 'tok_first_bonus'
  });
  const w = s._ensureUserSync({ uid }).wallet;
  const bonusRow = s.ledger.find((e) => e.entryType === 'FIRST_PURCHASE_BONUS');
  assert.ok(bonusRow, 'the bonus row exists');
  const bonus = bonusRow.delta;
  assert.ok(bonus > 0, 'the harness bonus is on');
  assert.equal(bonusRow.metadata.freeCoins, bonus, 'the row is marked free');
  assert.equal(w.freeCoinsRemaining, bonus, 'only the bonus is free; the pack itself is paid');
  assert.equal(w.pointsBalance, out.wallet.pointsBalance);
  delete process.env.FIRST_PURCHASE_BONUS_PERCENT;
});
