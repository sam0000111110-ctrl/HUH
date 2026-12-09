// PAID is only reachable from APPROVED.
//
// reviewPayoutRequest accepted PAID from any non-final state, so an operator could mark a request
// paid straight out of PENDING_REVIEW: the approval decision, the person who made it and its audit
// row were all skipped, while the money left the reserved bucket. The order is approve, then pay.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

async function storeWithHost() {
  let now = 1_750_000_000_000;
  const advance = () => { now += 25 * 60 * 60 * 1000; };
  const store = new MemoryLedgerStore({
    nowProvider: () => now,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), PAYOUT_SETTLEMENT_HOLD_HOURS: '0', FIRST_PURCHASE_BONUS_PERCENT: '0' }
  });
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'host_1', isHost: true, hostCommissionPercent: 60 });
  await store.submitAgeVerification({
    uid: 'host_1', displayName: 'host', email: 'h@e.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1
  });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'host_1', decision: 'APPROVED' });
  await store.submitAgeVerification({
    uid: 'fan_1', displayName: 'fan', email: 'f@e.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1
  });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'fan_1', decision: 'APPROVED' });
  await store.creditPlayPurchase({ uid: 'fan_1', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 5000, priceUsd: 20, purchaseToken: 'pt_payout_1' });
  await store.sendGiftAtomic({ senderUid: 'fan_1', recipientUid: 'host_1', giftId: 'gift_rocket', idempotencyKey: 'gift_payout_1' });
  await store.sendGiftAtomic({ senderUid: 'fan_1', recipientUid: 'host_1', giftId: 'gift_rocket', idempotencyKey: 'gift_payout_2' });
  const created = await store.createPayoutRequest({
    uid: 'host_1', amountCoins: 500, payoutMethod: 'BANK_TRANSFER',
    bankAccountHolder: 'holder', bankName: 'bank', ibanOrAccount: 'SA4420000001234567891234'
  });
  return { store, requestId: created.request.id, created, advance };
}

test('PAID straight from PENDING_REVIEW is refused, and nothing moves', async () => {
  const { store, requestId, advance } = await storeWithHost();
  advance();
  const before = (await store.getWalletSummary('host_1')).wallet;

  await assert.rejects(
    () => store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'PAID', paymentReference: 'BANK-REF-1' }),
    (e) => e.code === 'PAYOUT_NOT_APPROVED' && e.statusCode === 409
  );

  const after = (await store.getWalletSummary('host_1')).wallet;
  assert.equal(after.reservedPayoutCoins, before.reservedPayoutCoins, 'the reserve is untouched');
  assert.equal(after.hostEarningsCoins, before.hostEarningsCoins);
  const request = store.payoutRequests.get(requestId);
  assert.equal(request.status, 'PENDING_REVIEW', 'the request is still waiting for a decision');
  assert.equal(store.ledger.filter((e) => e.uid === 'host_1' && e.entryType === 'WITHDRAWAL').length, 0, 'no withdrawal entry was written');
});

test('approve then pay still works', async () => {
  const { store, requestId, advance } = await storeWithHost();
  advance();

  const approved = await store.reviewPayoutRequest({ reviewerUid: 'admin_2', requestId, decision: 'APPROVED' });
  assert.equal(approved.request.status, 'APPROVED');
  assert.equal(approved.wallet.reservedPayoutCoins, 500, 'approval does not move the money');

  const paid = await store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'PAID', paymentReference: 'BANK-REF-2' });
  assert.equal(paid.request.status, 'PAID');
  assert.equal(paid.wallet.reservedPayoutCoins, 0, 'paying releases the reserve');
});

test('approve and reject from PENDING_REVIEW keep working', async () => {
  const a = await storeWithHost();
  a.advance();
  const approved = await a.store.reviewPayoutRequest({ reviewerUid: 'admin_2', requestId: a.requestId, decision: 'APPROVED' });
  assert.equal(approved.request.status, 'APPROVED');

  const b = await storeWithHost();
  b.advance();
  const rejected = await b.store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId: b.requestId, decision: 'REJECTED' });
  assert.equal(rejected.request.status, 'REJECTED');
  assert.equal(rejected.wallet.hostEarningsCoins, 720, 'the earnings come back to the host');
});

test('the self-approval refusal still comes first', async () => {
  const { store, requestId, advance } = await storeWithHost();
  advance();
  await assert.rejects(
    () => store.reviewPayoutRequest({ reviewerUid: 'host_1', requestId, decision: 'PAID', paymentReference: 'X' }),
    (e) => e.code === 'SELF_APPROVAL_FORBIDDEN'
  );
});

