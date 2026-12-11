// A refund clawback takes coins out of a host's reserved payout and shrinks the request's
// amountCoins, but it leaves from_sub_agents_coins / from_host_coins at the figures the request was
// created with. A rejection that restores that original split therefore hands the host back the
// coins the platform already paid a buyer, and the refund is paid twice. The restore is what the
// request still holds, sub-agents first, which is the order creation draws in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, PostgresLedgerStore } from '../src/ledgerStore.js';

process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const BANK = { bankAccountHolder: 'holder', bankName: 'bank', ibanOrAccount: 'SA4420000001234567891234' };

async function memoryCase({ approveFirst = false } = {}) {
  let now = 1_750_000_000_000;
  const store = new MemoryLedgerStore({
    nowProvider: () => now,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), PAYOUT_SETTLEMENT_HOLD_HOURS: '0', FIRST_PURCHASE_BONUS_PERCENT: '0' }
  });
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'fan_1', isHost: false });
  await store.submitAgeVerification({ uid: 'fan_1', displayName: 'fan', email: 'f@e.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'fan_1', decision: 'APPROVED' });
  await store.creditPlayPurchase({ uid: 'fan_1', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 50000, priceUsd: 200, purchaseToken: 'pt_clawback' });
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'host_1', isHost: true, hostCommissionPercent: 60 });
  await store.submitAgeVerification({ uid: 'host_1', displayName: 'host', email: 'h@e.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'host_1', decision: 'APPROVED' });
  for (let i = 0; i < 12; i += 1) {
    await store.sendGiftAtomic({ senderUid: 'fan_1', recipientUid: 'host_1', giftId: 'gift_rocket', idempotencyKey: `g${i}` });
  }
  const created = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 2000, ...BANK });
  const requestId = created.request.id;
  if (approveFirst) {
    now += 25 * 60 * 60 * 1000;
    await store.reviewPayoutRequest({ reviewerUid: 'admin_b', requestId, decision: 'APPROVED' });
  }
  const earningsBefore = (await store.getWalletSummary('host_1')).wallet.hostEarningsCoins;
  const taken = store._takeFromReservedPayoutSync({ uid: 'host_1', shortfall: 120, messageId: 'm1', buyerUid: 'fan_1' });
  const statusAfterClawback = taken.request?.status;
  const afterClawback = (await store.getWalletSummary('host_1')).wallet;
  await store.reviewPayoutRequest({ reviewerUid: 'admin_b', requestId, decision: 'REJECTED' });
  const afterReject = (await store.getWalletSummary('host_1')).wallet;
  const refundRows = store.ledger.filter((e) => e.entryType === 'WITHDRAWAL_REFUND' && e.referenceId === requestId);
  return { taken, statusAfterClawback, earningsBefore, afterClawback, afterReject, refundRows };
}

test('a rejection after a clawback restores what the request holds, not the split it was created with', async () => {
  const { taken, earningsBefore, afterClawback, afterReject, refundRows } = await memoryCase();
  assert.equal(taken.taken, 120);
  assert.equal(afterClawback.reservedPayoutCoins, 1880);
  assert.equal(afterClawback.hostEarningsCoins, earningsBefore);
  // Earnings as they stood while the request waited, plus the 1880 the request still held.
  // Restoring the original 2000 leaves the host with 120 more, which is what the platform paid the
  // buyer: the refund would be paid twice.
  assert.equal(afterReject.hostEarningsCoins, afterClawback.hostEarningsCoins + 1880);
  assert.equal(afterReject.hostEarningsWithdrawableCoins, afterClawback.hostEarningsWithdrawableCoins + 1880);
  assert.equal(afterReject.reservedPayoutCoins, 0);
  assert.equal(refundRows.length, 1);
  assert.equal(refundRows[0].delta, 1880);
});

test('the same holds when the clawback hits an approved request and it goes back to review', async () => {
  const { taken, statusAfterClawback, afterClawback, afterReject } = await memoryCase({ approveFirst: true });
  assert.equal(taken.taken, 120);
  assert.equal(statusAfterClawback, 'PENDING_REVIEW');
  assert.equal(afterClawback.reservedPayoutCoins, 1880);
  assert.equal(afterReject.hostEarningsCoins, afterClawback.hostEarningsCoins + 1880);
  assert.equal(afterReject.reservedPayoutCoins, 0);
});

