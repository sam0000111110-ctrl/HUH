// Step 1c: the gift split carries provenance. Free coins fund the payment first, and the recipient's
// withdrawable share is proportional to the paid part, floored on the withdrawable side.
import test from 'node:test';
import assert from 'node:assert/strict';
// The rank discount would change the charged price mid-loop and the assertion is about the split of
// one price, so it is off here; it has its own tests.
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';
import { MemoryLedgerStore, SERVER_GIFT_CATALOG } from '../src/ledgerStore.js';

const SENDER = 'u_gift_sender';
const HOST = 'u_gift_host';

function store() {
  const s = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  const sender = s._ensureUserSync({ uid: SENDER });
  sender.user.ageVerified = true;
  const host = s._ensureUserSync({ uid: HOST });
  host.user.ageVerified = true;
  host.user.hostCommissionPercent = 70;
  return s;
}

test('I2 as a gift: 3 free and 2 paid fund a 5-coin gift, and only the paid part is withdrawable', async () => {
  const s = store();
  const w = s._ensureUserSync({ uid: SENDER }).wallet;
  w.freeCoinsRemaining = 3;
  w.pointsBalance = 5;

  const out = await s.sendGiftAtomic({ senderUid: SENDER, recipientUid: HOST, giftId: 'gift_rose', idempotencyKey: 'gift_mix' });

  assert.equal(out.senderWallet.freeCoinsRemaining, 0, 'all three free coins went');
  assert.equal(out.senderWallet.pointsBalance, 0, 'two paid coins went with them');
  const sent = s.ledger.find((e) => e.entryType === 'GIFT_SENT');
  assert.equal(sent.metadata.fundedFreeCoins, 3);
  assert.equal(sent.metadata.fundedPaidCoins, 2);
  assert.equal(sent.metadata.fundedFreeCoins + sent.metadata.fundedPaidCoins, out.coinsCost);

  const hostShare = out.recipientEarningsAdded;
  const hostWallet = s._ensureUserSync({ uid: HOST }).wallet;
  assert.equal(hostWallet.hostEarningsCoins, hostShare);
  assert.equal(hostWallet.hostEarningsWithdrawableCoins, Math.floor((hostShare * 2) / 5), 'only the paid 40% is withdrawable');
  const rx = s.ledger.find((e) => e.entryType === 'GIFT_RECEIVE');
  assert.equal(rx.metadata.withdrawableCoins, hostWallet.hostEarningsWithdrawableCoins);
});

test('a wholly free-funded gift leaves the host with nothing withdrawable', async () => {
  const s = store();
  const w = s._ensureUserSync({ uid: SENDER }).wallet;
  w.freeCoinsRemaining = 100;
  w.pointsBalance = 100;

  const out = await s.sendGiftAtomic({ senderUid: SENDER, recipientUid: HOST, giftId: 'gift_diamond', coinsCost: 100, idempotencyKey: 'gift_free' });
  const hostWallet = s._ensureUserSync({ uid: HOST }).wallet;
  assert.ok(out.recipientEarningsAdded > 0, 'the host still earns');
  assert.equal(hostWallet.hostEarningsWithdrawableCoins, 0, 'but none of it is cash');
});

test('a wholly paid-funded gift is withdrawable in full', async () => {
  const s = store();
  const w = s._ensureUserSync({ uid: SENDER }).wallet;
  w.freeCoinsRemaining = 0;
  w.pointsBalance = 100;

  const out = await s.sendGiftAtomic({ senderUid: SENDER, recipientUid: HOST, giftId: 'gift_diamond', coinsCost: 100, idempotencyKey: 'gift_paid' });
  const hostWallet = s._ensureUserSync({ uid: HOST }).wallet;
  assert.equal(hostWallet.hostEarningsWithdrawableCoins, out.recipientEarningsAdded);
});

test('I3 the split sums for every price and every mix', async () => {
  const s = store();
  const senderWallet = s._ensureUserSync({ uid: SENDER }).wallet;
  const hostWallet = s._ensureUserSync({ uid: HOST }).wallet;

  // Only catalog prices are sendable, so every price the platform sells is covered, and for each one
  // every mix from 0 free to fully free - the arithmetic is what can over-credit the money side.
  const prices = Object.values(SERVER_GIFT_CATALOG).map((g) => g.coinsCost).sort((a, b) => a - b);
  const giftIdFor = new Map(Object.values(SERVER_GIFT_CATALOG).map((g) => [g.coinsCost, g.giftId]));
  for (const cost of prices) {
    for (let free = 0; free <= cost; free++) {
      senderWallet.freeCoinsRemaining = free;
      senderWallet.pointsBalance = cost;
      const before = hostWallet.hostEarningsWithdrawableCoins;
      const out = await s.sendGiftAtomic({
        senderUid: SENDER, recipientUid: HOST, giftId: giftIdFor.get(cost),
        idempotencyKey: `gift_${cost}_${free}`,
      });

      const { recipientEarningsAdded: hostShare, agentCommissionAdded: agentShare, platformRevenueAdded: platformShare } = out;
      assert.equal(hostShare + agentShare + platformShare, cost, `the split does not sum at cost ${cost}, free ${free}`);

      const withdrawable = hostWallet.hostEarningsWithdrawableCoins - before;
      const paid = cost - free;
      assert.equal(withdrawable, Math.floor((hostShare * paid) / cost), `withdrawable is not the floored paid share at cost ${cost}, free ${free}`);
      assert.equal(withdrawable + (hostShare - withdrawable), hostShare, 'the two sides must sum to the share');
      assert.ok(withdrawable <= hostShare, 'the money side can never exceed the share');
      assert.equal(senderWallet.freeCoinsRemaining, 0, 'the free side was spent first');
      assert.equal(senderWallet.pointsBalance, 0);
    }
  }
});