// The control is two people, not one signature twice. The reviewer who records the transfer as sent
// must not be the reviewer who approved it, and the row keeps naming the approver after the payment.
test('the reviewer who approved a request cannot be the one who records it as paid', async () => {
  const { store, requestId, advance } = await storeWithHost();
  advance();
  await store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'APPROVED' });
  const before = (await store.getWalletSummary('host_1')).wallet;

  await assert.rejects(
    () => store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'PAID', paymentReference: 'BANK-REF-9' }),
    (e) => e.code === 'PAYOUT_TWO_PERSON_REQUIRED' && e.statusCode === 409
  );

  const request = store.payoutRequests.get(requestId);
  assert.equal(request.status, 'APPROVED', 'the request stays approved and unpaid');
  const after = (await store.getWalletSummary('host_1')).wallet;
  assert.equal(after.reservedPayoutCoins, before.reservedPayoutCoins, 'the reserve is untouched');
  assert.equal(store.ledger.filter((e) => e.referenceId === requestId && e.entryType === 'WITHDRAWAL_PAID').length, 0);

  const paid = await store.reviewPayoutRequest({ reviewerUid: 'admin_2', requestId, decision: 'PAID', paymentReference: 'BANK-REF-9' });
  assert.equal(paid.request.status, 'PAID', 'a second reviewer can confirm the transfer');
  assert.equal(paid.request.approvedByUid, 'admin_1', 'the row still names who approved it');
});

// The Postgres half: the same two-person rule, with approved_by as a column so the approver survives
// the later decision that overwrites reviewer_uid. Gated on AUDIT_PG_URL like the other PG tests.
test('the Postgres store refuses a payment by the reviewer who approved it', {
  skip: (process.env.AUDIT_PG_URL || process.env.DATABASE_URL) ? false : 'no Postgres configured (set AUDIT_PG_URL)',
  timeout: 120_000
}, async () => {
  const pg = (await import('pg')).default;
  const { PostgresLedgerStore } = await import('../src/ledgerStore.js');
  const { runMigrations } = await import('../src/migrator.js');
  const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL;
  const name = `huh_two_person_${process.pid}_${Date.now().toString(36)}`;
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
    await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'fan_1', isHost: false });
    await store.submitAgeVerification({ uid: 'fan_1', displayName: 'fan', email: 'f@e.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
    await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'fan_1', decision: 'APPROVED' });
    await store.creditPlayPurchase({ uid: 'fan_1', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 50000, priceUsd: 200, purchaseToken: 'pt_two_person' });
    await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'host_1', isHost: true, hostCommissionPercent: 60 });
    await store.submitAgeVerification({ uid: 'host_1', displayName: 'host_1', email: 'host_1@e.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
    await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'host_1', decision: 'APPROVED' });
    for (let i = 0; i < 12; i += 1) {
      await store.sendGiftAtomic({ senderUid: 'fan_1', recipientUid: 'host_1', giftId: 'gift_rocket', idempotencyKey: `tp_gift_${i}` });
    }
    const created = await store.createPayoutRequest({
      uid: 'host_1', amountCoins: 500, payoutMethod: 'BANK_TRANSFER', idempotencyKey: 'tp_1',
      bankAccountHolder: 'holder', bankName: 'bank', ibanOrAccount: 'SA4420000001234567891234'
    });
    const requestId = created.request.id;
    // The column default is the 24-hour security hold; this case is about who may decide, not about
    // the clock, so the hold is moved into the past on the row itself.
    await pool.query(`UPDATE payout_requests SET earliest_review_at = NOW() - INTERVAL '1 hour' WHERE id = $1`, [requestId]);

    await store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'APPROVED' });
    await assert.rejects(
      () => store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'PAID', paymentReference: 'WIRE-TP-1' }),
      (e) => e.code === 'PAYOUT_TWO_PERSON_REQUIRED' && e.statusCode === 409
    );
    const afterRefusal = await pool.query(`SELECT status, approved_by FROM payout_requests WHERE id = $1`, [requestId]);
    assert.equal(afterRefusal.rows[0].status, 'APPROVED', 'the request stays approved and unpaid');
    assert.equal(afterRefusal.rows[0].approved_by, 'admin_1', 'the approver is on the row, apart from reviewer_uid');

    const paid = await store.reviewPayoutRequest({ reviewerUid: 'admin_2', requestId, decision: 'PAID', paymentReference: 'WIRE-TP-1' });
    assert.equal(paid.request.status, 'PAID', 'a second reviewer can confirm the transfer');
    const afterPay = await pool.query(`SELECT approved_by, reviewer_uid FROM payout_requests WHERE id = $1`, [requestId]);
    assert.equal(afterPay.rows[0].approved_by, 'admin_1', 'the payment does not overwrite who approved');
    assert.equal(afterPay.rows[0].reviewer_uid, 'admin_2', 'reviewer_uid is the last decision');
  } finally {
    if (pool) await pool.end().catch(() => {});
    const closer = admin || new pg.Client({ connectionString: URL_DB });
    if (!admin) await closer.connect().catch(() => {});
    await closer.query(`DROP DATABASE IF EXISTS ${name}`).catch(() => {});
    await closer.end().catch(() => {});
  }
});
