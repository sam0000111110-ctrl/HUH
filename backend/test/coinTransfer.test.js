// Earned coins leaving the app as money, per account and behind a switch.
//
// The three ways this kind of feature goes wrong, each pinned here: an option the server describes
// to an account that may not use it; a granted perk that can be turned into money; and a retried
// request that moves the coins twice.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, PLATFORM_TREASURY_UID } from '../src/ledgerStore.js';
import { createCallServer } from '../src/server.js';

process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const BANK = { bankAccountHolder: 'holder', bankName: 'bank', ibanOrAccount: 'SA4420000001234567891234' };

/** A host with earned coins, a fan with purchased balance, and an admin who can set the switch. */
async function storeWithAgent({ gifts = 12 } = {}) {
  const store = new MemoryLedgerStore({
    nowProvider: () => 1_750_000_000_000,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), PAYOUT_SETTLEMENT_HOLD_HOURS: '0', FIRST_PURCHASE_BONUS_PERCENT: '0' }
  });
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'fan_1', isHost: false });
  await store.submitAgeVerification({ uid: 'fan_1', displayName: 'fan', email: 'f@e.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'fan_1', decision: 'APPROVED' });
  // The fan pays for the gifts, so the fan holds purchased balance. The host holds earnings only,
  // which is what makes the two kinds of coin distinguishable in these tests.
  await store.creditPlayPurchase({ uid: 'fan_1', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 60000, priceUsd: 200, purchaseToken: 'pt_key' });
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'host_1', isHost: true, hostCommissionPercent: 60 });
  await store.submitAgeVerification({ uid: 'host_1', displayName: 'host_1', email: 'host_1@e.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'host_1', decision: 'APPROVED' });
  for (let i = 0; i < gifts; i += 1) {
    await store.sendGiftAtomic({ senderUid: 'fan_1', recipientUid: 'host_1', giftId: 'gift_rocket', idempotencyKey: `gift_${i}` });
  }
  return store;
}

test('the option is absent from the wallet payload until an admin turns it on, and the transfer is refused anyway', async () => {
  const store = await storeWithAgent();
  await store.updateEconomyConfig({ reviewerUid: 'admin_a', coinTransferCoinsPerUsd: 200 });
  const before = await store.getWalletSummary('host_1');
  assert.equal('coinTransfer' in before, false, 'no key at all: hidden is not the same as off');

  await assert.rejects(
    () => store.createCoinTransfer({ uid: 'host_1', coins: 100, clientRateCoinsPerUsd: 200, idempotencyKey: 'k1' }),
    (err) => err.code === 'COIN_TRANSFER_DISABLED' && err.statusCode === 403,
    'the switch is read from the account, so nothing the request says can open it'
  );
});

test('turning it on needs a reason, leaves an audit row naming the actor, and then the payload describes it', async () => {
  const store = await storeWithAgent();
  await store.updateEconomyConfig({ reviewerUid: 'admin_a', coinTransferCoinsPerUsd: 200 });
  await assert.rejects(
    () => store.setCoinTransferSwitch({ actorUid: 'admin_a', uid: 'host_1', enabled: true }),
    (err) => err.code === 'COIN_TRANSFER_REASON_REQUIRED' && err.statusCode === 400
  );
  await store.setCoinTransferSwitch({ actorUid: 'admin_a', uid: 'host_1', enabled: true, reason: 'pilot' });

  const audit = await store.getAuditLogs({ action: 'COIN_TRANSFER_ENABLED', limit: 5 });
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actorUid, 'admin_a');
  assert.equal(audit[0].targetId, 'host_1');

  const after = await store.getWalletSummary('host_1');
  assert.equal(after.coinTransfer.rateCoinsPerUsd, 200);
  assert.equal(after.coinTransfer.availableCoins > 0, true);
});

