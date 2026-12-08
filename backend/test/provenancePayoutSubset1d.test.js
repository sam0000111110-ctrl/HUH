// Step 1d: the payout path reads the withdrawable subsets, not the raw earnings buckets. A host can
// hold earnings that are not cash (a gift funded by free coins), and neither the availability number
// nor the draw may count them. Every assertion here holds with 1c absent, because 1d must be safe
// standalone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, MIN_PAYOUT_COINS } from '../src/ledgerStore.js';

const SENDER = 'u_payout_sender';
const HOST = 'u_payout_host';
const BANK = { bankAccountHolder: 'Sam Adam', bankName: 'CIB', ibanOrAccount: 'EG380019000500000000263180002' };

function store() {
  // No settlement hold, so the availability number is the subsets themselves and nothing is masked
  // by a fresh credit still settling.
  const s = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  s.payoutHoldHoursOverride = 0;
  const sender = s._ensureUserSync({ uid: SENDER });
  sender.user.ageVerified = true;
  const host = s._ensureUserSync({ uid: HOST });
  host.user.ageVerified = true;
  host.user.isHost = true;
  host.user.hostCommissionPercent = 70;
  return s;
}

test('I4 earnings that came from a free-funded gift are not withdrawable and the payout route refuses them', async () => {
  const s = store();
  const senderWallet = s._ensureUserSync({ uid: SENDER }).wallet;
  // Free coins offset the charge; the balance still has to cover the price before they are applied.
  senderWallet.freeCoinsRemaining = 100;
  senderWallet.pointsBalance = 100;

  // The whole gift is funded from free coins, so the host earns but earns nothing payable.
  const gift = await s.sendGiftAtomic({ senderUid: SENDER, recipientUid: HOST, giftId: 'gift_diamond', coinsCost: 100, idempotencyKey: 'payout_free_gift' });
  const hostWallet = s._ensureUserSync({ uid: HOST }).wallet;
  assert.ok(gift.recipientEarningsAdded > 0, 'the host still earns coins');
  assert.equal(hostWallet.hostEarningsCoins, gift.recipientEarningsAdded);
  assert.equal(hostWallet.hostEarningsWithdrawableCoins, 0, 'none of it is money');

  const availability = s._earningsAvailabilitySync(HOST, hostWallet);
  assert.equal(availability.availableEarningsCoins, 0, 'the earnings screen shows nothing withdrawable');

  await assert.rejects(
    () => s.createPayoutRequest({ uid: HOST, amountCoins: MIN_PAYOUT_COINS, ...BANK }),
    (err) => {
      assert.equal(err.code, 'INSUFFICIENT_EARNINGS', `expected INSUFFICIENT_EARNINGS, got ${err.code}: ${err.message}`);
      return true;
    }
  );
  // The refusal left the wallet alone, and no request exists to review.
  assert.equal(hostWallet.hostEarningsCoins, gift.recipientEarningsAdded);
  assert.equal(hostWallet.hostEarningsWithdrawableCoins, 0);
  assert.equal(s.payoutRequests.size, 0);
});

test('I6 a mixed balance cannot be paid out: only the withdrawable part counts, and a rejection restores both parts exactly', async () => {
  const s = store();
  const hostWallet = s._ensureUserSync({ uid: HOST }).wallet;
  // 600 payable coins inside a 1,100-coin bucket: 500 of it is a free-funded gift, not cash.
  hostWallet.hostEarningsCoins = 1_100;
  hostWallet.hostEarningsWithdrawableCoins = 600;
  const nonWithdrawable = hostWallet.hostEarningsCoins - hostWallet.hostEarningsWithdrawableCoins;
  assert.equal(nonWithdrawable, 500);

  const availability = s._earningsAvailabilitySync(HOST, hostWallet);
  assert.equal(availability.availableEarningsCoins, 600, 'the screen shows the payable part only');

  // One coin more than is payable is refused even though the bucket holds enough.
  await assert.rejects(
    () => s.createPayoutRequest({ uid: HOST, amountCoins: 601, ...BANK }),
    (err) => {
      assert.equal(err.code, 'INSUFFICIENT_EARNINGS', `expected INSUFFICIENT_EARNINGS, got ${err.code}: ${err.message}`);
      return true;
    }
  );
  assert.equal(hostWallet.hostEarningsCoins, 1_100);
  assert.equal(hostWallet.hostEarningsWithdrawableCoins, 600);

  // Exactly the payable amount goes through, and it takes only the payable part.
  const created = await s.createPayoutRequest({ uid: HOST, amountCoins: 600, ...BANK });
  assert.equal(hostWallet.hostEarningsWithdrawableCoins, 0, 'the payable part is drawn');
  assert.equal(hostWallet.hostEarningsCoins - hostWallet.hostEarningsWithdrawableCoins, nonWithdrawable, 'the free-funded part stays put');
  assert.equal(s._earningsAvailabilitySync(HOST, hostWallet).availableEarningsCoins, 0);

  // A rejection puts both parts back where they were.
  await s.reviewPayoutRequest({ reviewerUid: 'u_admin', requestId: created.request.id, decision: 'REJECTED' });
  assert.equal(hostWallet.hostEarningsCoins, 1_100);
  assert.equal(hostWallet.hostEarningsWithdrawableCoins, 600);
  assert.equal(s._earningsAvailabilitySync(HOST, hostWallet).availableEarningsCoins, 600);
});
