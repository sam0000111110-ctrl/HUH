// A PAID row that names no approver is not payable.
//
// The two-person rule was `approverUid && approverUid === reviewerUid`, so a row recording neither
// an approver nor a reviewer skipped the comparison and one person could pay it. Absence read as
// permission, which is the same fail-open shape as the self-approval the rule exists to stop.
// Provenance that is missing is a refusal, not a pass.
//
// The other two cases are behaviour that must not change while closing that: a clawback reset
// keeps the recorded approver, and a row already PAID stays paid with the reserve moving once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

async function storeWithHost({ amountCoins = 500, gifts = 2 } = {}) {
  let now = 1_750_000_000_000;
  const advance = () => { now += 25 * 60 * 60 * 1000; };
  const store = new MemoryLedgerStore({
    nowProvider: () => now,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), PAYOUT_SETTLEMENT_HOLD_HOURS: '0', FIRST_PURCHASE_BONUS_PERCENT: '0' }
  });
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'host_1', isHost: true, hostCommissionPercent: 60 });
  await store.submitAgeVerification({ uid: 'host_1', displayName: 'host', email: 'h@e.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'host_1', decision: 'APPROVED' });
  await store.submitAgeVerification({ uid: 'fan_1', displayName: 'fan', email: 'f@e.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'fan_1', decision: 'APPROVED' });
  await store.creditPlayPurchase({ uid: 'fan_1', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 5000, priceUsd: 20, purchaseToken: 'pt_noapprover_1' });
  for (let i = 0; i < gifts; i += 1) {
    await store.sendGiftAtomic({ senderUid: 'fan_1', recipientUid: 'host_1', giftId: 'gift_rocket', idempotencyKey: `na_g${i}` });
  }
  const created = await store.createPayoutRequest({
    uid: 'host_1', amountCoins, payoutMethod: 'BANK_TRANSFER',
    bankAccountHolder: 'holder', bankName: 'bank', ibanOrAccount: 'SA4420000001234567891234'
  });
  return { store, requestId: created.request.id, advance };
}

test('a row with no approver anywhere cannot be paid by one person', async () => {
  const { store, requestId, advance } = await storeWithHost();
  advance();
  await store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'APPROVED' });
  // The shape the rule has to survive: APPROVED with nothing recording who approved it, so the
  // fallback to reviewerUid has nothing to fall back to either.
  const row = store.payoutRequests.get(requestId);
  row.approvedByUid = null;
  row.reviewerUid = null;
  const before = (await store.getWalletSummary('host_1')).wallet;

  await assert.rejects(
    () => store.reviewPayoutRequest({ reviewerUid: 'admin_2', requestId, decision: 'PAID', paymentReference: 'NA-1' }),
    (e) => e.code === 'PAYOUT_TWO_PERSON_REQUIRED'
      && e.statusCode === 409
      && e.details.approvedByUid === null
  );

  const after = (await store.getWalletSummary('host_1')).wallet;
  assert.equal(after.reservedPayoutCoins, before.reservedPayoutCoins, 'the reserve is untouched');
  assert.equal(store.payoutRequests.get(requestId).status, 'APPROVED', 'the request is still unpaid');
  assert.equal(store.ledger.filter((e) => e.uid === 'host_1' && e.entryType === 'WITHDRAWAL').length, 0, 'no withdrawal entry was written');
});

test('a clawback reset keeps the approver it recorded, and still needs a second person to pay', async () => {
  // A request above the minimum, so a 120-point clawback shrinks it into review rather than below
  // the floor (where the store rejects it instead).
  const { store, requestId, advance } = await storeWithHost({ amountCoins: 2000, gifts: 8 });
  advance();
  await store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'APPROVED' });

  // A refund landing on an approved request shrinks it and sends it back to review. That reset
  // clears reviewerUid, so if it also lost the approver the row would be the no-approver shape
  // above and one person could take it the rest of the way.
  store._takeFromReservedPayoutSync({ uid: 'host_1', shortfall: 120, messageId: 'na_m1', buyerUid: 'fan_1' });
  const reset = store.payoutRequests.get(requestId);
  assert.equal(reset.status, 'PENDING_REVIEW', 'the shrunken request is back in review');
  assert.equal(reset.reviewerUid, null, 'the reset clears the last decision');
  assert.equal(reset.approvedByUid, 'admin_1', 'but the approver it recorded survives the reset');

  await assert.rejects(
    () => store.reviewPayoutRequest({ reviewerUid: 'admin_2', requestId, decision: 'PAID', paymentReference: 'NA-2' }),
    (e) => e.code === 'PAYOUT_NOT_APPROVED'
  );

  // Re-approving names the approver again, and the person who approved is still not the payer.
  await store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'APPROVED' });
  await assert.rejects(
    () => store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'PAID', paymentReference: 'NA-3' }),
    (e) => e.code === 'PAYOUT_TWO_PERSON_REQUIRED'
  );
});