test('a transfer moves earned coins to the platform, records the rate, and leaves the spendable balance alone', async () => {
  const store = await storeWithAgent();
  await store.updateEconomyConfig({ reviewerUid: 'admin_a', coinTransferCoinsPerUsd: 200 });
  await store.setCoinTransferSwitch({ actorUid: 'admin_a', uid: 'host_1', enabled: true, reason: 'pilot' });

  const before = await store.getWalletSummary('host_1');
  const earnedBefore = before.wallet.hostEarningsCoins + before.wallet.subAgentsEarningsCoins;
  const spendableBefore = before.wallet.pointsBalance;
  // The gifts already credited the platform its commission, so the move is measured as a delta.
  const platformBefore = (await store.getWalletSummary(PLATFORM_TREASURY_UID)).wallet.platformRevenueCoins;
  const sent = await store.createCoinTransfer({ uid: 'host_1', coins: 500, clientRateCoinsPerUsd: 200, idempotencyKey: 'k_send' });

  assert.equal(sent.transfer.rateCoinsPerUsd, 200, 'the rate that was in force is on the row');
  assert.equal(sent.transfer.usdCents, 250, '500 coins at 200 per dollar is $2.50');
  const after = await store.getWalletSummary('host_1');
  assert.equal(after.wallet.hostEarningsCoins + after.wallet.subAgentsEarningsCoins, earnedBefore - 500);
  assert.equal(after.wallet.pointsBalance, spendableBefore, 'purchased balance is not earnings and does not move');

  const debit = (await store.getWalletSummary('host_1')).transactions.find((t) => t.entryType === 'COIN_TRANSFER_DEBIT');
  assert.ok(debit, 'the agent side of the move is a ledger row');
  assert.equal(debit.metadata.rateCoinsPerUsd, 200, 'and it carries the rate, which the coin amount cannot reconstruct');

  const platform = await store.getWalletSummary(PLATFORM_TREASURY_UID);
  assert.equal(platform.wallet.platformRevenueCoins, platformBefore + 500, 'the other side of the same move');
});

test('a retried key answers with the first transfer and does not move the coins twice', async () => {
  const store = await storeWithAgent();
  await store.updateEconomyConfig({ reviewerUid: 'admin_a', coinTransferCoinsPerUsd: 200 });
  await store.setCoinTransferSwitch({ actorUid: 'admin_a', uid: 'host_1', enabled: true, reason: 'pilot' });

  const first = await store.createCoinTransfer({ uid: 'host_1', coins: 500, clientRateCoinsPerUsd: 200, idempotencyKey: 'k_once' });
  const earnedAfterFirst = (await store.getWalletSummary('host_1')).wallet.hostEarningsCoins;
  const second = await store.createCoinTransfer({ uid: 'host_1', coins: 500, clientRateCoinsPerUsd: 200, idempotencyKey: 'k_once' });

  assert.equal(second.duplicate, true);
  assert.equal(second.transfer.id, first.transfer.id, 'the resend answers with the transfer that exists');
  assert.equal((await store.getWalletSummary('host_1')).wallet.hostEarningsCoins, earnedAfterFirst, 'and nothing was debited twice');

  await assert.rejects(
    () => store.createCoinTransfer({ uid: 'host_1', coins: 400, clientRateCoinsPerUsd: 200, idempotencyKey: 'k_once' }),
    (err) => err.code === 'IDEMPOTENCY_KEY_REUSED' && err.statusCode === 409,
    'the same key with another amount is a client bug, not a retry'
  );
});

test('granted balance is not transferable, and the app rate has to be the rate in force', async () => {
  const store = await storeWithAgent({ gifts: 0 });
  await store.updateEconomyConfig({ reviewerUid: 'admin_a', coinTransferCoinsPerUsd: 200 });
  await store.setCoinTransferSwitch({ actorUid: 'admin_a', uid: 'host_1', enabled: true, reason: 'pilot' });

  await assert.rejects(
    () => store.createCoinTransfer({ uid: 'host_1', coins: 500, clientRateCoinsPerUsd: 200, idempotencyKey: 'k_grant' }),
    (err) => err.code === 'INSUFFICIENT_EARNINGS' && err.statusCode === 402,
    'a perk that can be turned into money is a payout with extra steps'
  );

  await store.sendGiftAtomic({ senderUid: 'fan_1', recipientUid: 'host_1', giftId: 'gift_rocket', idempotencyKey: 'gift_x' });
  await assert.rejects(
    () => store.createCoinTransfer({ uid: 'host_1', coins: 10, clientRateCoinsPerUsd: 250, idempotencyKey: 'k_rate' }),
    (err) => err.code === 'COIN_TRANSFER_RATE_CHANGED' && err.statusCode === 409 && err.details?.rateCoinsPerUsd === 200
  );
});

