// The Postgres half of the send-coins option, against a real database: the flag-off path has to be
// the path it was before the head, and the flag-on path has to refuse where the memory store refuses.
// The memory half of the same assertions lives in coinTransfer.test.js; these two files together are
// what stops one store landing without the other.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skipPg = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

test('the switch off changes nothing, and the switch on refuses the payout route', { skip: skipPg, timeout: 180_000 }, async () => {
  const pg = (await import('pg')).default;
  const { PostgresLedgerStore } = await import('../src/ledgerStore.js');
  const { runMigrations } = await import('../src/migrator.js');
  const name = `huh_coin_transfer_${process.pid}_${Date.now().toString(36)}`;
  const freshUrl = new URL(URL_DB);
  freshUrl.pathname = `/${name}`;
  let pool = null;
  let admin = null;
  try {
    admin = new pg.Client({ connectionString: URL_DB });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    admin = null;
    pool = new pg.Pool({ connectionString: freshUrl.toString(), max: 4 });
    await runMigrations(pool);
    const store = new PostgresLedgerStore({
      pool,
      env: { NODE_ENV: 'test', BANK_ENCRYPTION_KEY: 'k'.repeat(32), PAYOUT_SETTLEMENT_HOLD_HOURS: '0', FIRST_PURCHASE_BONUS_PERCENT: '0' }
    });
    const verify = async (uid, displayName) => {
      await store.submitAgeVerification({ uid, displayName, email: `${uid}@e.com`, dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
      await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
    };
    await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'fan_1', isHost: false });
    await verify('fan_1', 'fan');
    await store.creditPlayPurchase({ uid: 'fan_1', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 60000, priceUsd: 200, purchaseToken: 'pt_key' });
    await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'host_1', isHost: true, hostCommissionPercent: 60 });
    await verify('host_1', 'host');
    for (let i = 0; i < 12; i += 1) {
      await store.sendGiftAtomic({ senderUid: 'fan_1', recipientUid: 'host_1', giftId: 'gift_rocket', idempotencyKey: `gift_${i}` });
    }
    // The rate is unset on this fresh database, so the switch has to refuse: on, with no rate, the
    // payout route is closed and the transfer is refused - an account with no way to move earnings.
    // Delete the rate guard in setCoinTransferSwitch and this case goes red, which is the point of it.
    await assert.rejects(
      () => store.setCoinTransferSwitch({ actorUid: 'admin_a', uid: 'host_1', enabled: true, reason: 'pilot' }),
      (err) => err.code === 'COIN_TRANSFER_RATE_REQUIRED' && err.statusCode === 409,
      'the Postgres switch refuses while the rate is unset'
    );
    assert.equal(await store.isCoinTransferEnabled({ uid: 'host_1' }), false, 'and the account is left as it was');

    await store.updateEconomyConfig({ reviewerUid: 'admin_a', coinTransferCoinsPerUsd: 200 });

    // Flag off: the payout route and the wallet read are what they were before this head.
    assert.equal(await store.isCoinTransferEnabled({ uid: 'host_1' }), false);
    const before = await store.getWalletSummary('host_1');
    assert.equal('coinTransfer' in before, false, 'no key at all for an account the switch has not reached');
    const payout = await store.createPayoutRequest({
      uid: 'host_1', amountCoins: 500, idempotencyKey: 'p_off',
      bankAccountHolder: 'holder', bankName: 'bank', ibanOrAccount: 'SA4420000001234567891234'
    });
    assert.equal(payout.request.status, 'PENDING_REVIEW', 'the route an agent has today still works');
    await store.cancelPayoutRequest({ uid: 'host_1', requestId: payout.request.id });

    // Flag on: the option is described, the transfer moves earned coins, and a retry does not move
    // them twice.
    await store.setCoinTransferSwitch({ actorUid: 'admin_a', uid: 'host_1', enabled: true, reason: 'pilot' });
    const on = await store.getWalletSummary('host_1');
    assert.equal(on.coinTransfer.rateCoinsPerUsd, 200);
    const earnedBefore = on.wallet.hostEarningsCoins + on.wallet.subAgentsEarningsCoins;
    const sent = await store.createCoinTransfer({ uid: 'host_1', coins: 500, clientRateCoinsPerUsd: 200, idempotencyKey: 'tx_1' });
    assert.equal(sent.transfer.usdCents, 250);
    const after = await store.getWalletSummary('host_1');
    assert.equal(after.wallet.hostEarningsCoins + after.wallet.subAgentsEarningsCoins, earnedBefore - 500);
    const retry = await store.createCoinTransfer({ uid: 'host_1', coins: 500, clientRateCoinsPerUsd: 200, idempotencyKey: 'tx_1' });
    assert.equal(retry.duplicate, true);
    assert.equal(retry.transfer.id, sent.transfer.id, 'the resend answers with the transfer that exists');
    const snapshot = await store.exportReconciliationSnapshot();
    const { reconcileLedgerSnapshot } = await import('../src/reconcileLedger.js');
    assert.deepEqual(reconcileLedgerSnapshot(snapshot).discrepancies, []);
    const debit = snapshot.ledgerEntries.find((e) => e.entryType === 'COIN_TRANSFER_DEBIT');
    assert.equal(debit.bucket, 'HOST_EARNINGS');
    assert.equal(debit.balanceAfter, after.wallet.hostEarningsCoins);
    assert.equal(debit.metadata.withdrawableCoins, 500);


    // The store refuses too, and this is the layer that enforces it on this database: the route's
    // guard is the earlier refusal, and this one holds for any caller that never reaches the route.
    assert.equal(await store.isCoinTransferEnabled({ uid: 'host_1' }), true, 'the read both layers refuse on');
    await assert.rejects(
      () => store.createPayoutRequest({
        uid: 'host_1', amountCoins: 500, idempotencyKey: 'p_on',
        bankAccountHolder: 'holder', bankName: 'bank', ibanOrAccount: 'SA4420000001234567891234'
      }),
      (err) => err.code === 'PAYOUT_MOVED_TO_COIN_TRANSFER' && err.statusCode === 409,
      'the Postgres store refuses for an enabled account'
    );

    // Off again: the rollback an operator would run, and the payout route has to come back with it.
    await store.setCoinTransferSwitch({ actorUid: 'admin_a', uid: 'host_1', enabled: false, reason: 'rollback' });
    assert.equal(await store.isCoinTransferEnabled({ uid: 'host_1' }), false, 'enabled: false is the switch going back');
    const reopened = await store.createPayoutRequest({
      uid: 'host_1', amountCoins: 500, idempotencyKey: 'p_after_off',
      bankAccountHolder: 'holder', bankName: 'bank', ibanOrAccount: 'SA4420000001234567891234'
    });
    assert.equal(reopened.request.status, 'PENDING_REVIEW', 'the payout route works again after the switch is turned off');
    assert.equal('coinTransfer' in (await store.getWalletSummary('host_1')), false, 'and the wallet stops describing the option');
  } finally {
    if (pool) await pool.end().catch(() => {});
    if (admin) await admin.end().catch(() => {});
    const drop = new pg.Client({ connectionString: URL_DB });
    await drop.connect();
    await drop.query(`DROP DATABASE IF EXISTS ${name}`).catch(() => {});
    await drop.end().catch(() => {});
  }
});