test('a legacy paid row cannot be paid twice, and the reserve moves once', async () => {
  const { store, requestId, advance } = await storeWithHost();
  advance();
  await store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'APPROVED' });
  store.payoutRequests.get(requestId).approvedByUid = null; // an old row: no approver column value
  const before = (await store.getWalletSummary('host_1')).wallet;
  await store.reviewPayoutRequest({ reviewerUid: 'admin_2', requestId, decision: 'PAID', paymentReference: 'NA-4' });
  const paid = (await store.getWalletSummary('host_1')).wallet;
  assert.equal(paid.reservedPayoutCoins, before.reservedPayoutCoins - 500, 'the reserve is released once');

  await assert.rejects(
    () => store.reviewPayoutRequest({ reviewerUid: 'admin_2', requestId, decision: 'PAID', paymentReference: 'NA-5' }),
    (e) => e.code === 'PAYOUT_ALREADY_FINALIZED'
  );
  const after = (await store.getWalletSummary('host_1')).wallet;
  assert.equal(after.reservedPayoutCoins, paid.reservedPayoutCoins, 'and paying it again moves nothing');
});

// The Postgres store carries the same rule; the refusal is what makes the absence of an approver
// matter there, so it is proven against a live database rather than assumed from the twin.
test('the Postgres store refuses a payment on a row with no approver', {
  skip: (process.env.AUDIT_PG_URL || process.env.DATABASE_URL) ? false : 'no Postgres configured (set AUDIT_PG_URL)',
  timeout: 120_000
}, async () => {
  const pg = (await import('pg')).default;
  const { PostgresLedgerStore } = await import('../src/ledgerStore.js');
  const { runMigrations } = await import('../src/migrator.js');
  const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL;
  const name = `huh_no_approver_${process.pid}_${Date.now().toString(36)}`;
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
    await store.creditPlayPurchase({ uid: 'fan_1', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 50000, priceUsd: 200, purchaseToken: 'pt_no_approver' });
    await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'host_1', isHost: true, hostCommissionPercent: 60 });
    await store.submitAgeVerification({ uid: 'host_1', displayName: 'host_1', email: 'host_1@e.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
    await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'host_1', decision: 'APPROVED' });
    for (let i = 0; i < 12; i += 1) {
      await store.sendGiftAtomic({ senderUid: 'fan_1', recipientUid: 'host_1', giftId: 'gift_rocket', idempotencyKey: `na_pg_gift_${i}` });
    }
    const created = await store.createPayoutRequest({
      uid: 'host_1', amountCoins: 500, payoutMethod: 'BANK_TRANSFER', idempotencyKey: 'na_pg_1',
      bankAccountHolder: 'holder', bankName: 'bank', ibanOrAccount: 'SA4420000001234567891234'
    });
    const requestId = created.request.id;
    await pool.query(`UPDATE payout_requests SET earliest_review_at = NOW() - INTERVAL '1 hour' WHERE id = $1`, [requestId]);
    await store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId, decision: 'APPROVED' });
    // The row the rule has to survive: APPROVED with no approver recorded anywhere.
    await pool.query(`UPDATE payout_requests SET approved_by = NULL, reviewer_uid = NULL WHERE id = $1`, [requestId]);
    const reservedBefore = (await store.getWalletSummary('host_1')).wallet.reservedPayoutCoins;

    await assert.rejects(
      () => store.reviewPayoutRequest({ reviewerUid: 'admin_2', requestId, decision: 'PAID', paymentReference: 'NA-PG-1' }),
      (e) => e.code === 'PAYOUT_TWO_PERSON_REQUIRED'
        && e.statusCode === 409
        && e.details.approvedByUid === null
    );

    const after = await pool.query(`SELECT status, approved_by, payment_reference FROM payout_requests WHERE id = $1`, [requestId]);
    assert.equal(after.rows[0].status, 'APPROVED', 'the request stays approved and unpaid');
    assert.equal(after.rows[0].payment_reference, null, 'no reference was recorded');
    const reservedAfter = (await store.getWalletSummary('host_1')).wallet.reservedPayoutCoins;
    assert.equal(reservedAfter, reservedBefore, 'and the reserve is untouched');
  } finally {
    if (pool) await pool.end();
    if (admin) await admin.end().catch(() => {});
    const cleanup = new pg.Client({ connectionString: URL_DB });
    await cleanup.connect().catch(() => {});
    await cleanup.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => {});
    await cleanup.end().catch(() => {});
  }
});