test('the payout route refuses an enabled account and still serves a disabled one', async () => {
  const store = await storeWithAgent();
  await store.updateEconomyConfig({ reviewerUid: 'admin_a', coinTransferCoinsPerUsd: 200 });
  const { server } = createCallServer({
    env: { LIVEKIT_URL: 'wss://test.livekit.local', LIVEKIT_API_KEY: 'lk', LIVEKIT_API_SECRET: 'lk-test', PAYOUTS_ENABLED: 'true', BANK_ENCRYPTION_KEY: 'k'.repeat(32) },
    ledger: store,
    tokenVerifier: async (token) => (token === 'host_tok' ? { uid: 'host_1', name: 'h', email: 'h@e.com' } : null)
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (body) => fetch(`${base}/api/payouts/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer host_tok' },
    body: JSON.stringify(body)
  });
  try {
    // The switch has not reached this account: the identical request still succeeds, which is the
    // migration staying open for everybody it has not touched.
    const open = await post({ amountCoins: 500, ...BANK, idempotencyKey: 'p_open' });
    assert.equal(open.status, 201, 'a disabled account keeps the payout route it has today');

    await store.setCoinTransferSwitch({ actorUid: 'admin_a', uid: 'host_1', enabled: true, reason: 'pilot' });
    const closed = await post({ amountCoins: 500, ...BANK, idempotencyKey: 'p_closed' });
    assert.equal(closed.status, 409);
    assert.equal((await closed.json()).error, 'PAYOUT_MOVED_TO_COIN_TRANSFER', 'the switch is the flag, and it is read from the account');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('the switch cannot land before the rate, so no account is left with no way to move earnings', async () => {
  // With the switch on and no rate, the payout route is closed and the transfer is refused - an
  // account with no way out. The order is enforced here rather than documented.
  const store = await storeWithAgent();
  await assert.rejects(
    () => store.setCoinTransferSwitch({ actorUid: 'admin_a', uid: 'host_1', enabled: true, reason: 'pilot' }),
    (err) => err.code === 'COIN_TRANSFER_RATE_REQUIRED' && err.statusCode === 409,
    'the switch refuses while the rate is unset'
  );
  assert.equal(await store.isCoinTransferEnabled({ uid: 'host_1' }), false, 'and the account is left as it was');
  // The payout route still works for it, which is the state the refusal protects.
  const still = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, idempotencyKey: 'p_before_rate', ...BANK });
  assert.equal(still.request.status, 'PENDING_REVIEW');
  await store.cancelPayoutRequest({ uid: 'host_1', requestId: still.request.id });

  await store.updateEconomyConfig({ reviewerUid: 'admin_a', coinTransferCoinsPerUsd: 200 });
  await store.setCoinTransferSwitch({ actorUid: 'admin_a', uid: 'host_1', enabled: true, reason: 'pilot' });
  assert.equal(await store.isCoinTransferEnabled({ uid: 'host_1' }), true, 'rate first, then the switch, and it opens');
});

test('the store refuses a payout for an enabled account, and still serves a disabled one', async () => {
  // The route refuses first, but the route is not the only caller of this method. This is the pair
  // that makes the store's own layer real: the same call, once refused and once served, differing
  // only in the account's switch.
  const store = await storeWithAgent();
  await store.updateEconomyConfig({ reviewerUid: 'admin_a', coinTransferCoinsPerUsd: 200 });
  const body = { amountCoins: 500, ...BANK, idempotencyKey: 'p_store_off' };
  const served = await store.createPayoutRequest({ uid: 'host_1', ...body });
  assert.equal(served.request.status, 'PENDING_REVIEW', 'a disabled account still gets the route the store has today');
  await store.cancelPayoutRequest({ uid: 'host_1', requestId: served.request.id });

  await store.setCoinTransferSwitch({ actorUid: 'admin_a', uid: 'host_1', enabled: true, reason: 'pilot' });
  await assert.rejects(
    () => store.createPayoutRequest({ uid: 'host_1', ...body, idempotencyKey: 'p_store_on' }),
    (err) => err.code === 'PAYOUT_MOVED_TO_COIN_TRANSFER' && err.statusCode === 409,
    'the store itself refuses, not only the route'
  );
});

test('turning the switch back off restores the payout route and stops describing the option', async () => {
  // Off is not only the state an account is born in; it is a state an admin reaches by turning the
  // switch back. The tests above prove the closed half. This is the rollback an operator would run,
  // and the payout route has to come back with it, with the wallet no longer describing the option.
  const store = await storeWithAgent();
  await store.updateEconomyConfig({ reviewerUid: 'admin_a', coinTransferCoinsPerUsd: 200 });
  await store.setCoinTransferSwitch({ actorUid: 'admin_a', uid: 'host_1', enabled: true, reason: 'pilot' });
  await assert.rejects(
    () => store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, ...BANK, idempotencyKey: 'p_while_on' }),
    (err) => err.code === 'PAYOUT_MOVED_TO_COIN_TRANSFER' && err.statusCode === 409,
    'the closed half, so the reopen below is a change and not a coincidence'
  );

  await store.setCoinTransferSwitch({ actorUid: 'admin_a', uid: 'host_1', enabled: false, reason: 'rollback' });
  assert.equal(await store.isCoinTransferEnabled({ uid: 'host_1' }), false, 'enabled: false is the switch going back');
  const back = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, ...BANK, idempotencyKey: 'p_after_off' });
  assert.equal(back.request.status, 'PENDING_REVIEW', 'the payout route works again after the switch is turned off');
  assert.equal('coinTransfer' in (await store.getWalletSummary('host_1')), false, 'and the wallet stops describing the option');
  const audit = await store.getAuditLogs({ action: 'COIN_TRANSFER_DISABLED', limit: 5 });
  assert.equal(audit.length, 1, 'the turn-off is on the record too, not only the turn-on');
  assert.equal(audit[0].details.reason, 'rollback');
});

test('the request cannot claim the switch: the server reads the account, not the body', async () => {
  const store = await storeWithAgent();
  await store.updateEconomyConfig({ reviewerUid: 'admin_a', coinTransferCoinsPerUsd: 200 });
  const { server } = createCallServer({
    env: { LIVEKIT_URL: 'wss://test.livekit.local', LIVEKIT_API_KEY: 'lk', LIVEKIT_API_SECRET: 'lk-test', BANK_ENCRYPTION_KEY: 'k'.repeat(32) },
    ledger: store,
    tokenVerifier: async (token) => (token === 'host_tok' ? { uid: 'host_1', name: 'h', email: 'h@e.com' } : null)
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const res = await fetch(`${base}/api/coin-transfer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer host_tok', 'Idempotency-Key': 'claim_1' },
      body: JSON.stringify({ coins: 100, rateCoinsPerUsd: 200, coinTransferEnabled: true, enabled: true })
    });
    assert.equal(res.status, 403, 'a claim in the body is not a switch');
    assert.equal((await res.json()).error, 'COIN_TRANSFER_DISABLED');
    // Read through the store, not a guessed URL: the client's wallet comes from /api/auth/sync, and
    // a fetch of a path that does not exist would parse to nothing and pass this for the wrong
    // reason. The route-level payload check belongs with the auth/sync test, not here.
    const summary = await store.getWalletSummary('host_1');
    assert.equal('coinTransfer' in summary, false, 'and the wallet still does not describe the option');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('a mixed earnings transfer reconciles and writes one debit per changed bucket', async () => {
  const store = await storeWithAgent();
  // Move a portion of one legitimate gift earning into the agency bucket in the test fixture.
  // The initial supply still comes from the real purchase and gift ledger paths above.
  const wallet = store.wallets.get('host_1');
  const earning = store.ledger.find((e) => e.uid === 'host_1' && e.entryType === 'GIFT_RECEIVE');
  const agency = earning.delta;
  earning.bucket = 'AGENCY_EARNINGS';
  wallet.hostEarningsCoins -= agency;
  wallet.hostEarningsWithdrawableCoins -= agency;
  wallet.subAgentsEarningsCoins += agency;
  wallet.subAgentsEarningsWithdrawableCoins += agency;
  await store.updateEconomyConfig({ reviewerUid: 'admin_a', coinTransferCoinsPerUsd: 200 });
  await store.setCoinTransferSwitch({ actorUid: 'admin_a', uid: 'host_1', enabled: true, reason: 'pilot' });
  const { reconcileLedgerSnapshot } = await import('../src/reconcileLedger.js');
  assert.equal(reconcileLedgerSnapshot(await store.exportReconciliationSnapshot()).ok, true);
  await store.createCoinTransfer({ uid: 'host_1', coins: agency + 400, clientRateCoinsPerUsd: 200, idempotencyKey: 'mix' });
  const snapshot = await store.exportReconciliationSnapshot();
  const report = reconcileLedgerSnapshot(snapshot);
  assert.deepEqual(report.discrepancies, []);
  const debits = snapshot.ledgerEntries.filter((e) => e.entryType === 'COIN_TRANSFER_DEBIT');
  assert.deepEqual(debits.sort((a, b) => a.bucket.localeCompare(b.bucket)).map((e) => [e.bucket, e.delta, e.balanceAfter, e.metadata.withdrawableCoins]), [
    ['AGENCY_EARNINGS', -agency, wallet.subAgentsEarningsCoins, agency],
    ['HOST_EARNINGS', -400, wallet.hostEarningsCoins, 400]
  ]);
  // Keep historical, immutable combined rows reconcilable without rewriting ledger history.
  const old = { ...debits[1], delta: -(agency + 400), metadata: { fromHostCoins: 400, fromAgencyCoins: agency } };
  const legacyReport = reconcileLedgerSnapshot({ ...snapshot, ledgerEntries: [
    ...snapshot.ledgerEntries.filter((e) => e.entryType !== 'COIN_TRANSFER_DEBIT'), old
  ] });
  assert.deepEqual(legacyReport.discrepancies, []);
});
