// A host withdraws their own payout request before the money leaves. An approved request that has
// not been paid yet is still their money: the approval decides it may be paid, not that it will be.
// The restore is the rejection restore, capped at what the request still holds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, PostgresLedgerStore } from '../src/ledgerStore.js';
import { createCallServer } from '../src/server.js';
import { createStrictMoneyRateLimiters, STRICT_MONEY_ROUTE_LIMITS } from '../src/hardening.js';

process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const BANK = { bankAccountHolder: 'holder', bankName: 'bank', ibanOrAccount: 'SA4420000001234567891234' };

async function storeWithHosts(nowRef = { value: 1_750_000_000_000 }) {
  const store = new MemoryLedgerStore({
    nowProvider: () => nowRef.value,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), PAYOUT_SETTLEMENT_HOLD_HOURS: '0', FIRST_PURCHASE_BONUS_PERCENT: '0' }
  });
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'fan_1', isHost: false });
  await store.submitAgeVerification({ uid: 'fan_1', displayName: 'fan', email: 'f@e.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'fan_1', decision: 'APPROVED' });
  await store.creditPlayPurchase({ uid: 'fan_1', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 50000, priceUsd: 200, purchaseToken: 'pt_cancel' });
  for (const uid of ['host_1', 'host_2']) {
    await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: uid, isHost: true, hostCommissionPercent: 60 });
    await store.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
    await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
    for (let i = 0; i < 12; i += 1) {
      await store.sendGiftAtomic({ senderUid: 'fan_1', recipientUid: uid, giftId: 'gift_rocket', idempotencyKey: `gift_${uid}_${i}` });
    }
  }
  return store;
}

test('a host cancels their own request and the reservation goes back to the buckets it came from', async () => {
  const store = await storeWithHosts();
  const before = (await store.getWalletSummary('host_1')).wallet;
  const created = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, ...BANK });
  const requestId = created.request.id;
  const held = (await store.getWalletSummary('host_1')).wallet;
  assert.equal(held.reservedPayoutCoins, 500);

  const totalBefore = totalCoins(store);
  const out = await store.cancelPayoutRequest({ uid: 'host_1', requestId });
  assert.equal(out.request.status, 'CANCELLED');
  assert.ok(out.request.cancelledAtMs > 0);
  assert.equal(totalCoins(store), totalBefore, 'the cancel moved coins back, it did not create any');
  assert.equal(out.wallet.reservedPayoutCoins, 0);
  assert.equal(out.wallet.hostEarningsCoins, before.hostEarningsCoins);
  assert.equal(out.wallet.hostEarningsWithdrawableCoins, before.hostEarningsWithdrawableCoins);
  const rows = store.ledger.filter((e) => e.referenceId === requestId && e.entryType === 'WITHDRAWAL_REFUND');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].delta, 500);
  assert.equal(rows[0].idempotencyKey, `payout_cancel_host_${requestId}`);
});

test('a host cancels an approved request that has not been paid', async () => {
  const nowRef = { value: 1_750_000_000_000 };
  const store = await storeWithHosts(nowRef);
  const created = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, ...BANK });
  const requestId = created.request.id;
  nowRef.value += 25 * 60 * 60 * 1000;
  await store.reviewPayoutRequest({ reviewerUid: 'admin_c', requestId, decision: 'APPROVED' });

  const out = await store.cancelPayoutRequest({ uid: 'host_1', requestId });
  assert.equal(out.request.status, 'CANCELLED');
  assert.equal(out.wallet.reservedPayoutCoins, 0);
  // And the freed slot lets the host file again.
  const again = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, ...BANK });
  assert.equal(again.request.status, 'PENDING_REVIEW');
});