test('the Postgres reject restores what the request holds, not the split it was created with', async () => {
  const walletUpdates = [];
  const requestRow = {
    id: 'r1', uid: 'host_pg', amount_coins: 1880, from_sub_agents_coins: 0, from_host_coins: 2000,
    usd_equivalent_cents: 1880, status: 'PENDING_REVIEW', reviewer_uid: null, reviewer_note: null,
    payment_reference: null, iban_masked: 'SA44****1234', iban_or_account: 'enc', display_name: 'host',
    earliest_review_at: new Date(0).toISOString(), created_at: new Date(0).toISOString(), reviewed_at: null,
    payout_method: 'BANK_TRANSFER', bank_account_holder: 'holder', bank_name: 'bank', refund_adjustments: []
  };
  const walletRow = {
    uid: 'host_pg', points_balance: 0, free_coins_remaining: 0, debt_coins: 0, total_accumulated_points: 0,
    reserved_payout_coins: 1880, host_earnings_coins: 1888, host_earnings_withdrawable_coins: 1888,
    sub_agents_earnings_coins: 0, sub_agents_earnings_withdrawable_coins: 0
  };
  const client = {
    release() {},
    async query(q, params = []) {
      const sql = String(q).trim();
      if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(sql)) return { rowCount: 0, rows: [] };
      if (sql.startsWith('SELECT p.*, u.display_name FROM payout_requests p LEFT JOIN users u ON u.uid = p.uid WHERE p.id = $1')) return { rowCount: 1, rows: [{ ...requestRow }] };
      if (sql.startsWith('SELECT deleted_at FROM users')) return { rowCount: 1, rows: [{ deleted_at: null }] };
      if (sql.startsWith('SELECT debt_coins FROM wallet_accounts')) return { rowCount: 1, rows: [{ debt_coins: 0 }] };
      if (sql.startsWith('SELECT * FROM wallet_accounts')) return { rowCount: 1, rows: [{ ...walletRow }] };
      if (sql.startsWith('UPDATE wallet_accounts')) {
        walletUpdates.push(params);
        return { rowCount: 1, rows: [{ ...walletRow, reserved_payout_coins: 0, host_earnings_coins: 1888 + Number(params[2] || 0) }] };
      }
      if (sql.startsWith('INSERT INTO ledger_entries')) return { rowCount: 1, rows: [] };
      if (sql.startsWith('UPDATE payout_requests SET status=$1')) return { rowCount: 1, rows: [{ ...requestRow, status: params[0] }] };
      if (sql.startsWith('INSERT INTO audit_logs')) return { rowCount: 1, rows: [] };
      if (/pg_advisory_xact_lock/.test(sql)) return { rowCount: 1, rows: [{}] }; // the admin guards' lock: a single-connection fake has nothing to serialize against
      throw new Error(`unhandled SQL: ${sql}`);
    }
  };
  const store = new PostgresLedgerStore({
    pool: { query: (q, p) => client.query(q, p), connect: async () => client },
    env: { PAYOUT_SETTLEMENT_HOLD_HOURS: '0', BANK_ENCRYPTION_KEY: 'k'.repeat(32) }
  });
  await store.reviewPayoutRequest({ reviewerUid: 'admin_b', requestId: 'r1', decision: 'REJECTED' });
  assert.equal(walletUpdates.length, 1);
  const [reservedDeduct, toSubAgents, toHost, uid] = walletUpdates[0];
  assert.equal(reservedDeduct, 1880);
  assert.equal(toSubAgents, 0);
  assert.equal(toHost, 1880, 'the host part is what the request still holds, not from_host_coins (2000)');
  assert.equal(uid, 'host_pg');
});

const totalCoins = (store) => {
  let sum = 0;
  for (const w of store.wallets.values()) {
    sum += (w.pointsBalance || 0) + (w.heldCoins || 0) + (w.hostEarningsCoins || 0) +
      (w.subAgentsEarningsCoins || 0) + (w.reservedPayoutCoins || 0) + (w.platformRevenueCoins || 0);
  }
  return sum;
};