test('one host cannot cancel another host\'s request, and a paid one cannot be cancelled at all', async () => {
  const nowRef = { value: 1_750_000_000_000 };
  const store = await storeWithHosts(nowRef);
  const created = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, ...BANK });
  const requestId = created.request.id;

  const hostBefore = (await store.getWalletSummary('host_1')).wallet;
  await assert.rejects(
    () => store.cancelPayoutRequest({ uid: 'host_2', requestId }),
    (err) => err.code === 'PAYOUT_NOT_FOUND' && err.statusCode === 404
  );
  const hostAfter = (await store.getWalletSummary('host_1')).wallet;
  assert.equal(hostAfter.reservedPayoutCoins, hostBefore.reservedPayoutCoins, 'the owner\'s wallet did not move');
  assert.equal(hostAfter.hostEarningsCoins, hostBefore.hostEarningsCoins);
  assert.equal((await store.getWalletSummary('host_2')).wallet.reservedPayoutCoins, 0);
  assert.equal(store.payoutRequests.get(requestId).status, 'PENDING_REVIEW');

  nowRef.value += 25 * 60 * 60 * 1000;
  await store.reviewPayoutRequest({ reviewerUid: 'admin_c', requestId, decision: 'APPROVED' });
  await store.reviewPayoutRequest({ reviewerUid: 'admin_b', requestId, decision: 'PAID', paymentReference: 'BANK-REF-1' });
  await assert.rejects(
    () => store.cancelPayoutRequest({ uid: 'host_1', requestId }),
    (err) => err.code === 'PAYOUT_ALREADY_FINALIZED' && err.statusCode === 409
  );
});

test('a cancel after a refund clawback restores only what the request still holds', async () => {
  const store = await storeWithHosts();
  const created = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 2000, ...BANK });
  const requestId = created.request.id;
  const taken = store._takeFromReservedPayoutSync({ uid: 'host_1', shortfall: 120, messageId: 'm1', buyerUid: 'fan_1' });
  assert.equal(taken.taken, 120);
  assert.equal(taken.request.status, 'PENDING_REVIEW');
  const afterClawback = (await store.getWalletSummary('host_1')).wallet;
  assert.equal(afterClawback.reservedPayoutCoins, 1880);

  const out = await store.cancelPayoutRequest({ uid: 'host_1', requestId });
  assert.equal(out.request.status, 'CANCELLED');
  assert.equal(out.wallet.hostEarningsCoins, afterClawback.hostEarningsCoins + 1880);
  assert.equal(out.wallet.reservedPayoutCoins, 0);
});

test('the route cancels the caller\'s own request and refuses a request id that is not theirs', async () => {
  const store = await storeWithHosts();
  const created = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, ...BANK });
  const other = await store.createPayoutRequest({ uid: 'host_2', amountCoins: 500, ...BANK });
  const env = {
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    ANDROID_PACKAGE_NAME: 'com.aistudio.ayer.live',
    ADMIN_UIDS: 'admin_a',
    PAYOUTS_ENABLED: 'true'
  };
  const { server } = createCallServer({
    env,
    ledger: store,
    tokenVerifier: async (token) => (token.startsWith('u:')
      ? { uid: token.slice(2), name: token.slice(2), email: `${token.slice(2)}@e.com`, isAdmin: token === 'u:admin_a' }
      : null)
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (uid, body) => fetch(`${base}/api/payouts/cancel`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer u:${uid}` },
    body: JSON.stringify(body)
  }).then(async (r) => ({ status: r.status, json: await r.json() }));
  try {
    const foreign = await call('host_2', { requestId: created.request.id });
    assert.equal(foreign.status, 404);
    assert.equal(foreign.json.error, 'PAYOUT_NOT_FOUND');

    const own = await call('host_1', { requestId: created.request.id });
    assert.equal(own.status, 200);
    assert.equal(own.json.request.status, 'CANCELLED');

    const missing = await call('host_1', {});
    assert.equal(missing.status, 400);
    assert.equal(store.payoutRequests.get(other.request.id).status, 'PENDING_REVIEW');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('the Postgres twin restores the held amount and stamps cancelled_at', async () => {
  const walletUpdates = [];
  const requestUpdates = [];
  const requestRow = {
    id: 'r1', uid: 'host_pg', amount_coins: 380, from_sub_agents_coins: 0, from_host_coins: 500,
    usd_equivalent_cents: 380, status: 'PENDING_REVIEW', reviewer_uid: null, reviewer_note: null,
    payment_reference: null, iban_masked: 'SA44****1234', iban_or_account: 'enc', display_name: 'host',
    earliest_review_at: new Date(0).toISOString(), created_at: new Date(0).toISOString(),
    reviewed_at: null, cancelled_at: null, payout_method: 'BANK_TRANSFER',
    bank_account_holder: 'holder', bank_name: 'bank', refund_adjustments: []
  };
  const walletRow = {
    uid: 'host_pg', points_balance: 0, free_coins_remaining: 0, debt_coins: 0, total_accumulated_points: 0,
    reserved_payout_coins: 380, host_earnings_coins: 1000, host_earnings_withdrawable_coins: 1000,
    sub_agents_earnings_coins: 0, sub_agents_earnings_withdrawable_coins: 0
  };
  const client = {
    release() {},
    async query(q, params = []) {
      const sql = String(q).trim();
      if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(sql)) return { rowCount: 0, rows: [] };
      if (sql.startsWith('SELECT p.*, u.display_name FROM payout_requests p LEFT JOIN users u ON u.uid = p.uid WHERE p.id = $1 AND p.uid = $2')) {
        return params[1] === 'host_pg' ? { rowCount: 1, rows: [{ ...requestRow }] } : { rowCount: 0, rows: [] };
      }
      if (sql.startsWith('SELECT reserved_payout_coins FROM wallet_accounts')) {
        return { rowCount: 1, rows: [{ reserved_payout_coins: walletRow.reserved_payout_coins }] };
      }
      if (sql.startsWith('UPDATE wallet_accounts')) {
        walletUpdates.push(params);
        return { rowCount: 1, rows: [{ ...walletRow, reserved_payout_coins: 0, host_earnings_coins: 1000 + Number(params[2] || 0) }] };
      }
      if (sql.startsWith('INSERT INTO ledger_entries')) return { rowCount: 1, rows: [] };
      if (sql.startsWith("UPDATE payout_requests SET status = 'CANCELLED'")) {
        requestUpdates.push(params);
        return { rowCount: 1, rows: [{ ...requestRow, status: 'CANCELLED', cancelled_at: new Date().toISOString() }] };
      }
      if (sql.startsWith('INSERT INTO audit_logs')) return { rowCount: 1, rows: [] };
      if (/pg_advisory_xact_lock/.test(sql)) return { rowCount: 1, rows: [{}] }; // the admin guards' lock: a single-connection fake has nothing to serialize against
      throw new Error(`unhandled SQL: ${sql}`);
    }
  };
  const store = new PostgresLedgerStore({
    pool: { query: (q, p) => client.query(q, p), connect: async () => client },
    env: { PAYOUT_SETTLEMENT_HOLD_HOURS: '0', BANK_ENCRYPTION_KEY: 'k'.repeat(32) }
  });

  await assert.rejects(
    () => store.cancelPayoutRequest({ uid: 'someone_else', requestId: 'r1' }),
    (err) => err.code === 'PAYOUT_NOT_FOUND'
  );
  const out = await store.cancelPayoutRequest({ uid: 'host_pg', requestId: 'r1' });
  assert.equal(out.request.status, 'CANCELLED');
  assert.ok(out.request.cancelledAtMs > 0);
  assert.deepEqual(walletUpdates[0], [380, 0, 380, 'host_pg']);
  assert.deepEqual(requestUpdates[0], ['r1']);
});

test('a cancel leaves an audit row naming the host and the amount', async () => {
  const store = await storeWithHosts();
  const created = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, ...BANK });
  const requestId = created.request.id;
  await store.cancelPayoutRequest({ uid: 'host_1', requestId });
  const row = store.auditLogs.find((a) => a.action === 'PAYOUT_CANCELLED' && a.targetId === requestId);
  assert.ok(row, 'the cancel is in the audit log');
  assert.equal(row.actorUid, 'host_1');
  assert.equal(row.details.amountCoins, 500);
  assert.ok(row.details.uid === 'host_1');
});

test('the cancel route has its own strict budget: the eleventh call in an hour is refused', async () => {
  const route = '/api/payouts/cancel';
  const entry = STRICT_MONEY_ROUTE_LIMITS[route];
  assert.ok(entry, 'the route is in the strict money tier');
  assert.equal(entry.limit, 10);
  const limiter = createStrictMoneyRateLimiters({});
  for (let i = 0; i < entry.limit; i += 1) assert.equal(limiter.check('host_1', route).allowed, true);
  const blocked = limiter.check('host_1', route);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec > 0);
  assert.equal(limiter.check('host_2', route).allowed, true, 'another host has their own budget');

  // And on the wire: the same request cancelled once, then refused, still counts until the limit.
  const store = await storeWithHosts();
  const created = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, ...BANK });
  const { server } = createCallServer({
    env: {
      LIVEKIT_URL: 'wss://livekit.test.invalid',
      LIVEKIT_API_KEY: 'lk_key',
      LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
      ANDROID_PACKAGE_NAME: 'com.aistudio.ayer.live',
      PAYOUTS_ENABLED: 'true',
      RATE_LIMIT_PER_MINUTE: '1000',
      MONEY_RATE_LIMIT_PER_MINUTE: '1000'
    },
    ledger: store,
    tokenVerifier: async (token) => (token === 'u:host_1'
      ? { uid: 'host_1', name: 'host_1', email: 'h@e.com' }
      : null)
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const hit = () => fetch(`${base}/api/payouts/cancel`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer u:host_1' },
    body: JSON.stringify({ requestId: created.request.id })
  });
  try {
    let last;
    for (let i = 0; i < entry.limit; i += 1) last = await hit();
    assert.notEqual(last.status, 429);
    const over = await hit();
    assert.equal(over.status, 429);
    assert.ok(Number(over.headers.get('retry-after')) > 0);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('a missing wallet is a plain refusal, not a crash in the mapper', async () => {
  const client = {
    release() {},
    async query(q, params = []) {
      const sql = String(q).trim();
      if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(sql)) return { rowCount: 0, rows: [] };
      if (sql.startsWith('SELECT p.*, u.display_name FROM payout_requests p LEFT JOIN users u ON u.uid = p.uid WHERE p.id = $1 AND p.uid = $2')) {
        return { rowCount: 1, rows: [{ id: 'r1', uid: 'host_pg', amount_coins: 380, from_sub_agents_coins: 0, from_host_coins: 500, status: 'PENDING_REVIEW', earliest_review_at: new Date(0).toISOString() }] };
      }
      if (sql.startsWith('SELECT reserved_payout_coins FROM wallet_accounts')) return { rowCount: 1, rows: [{ reserved_payout_coins: 380 }] };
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
    () => store.cancelPayoutRequest({ uid: 'host_pg', requestId: 'r1' }),
    (err) => err.code === 'WALLET_NOT_FOUND' && err.statusCode === 404
  );
});

const totalCoins = (store) => {
  let sum = 0;
  for (const w of store.wallets.values()) {
    sum += (w.pointsBalance || 0) + (w.heldCoins || 0) + (w.hostEarningsCoins || 0) +
      (w.subAgentsEarningsCoins || 0) + (w.reservedPayoutCoins || 0) + (w.platformRevenueCoins || 0);
  }
  return sum;
};

test('a reservation short of the request restores only what the wallet holds, not what the request asks', async () => {
  const store = await storeWithHosts();
  const created = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, ...BANK });
  const requestId = created.request.id;
  // No reachable state leaves a wallet reserved short of its active request; this is the floor under
  // a corrupted one. Crediting the request's 500 while the debit only finds 300 would mint 200 coins.
  const wallet = store._ensureUserSync({ uid: 'host_1' }).wallet;
  wallet.reservedPayoutCoins = 300;
  const before = { earnings: wallet.hostEarningsCoins, total: totalCoins(store) };

  const out = await store.cancelPayoutRequest({ uid: 'host_1', requestId });
  assert.equal(out.wallet.reservedPayoutCoins, 0);
  assert.equal(out.wallet.hostEarningsCoins, before.earnings + 300, 'only the 300 that were reserved came back');
  const rows = store.ledger.filter((e) => e.referenceId === requestId && e.entryType === 'WITHDRAWAL_REFUND');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].delta, 300, 'the row carries the restored amount, not the request figure');
  assert.equal(totalCoins(store), before.total, 'the cancel created no coins');
});

test('a second cancel is refused and restores nothing', async () => {
  const store = await storeWithHosts();
  const created = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, ...BANK });
  const requestId = created.request.id;
  await store.cancelPayoutRequest({ uid: 'host_1', requestId });
  const after = (await store.getWalletSummary('host_1')).wallet;
  const total = totalCoins(store);
  const rowsAfter = store.ledger.filter((e) => e.referenceId === requestId).length;

  await assert.rejects(
    () => store.cancelPayoutRequest({ uid: 'host_1', requestId }),
    (err) => err.code === 'PAYOUT_ALREADY_FINALIZED' && err.statusCode === 409
  );
  const again = (await store.getWalletSummary('host_1')).wallet;
  assert.equal(again.hostEarningsCoins, after.hostEarningsCoins);
  assert.equal(again.reservedPayoutCoins, 0);
  assert.equal(totalCoins(store), total);
  assert.equal(store.ledger.filter((e) => e.referenceId === requestId).length, rowsAfter, 'the second cancel wrote no row');
});

test('an approved request keeps the review it had when the host cancels it', async () => {
  const nowRef = { value: 1_750_000_000_000 };
  const store = await storeWithHosts(nowRef);
  const created = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, ...BANK });
  const requestId = created.request.id;
  nowRef.value += 25 * 60 * 60 * 1000;
  await store.reviewPayoutRequest({ reviewerUid: 'admin_c', requestId, decision: 'APPROVED' });
  const reviewedAt = store.payoutRequests.get(requestId).reviewedAtMs;
  assert.ok(reviewedAt > 0);

  const out = await store.cancelPayoutRequest({ uid: 'host_1', requestId });
  assert.equal(out.request.status, 'CANCELLED');
  // reviewed_at is null only for a request that was never reviewed. An approval did happen here and
  // the record keeps it; cancelled_at is what says it was withdrawn.
  assert.equal(store.payoutRequests.get(requestId).reviewedAtMs, reviewedAt);
  assert.ok(out.request.cancelledAtMs > 0);
});

test('the Postgres twin caps the restore at the reservation, not the request amount', async () => {
  const walletUpdates = [];
  const requestRow = {
    id: 'r_short', uid: 'host_pg', amount_coins: 380, from_sub_agents_coins: 0, from_host_coins: 500,
    usd_equivalent_cents: 380, status: 'PENDING_REVIEW', reviewer_uid: null, reviewer_note: null,
    payment_reference: null, iban_masked: 'SA44****1234', iban_or_account: 'enc', display_name: 'host',
    earliest_review_at: new Date(0).toISOString(), created_at: new Date(0).toISOString(),
    reviewed_at: null, cancelled_at: null, payout_method: 'BANK_TRANSFER',
    bank_account_holder: 'holder', bank_name: 'bank', refund_adjustments: []
  };
  const walletRow = {
    uid: 'host_pg', points_balance: 0, free_coins_remaining: 0, debt_coins: 0, total_accumulated_points: 0,
    reserved_payout_coins: 300, host_earnings_coins: 1000, host_earnings_withdrawable_coins: 1000,
    sub_agents_earnings_coins: 0, sub_agents_earnings_withdrawable_coins: 0
  };
  const client = {
    release() {},
    async query(q, params = []) {
      const sql = String(q).trim();
      if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(sql)) return { rowCount: 0, rows: [] };
      if (sql.startsWith('SELECT p.*, u.display_name FROM payout_requests p LEFT JOIN users u ON u.uid = p.uid WHERE p.id = $1 AND p.uid = $2')) return { rowCount: 1, rows: [{ ...requestRow }] };
      if (sql.startsWith('SELECT reserved_payout_coins FROM wallet_accounts')) return { rowCount: 1, rows: [{ reserved_payout_coins: 300 }] };
      if (sql.startsWith('UPDATE wallet_accounts')) {
        walletUpdates.push(params);
        return { rowCount: 1, rows: [{ ...walletRow, reserved_payout_coins: 0, host_earnings_coins: 1300 }] };
      }
      if (sql.startsWith('INSERT INTO ledger_entries')) return { rowCount: 1, rows: [] };
      if (sql.startsWith("UPDATE payout_requests SET status = 'CANCELLED'")) return { rowCount: 1, rows: [{ ...requestRow, status: 'CANCELLED' }] };
      if (sql.startsWith('INSERT INTO audit_logs')) return { rowCount: 1, rows: [] };
      if (/pg_advisory_xact_lock/.test(sql)) return { rowCount: 1, rows: [{}] }; // the admin guards' lock: a single-connection fake has nothing to serialize against
      throw new Error(`unhandled SQL: ${sql}`);
    }
  };
  const store = new PostgresLedgerStore({
    pool: { query: (q, p) => client.query(q, p), connect: async () => client },
    env: { PAYOUT_SETTLEMENT_HOLD_HOURS: '0', BANK_ENCRYPTION_KEY: 'k'.repeat(32) }
  });
  await store.cancelPayoutRequest({ uid: 'host_pg', requestId: 'r_short' });
  assert.deepEqual(walletUpdates[0], [300, 0, 300, 'host_pg'], 'debit and credit are the 300 that were reserved');
});