async function conservationRun({ clawback, amountCoins = 2000, shortfall = 120 }) {
  let now = 1_750_000_000_000;
  const store = new MemoryLedgerStore({
    nowProvider: () => now,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), PAYOUT_SETTLEMENT_HOLD_HOURS: '0', FIRST_PURCHASE_BONUS_PERCENT: '0' }
  });
  for (const uid of ['fan_1', 'host_1']) {
    await store.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
    await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
  }
  await store.creditPlayPurchase({ uid: 'fan_1', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 50000, priceUsd: 200, purchaseToken: 'pt_conservation' });
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'host_1', isHost: true, hostCommissionPercent: 60 });
  for (let i = 0; i < 12; i += 1) {
    await store.sendGiftAtomic({ senderUid: 'fan_1', recipientUid: 'host_1', giftId: 'gift_rocket', idempotencyKey: `g${i}` });
  }
  const created = await store.createPayoutRequest({ uid: 'host_1', amountCoins, ...BANK });
  const requestId = created.request.id;
  if (clawback) store._takeFromReservedPayoutSync({ uid: 'host_1', shortfall, messageId: 'm1', buyerUid: 'fan_1' });
  const before = totalCoins(store);
  const requestBefore = store.payoutRequests.get(requestId).status;
  // A clawback that drops the request under the minimum closes it on the spot, so there is nothing
  // left for the reviewer to reject.
  if (requestBefore === 'PENDING_REVIEW' || requestBefore === 'APPROVED') {
    await store.reviewPayoutRequest({ reviewerUid: 'admin_b', requestId, decision: 'REJECTED' });
  }
  const after = totalCoins(store);
  return { before, after, delta: after - before, requestId, requestBefore, status: store.payoutRequests.get(requestId).status, store };
}

test('a rejection creates no coins, whether or not a clawback reduced the request', async () => {
  for (const clawback of [false, true]) {
    const { before, after, delta } = await conservationRun({ clawback });
    assert.equal(delta, 0, `clawback ${clawback ? 'yes' : 'no'}: total went ${before} -> ${after}`);
  }
});

test('an auto-reject below the minimum writes the ledger row instead of a vanishing reservation', async () => {
  // 600 held, a 150 clawback leaves 450, under the 500 minimum, so the clawback itself closes it.
  const run = await conservationRun({ clawback: true, amountCoins: 600, shortfall: 150 });
  assert.equal(run.status, 'REJECTED');
  assert.equal(run.delta, 0, 'the automatic close creates no coins either');
  const rows = run.store.ledger.filter((e) => e.entryType === 'WITHDRAWAL_REFUND' && e.referenceId === run.requestId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].delta, 450);
  assert.equal(rows[0].idempotencyKey, `payout_minreject_host_${run.requestId}`);
  const wallet = (await run.store.getWalletSummary('host_1')).wallet;
  assert.equal(wallet.reservedPayoutCoins, 0);
});

test('an auto-reject whose wallet UPDATE matches nothing refuses instead of crashing in the mapper', async () => {
  const requestRow = {
    id: 'r_min', uid: 'host_pg', amount_coins: 600, from_sub_agents_coins: 0, from_host_coins: 600,
    usd_equivalent_cents: 600, status: 'PENDING_REVIEW', reviewer_uid: null, reviewer_note: null,
    payment_reference: null, iban_masked: 'SA44****1234', iban_or_account: 'enc', display_name: 'host',
    earliest_review_at: new Date(0).toISOString(), created_at: new Date(0).toISOString(), reviewed_at: null,
    payout_method: 'BANK_TRANSFER', bank_account_holder: 'holder', bank_name: 'bank', refund_adjustments: []
  };
  const statements = [];
  const client = {
    release() {},
    async query(q, params = []) {
      const sql = String(q).trim();
      statements.push(sql.split('\n')[0].trim());
      if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(sql)) return { rowCount: 0, rows: [] };
      if (sql.startsWith('SELECT * FROM payout_requests WHERE uid = $1')) return { rowCount: 1, rows: [{ ...requestRow }] };
      if (sql.startsWith('SELECT reserved_payout_coins FROM wallet_accounts')) return { rowCount: 1, rows: [{ reserved_payout_coins: 600 }] };
      if (sql.startsWith('UPDATE wallet_accounts')) return { rowCount: 0, rows: [] };
      if (/pg_advisory_xact_lock/.test(sql)) return { rowCount: 1, rows: [{}] }; // the admin guards' lock: a single-connection fake has nothing to serialize against
      throw new Error(`unhandled SQL: ${sql}`);
    }
  };
  const store = new PostgresLedgerStore({
    pool: { query: (q, p) => client.query(q, p), connect: async () => client },
    env: { PAYOUT_SETTLEMENT_HOLD_HOURS: '0', BANK_ENCRYPTION_KEY: 'k'.repeat(32) }
  });
  await assert.rejects(
    () => store._takeFromReservedPayoutTx(client, { uid: 'host_pg', shortfall: 150, messageId: 'm1', buyerUid: 'fan_1' }),
    (err) => err.code === 'WALLET_NOT_FOUND' && err.statusCode === 404
  );
  // Nothing is written for a request whose restore could not land.
  assert.equal(statements.some((s) => s.startsWith('INSERT INTO ledger_entries')), false);
  assert.equal(statements.some((s) => s.startsWith('UPDATE payout_requests SET status=$1')), false);
});
