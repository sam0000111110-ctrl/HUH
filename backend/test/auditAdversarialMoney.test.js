// Adversarial money tests against a REAL PostgreSQL server (not the in-memory shim).
// Runs only when AUDIT_PG_URL or DATABASE_URL is set, so plain `npm test` stays green without a DB.
// Local run: start a Postgres, then `AUDIT_PG_URL=postgresql://... node --test test/auditAdversarialMoney.test.js`
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';
process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLedgerStore, COINS_PER_USD } from '../src/ledgerStore.js';

const URL = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL ? false : 'no Postgres configured (set AUDIT_PG_URL)';

const env = { ...process.env, DATABASE_URL: URL, FIRST_PURCHASE_BONUS_PERCENT: '0', RANK_GIFT_DISCOUNT_ENABLED: 'false', PAYOUT_SETTLEMENT_HOLD_HOURS: '0' };
const iso = () => Date.now();
let seq = 0;
const uid = (p) => `${p}_${process.pid}_${Date.now().toString(36)}_${++seq}`;

async function makeStore() {
  return createLedgerStore(env);
}
async function adult(store, u) {
  await store.ensureUser({ uid: u, displayName: u });
  await store.submitAgeVerification({ uid: u, displayName: u, dob: '1990-01-01', acceptedTermsAt: iso(), acceptedPrivacyAt: iso() });
  await store.reviewAgeVerification({ reviewerUid: 'audit_admin', targetUid: u, decision: 'APPROVED' });
  return u;
}
async function withCoins(store, u, coins) {
  await adult(store, u);
  await store.creditPlayPurchase({
    uid: u, packageId: 'com.ayer.pkg', productId: 'coins_pack', coinsCredited: coins,
    priceUsd: coins / COINS_PER_USD, purchaseToken: `tok_${u}`, orderId: `ord_${u}`, purchaseState: 1, acknowledged: true
  });
  return u;
}
const bal = async (store, u) => (await store.getWalletSummary(u)).wallet.pointsBalance;

test('parallel spends never overdraw and every attempt is accounted for', { skip }, async () => {
  const store = await makeStore();
  const u = await withCoins(store, uid('spend'), 100);
  const results = await Promise.allSettled(Array.from({ length: 25 }, (_, i) =>
    store.spendCoins({ uid: u, amount: 10, entryType: 'MATCH_SPEND', description: 'audit', idempotencyKey: `sp_${u}_${i}` })));
  const ok = results.filter((r) => r.status === 'fulfilled').length;
  const rejected = results.filter((r) => r.status === 'rejected');
  const codes = [...new Set(rejected.map((r) => r.reason?.code))];
  assert.equal(await bal(store, u), 0, 'balance must land on exactly zero');
  assert.equal(ok, 10, `exactly 10 spends should fit in 100 coins, got ${ok}`);
  assert.deepEqual(codes, ['INSUFFICIENT_COINS'], `rejections must be clean business errors, got ${codes}`);
});

test('idempotency replay: the same key charged in parallel debits once and never returns an error', { skip }, async () => {
  const store = await makeStore();
  const u = await withCoins(store, uid('idem'), 100);
  const key = `dup_${u}`;
  const results = await Promise.allSettled(Array.from({ length: 10 }, () =>
    store.spendCoins({ uid: u, amount: 10, entryType: 'MATCH_SPEND', description: 'audit', idempotencyKey: key })));
  assert.equal(await bal(store, u), 90, 'exactly one debit must land');
  const raw = results.filter((r) => r.status === 'rejected');
  assert.equal(raw.length, 0, `no caller may see an error on a retry: ${raw.map((r) => r.reason?.code || r.reason?.message).join(',')}`);
  const ok = results.map((r) => r.value);
  assert.equal(ok.filter((v) => v.duplicate === false).length, 1, 'exactly one real debit');
  assert.equal(ok.filter((v) => v.duplicate === true).length, 9, 'the other nine get the original result');
});

test('purchase token replay: same user parallel, other user rejected', { skip }, async () => {
  const store = await makeStore();
  const u = await adult(store, uid('iap'));
  const tok = `tok_par_${u}`;
  const payload = { uid: u, packageId: 'com.ayer.pkg', productId: 'coins_pack', coinsCredited: 250, priceUsd: 1, purchaseToken: tok, purchaseState: 1, acknowledged: true };
  const rs = await Promise.allSettled(Array.from({ length: 8 }, () => store.creditPlayPurchase(payload)));
  assert.equal(await bal(store, u), 250, 'one token credits exactly once');
  assert.ok(rs.some((r) => r.status === 'fulfilled'));
  const other = await adult(store, uid('iap2'));
  await assert.rejects(store.creditPlayPurchase({ ...payload, uid: other }), (e) => e.code === 'DUPLICATE_PURCHASE_TOKEN_OTHER_USER');
  assert.equal(await bal(store, other), 0);
});

test('tampered amounts are refused', { skip }, async () => {
  const store = await makeStore();
  const u = await withCoins(store, uid('tamper'), 100);
  for (const amount of [10.5, -10, 0, NaN, 1e15, null, 'abc']) {
    await assert.rejects(
      store.spendCoins({ uid: u, amount, entryType: 'MATCH_SPEND', description: 'x', idempotencyKey: `t_${u}_${String(amount)}` }),
      (e) => e.code === 'INVALID_AMOUNT' || e.code === 'INSUFFICIENT_COINS',
      `amount ${String(amount)} must be refused`);
  }
  assert.equal(await bal(store, u), 100);
});

test('parallel gifts: affordability holds, ledger stays zero-sum', { skip }, async () => {
  const store = await makeStore();
  const s = await withCoins(store, uid('gs'), 50);
  const r = await adult(store, uid('gr'));
  const rs = await Promise.allSettled(Array.from({ length: 20 }, (_, i) =>
    store.sendGiftAtomic({ senderUid: s, recipientUid: r, giftId: 'gift_rose', coinsCost: 5, idempotencyKey: `g_${s}_${i}` })));
  const ok = rs.filter((x) => x.status === 'fulfilled');
  const bad = rs.filter((x) => x.status === 'rejected').map((x) => x.reason?.code || x.reason?.name);
  const sb = await bal(store, s);
  assert.ok(sb >= 0, 'sender balance never negative');
  assert.equal(ok.length, 10, `10 gifts of 5 coins fit in 50; got ${ok.length}; rejections: ${[...new Set(bad)].join(',')}`);
  assert.deepEqual([...new Set(bad)], ['INSUFFICIENT_COINS'], `gift rejections must be clean errors, got ${[...new Set(bad)].join(',')}`);
  const q = await store.pool.query(
    `SELECT COALESCE(SUM(delta),0)::bigint AS net FROM ledger_entries WHERE idempotency_key LIKE $1`, [`g_${s}_%`]);
  assert.equal(Number(q.rows[0].net), 0, 'a gift moves coins between sender, recipient and the platform; it must not create or destroy them');
});

test('simultaneous A->B and B->A gifts both settle', { skip }, async () => {
  const store = await makeStore();
  const a = await withCoins(store, uid('ga'), 100);
  const b = await withCoins(store, uid('gb'), 100);
  const rs = await Promise.allSettled([
    store.sendGiftAtomic({ senderUid: a, recipientUid: b, giftId: 'gift_rose', coinsCost: 5, idempotencyKey: `ab_${a}` }),
    store.sendGiftAtomic({ senderUid: b, recipientUid: a, giftId: 'gift_rose', coinsCost: 5, idempotencyKey: `ba_${b}` })
  ]);
  assert.equal(rs.filter((x) => x.status === 'fulfilled').length, 2, 'cross gifts must not deadlock: ' + rs.map((x) => x.status === 'rejected' ? x.reason?.code || x.reason?.message : 'ok').join(' | '));
});

test('payout: concurrent requests cannot reserve more than the earnings', { skip }, async () => {
  const store = await makeStore();
  const sender = await withCoins(store, uid('ps'), 1000);
  const host = await adult(store, uid('pay'));
  await store.adminSetUserRolesAndCommission({
    reviewerAdminRole: 'SUPER_ADMIN', reviewerUid: 'system_auth_claims', targetUid: host, isHost: true, hostCommissionPercent: 60, agentCommissionPercent: 5 });
  for (let i = 0; i < 10; i++) {
    await store.sendGiftAtomic({ senderUid: sender, recipientUid: host, giftId: 'gift_diamond', coinsCost: 100, idempotencyKey: `pg_${host}_${i}` });
  }
  const w = (await store.getWalletSummary(host)).wallet;
  const earnings = w.hostEarningsCoins + w.subAgentsEarningsCoins;
  assert.ok(earnings >= 500, `need at least MIN_PAYOUT_COINS of earnings, have ${earnings}`);
  const rs = await Promise.allSettled(Array.from({ length: 5 }, () =>
    store.createPayoutRequest({ uid: host, amountCoins: earnings, bankAccountHolder: 'A', bankName: 'B', ibanOrAccount: 'SA4420000001234567891234' })));
  const created = rs.filter((x) => x.status === 'fulfilled');
  const after = (await store.getWalletSummary(host)).wallet;
  assert.equal(created.length, 1, `only one payout request may exist at a time, created ${created.length}: ${rs.map((x) => x.status === 'rejected' ? (x.reason?.code || x.reason?.message) : 'OK').join(' | ')}`);
  assert.equal(after.reservedPayoutCoins, earnings, 'reserved coins must equal the single request');
  assert.equal(after.hostEarningsCoins + after.subAgentsEarningsCoins, 0);
});

test('payout: paying the same request twice moves the reserved coins once', { skip }, async () => {
  const store = await makeStore();
  const sender = await withCoins(store, uid('ps3'), 1000);
  const host = await adult(store, uid('pay3'));
  await store.adminSetUserRolesAndCommission({
    reviewerAdminRole: 'SUPER_ADMIN', reviewerUid: 'system_auth_claims', targetUid: host, isHost: true, hostCommissionPercent: 60, agentCommissionPercent: 5 });
  for (let i = 0; i < 10; i++) await store.sendGiftAtomic({ senderUid: sender, recipientUid: host, giftId: 'gift_diamond', coinsCost: 100, idempotencyKey: `p3_${host}_${i}` });
  const w = (await store.getWalletSummary(host)).wallet;
  const earnings = w.hostEarningsCoins + w.subAgentsEarningsCoins;
  const { request } = await store.createPayoutRequest({ uid: host, amountCoins: earnings, bankAccountHolder: 'A', bankName: 'B', ibanOrAccount: 'SA4420000001234567891234' });
  await store.pool.query(`UPDATE payout_requests SET earliest_review_at = NOW() - interval '1 hour' WHERE id = $1`, [request.id]);
  // Paying is only reachable from an approved request, so the approval happens first and the race
  // is over the payment itself.
  await store.reviewPayoutRequest({ reviewerUid: 'admin_y', requestId: request.id, decision: 'APPROVED' });
  const rs = await Promise.allSettled(Array.from({ length: 4 }, () =>
    store.reviewPayoutRequest({ reviewerUid: 'admin_x', requestId: request.id, decision: 'PAID', paymentReference: 'TX' })));
  const ok = rs.filter((x) => x.status === 'fulfilled');
  const w2 = (await store.getWalletSummary(host)).wallet;
  assert.equal(ok.length, 1, `exactly one payment may land, got ${ok.length}: ${rs.map((x) => x.status === 'rejected' ? x.reason?.code : 'OK').join(',')}`);
  assert.equal(w2.reservedPayoutCoins, 0, 'reserved coins are released exactly once');
  const q = await store.pool.query(`SELECT COUNT(*)::int AS n FROM ledger_entries WHERE entry_type = 'WITHDRAWAL' AND idempotency_key = $1`, [`payout_paid_${request.id}`]);
  assert.equal(q.rows[0].n, 1, 'exactly one WITHDRAWAL ledger entry');
});

test('payout: approving the same request twice returns the same request and writes one audit row', { skip }, async () => {
  const store = await makeStore();
  const sender = await withCoins(store, uid('ps4'), 1000);
  const host = await adult(store, uid('pay4'));
  await store.adminSetUserRolesAndCommission({
    reviewerAdminRole: 'SUPER_ADMIN', reviewerUid: 'system_auth_claims', targetUid: host, isHost: true, hostCommissionPercent: 60, agentCommissionPercent: 5 });
  for (let i = 0; i < 10; i++) await store.sendGiftAtomic({ senderUid: sender, recipientUid: host, giftId: 'gift_diamond', coinsCost: 100, idempotencyKey: `p4_${host}_${i}` });
  const w = (await store.getWalletSummary(host)).wallet;
  const earnings = w.hostEarningsCoins + w.subAgentsEarningsCoins;
  const { request } = await store.createPayoutRequest({ uid: host, amountCoins: earnings, bankAccountHolder: 'A', bankName: 'B', ibanOrAccount: 'SA4420000001234567891234' });
  await store.pool.query(`UPDATE payout_requests SET earliest_review_at = NOW() - interval '1 hour' WHERE id = $1`, [request.id]);
  const rs = await Promise.allSettled(Array.from({ length: 4 }, () =>
    store.reviewPayoutRequest({ reviewerUid: 'admin_x', requestId: request.id, decision: 'APPROVED', paymentReference: 'TX' })));
  const ok = rs.filter((x) => x.status === 'fulfilled').map((x) => x.value);
  assert.equal(ok.length, 4, 'every call returns a result');
  assert.equal(ok.filter((v) => v.duplicate !== true).length, 1, 'exactly one real approval');
  const q = await store.pool.query(`SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = 'PAYOUT_APPROVED' AND target_id = $1`, [request.id]);
  assert.equal(q.rows[0].n, 1, 'one audit row for one approval');
  const st = await store.pool.query(`SELECT status FROM payout_requests WHERE id = $1`, [request.id]);
  assert.equal(st.rows[0].status, 'APPROVED');
});

test('a gift to a uid that has no user row is refused and creates nothing', { skip }, async () => {
  const store = await makeStore();
  const sender = await withCoins(store, uid('ghost'), 100);
  const ghost = `ghost_${uid('x')}`;
  await assert.rejects(
    store.sendGiftAtomic({ senderUid: sender, recipientUid: ghost, giftId: 'gift_rose', coinsCost: 5, idempotencyKey: `gh_${sender}` }),
    (e) => e.code === 'RECIPIENT_NOT_FOUND');
  assert.equal(await bal(store, sender), 100, 'the sender keeps the coins');
  const q = await store.pool.query(`SELECT COUNT(*)::int AS n FROM users WHERE uid = $1`, [ghost]);
  assert.equal(q.rows[0].n, 0, 'no ghost user row is created');
});

test('a double-tapped mission claim pays once and answers with a clean 409', { skip }, async () => {
  const store = await makeStore();
  const u = await adult(store, uid('mission'));
  await store.recordServerActivity({ uid: u, activityType: 'STREAM_WATCHED', count: 5 });
  // The device id is required, exactly as the daily bonus already required it: the per-device ceiling
  // is not optional, and the app sends the header on this route (BackendPlatformApi.kt declares it
  // non-nullable and AyerRepositoryWallet.kt passes getInstallDeviceIdHash()). This case is about the
  // double tap, so it sends the id a real client sends and varies nothing else.
  const rs = await Promise.allSettled(Array.from({ length: 6 }, () => store.claimMissionReward({ uid: u, missionId: 'mission_stream', deviceId: 'dev_mission_race' })));
  const raw = rs.filter((r) => r.status === 'rejected');
  assert.ok(raw.every((r) => r.reason?.code === 'MISSION_ALREADY_CLAIMED'), `unexpected: ${raw.map((r) => r.reason?.code).join(',')}`);
  const ok = rs.filter((r) => r.status === 'fulfilled');
  assert.ok(ok.length <= 1, 'at most one claim pays');
});

test('a double-tapped hold with one key creates one hold', { skip }, async () => {
  const store = await makeStore();
  const u = await withCoins(store, uid('hold'), 100);
  const key = `hold_${u}`;
  const rs = await Promise.allSettled(Array.from({ length: 6 }, () =>
    store.holdCoins({ uid: u, amount: 30, purpose: 'MATCH_HOLD', idempotencyKey: key })));
  const raw = rs.filter((r) => r.status === 'rejected');
  assert.equal(raw.length, 0, `no raw error on a retried hold: ${raw.map((r) => r.reason?.code).join(',')}`);
  const q = await store.pool.query(`SELECT COUNT(*)::int AS n FROM ledger_holds WHERE idempotency_key = $1`, [key]);
  assert.equal(q.rows[0].n, 1, 'one hold');
});

// ---- Payout review: the ways an admin action can be abused ----

async function hostWithEarnings(store, tag, giftCount = 10) {
  const sender = await withCoins(store, uid(`${tag}_s`), 1000);
  const host = await adult(store, uid(tag));
  await store.adminSetUserRolesAndCommission({
    reviewerAdminRole: 'SUPER_ADMIN', reviewerUid: 'system_auth_claims', targetUid: host, isHost: true, hostCommissionPercent: 60, agentCommissionPercent: 5 });
  for (let i = 0; i < giftCount; i++) {
    await store.sendGiftAtomic({ senderUid: sender, recipientUid: host, giftId: 'gift_diamond', coinsCost: 100, idempotencyKey: `${tag}_g${i}` });
  }
  const w = (await store.getWalletSummary(host)).wallet;
  return { host, earnings: w.hostEarningsCoins + w.subAgentsEarningsCoins };
}

async function openRequest(store, host, earnings) {
  const { request } = await store.createPayoutRequest({
    uid: host, amountCoins: earnings, bankAccountHolder: 'A', bankName: 'B', ibanOrAccount: 'SA4420000001234567891234'
  });
  return request;
}

test('payout: nobody can review their own request', { skip }, async () => {
  const store = await makeStore();
  const { host, earnings } = await hostWithEarnings(store, uid('selfpay'));
  const request = await openRequest(store, host, earnings);
  await store.pool.query(`UPDATE payout_requests SET earliest_review_at = NOW() - interval '1 hour' WHERE id = $1`, [request.id]);
  for (const decision of ['APPROVED', 'PAID', 'REJECTED']) {
    await assert.rejects(
      () => store.reviewPayoutRequest({ reviewerUid: host, requestId: request.id, decision }),
      (err) => err.code === 'SELF_APPROVAL_FORBIDDEN',
      `a host must not be able to ${decision} their own payout`
    );
  }
  const st = await store.pool.query(`SELECT status FROM payout_requests WHERE id = $1`, [request.id]);
  assert.equal(st.rows[0].status, 'PENDING_REVIEW', 'the request is untouched');
  const audit = await store.pool.query(`SELECT COUNT(*)::int AS n FROM audit_logs WHERE target_id = $1 AND action LIKE 'PAYOUT_%'`, [request.id]);
  assert.equal(audit.rows[0].n, 0, 'no audit row was written for a refused review');
});

test('payout: an unknown decision changes nothing', { skip }, async () => {
  const store = await makeStore();
  const { host, earnings } = await hostWithEarnings(store, uid('badd'));
  const request = await openRequest(store, host, earnings);
  await store.pool.query(`UPDATE payout_requests SET earliest_review_at = NOW() - interval '1 hour' WHERE id = $1`, [request.id]);
  for (const decision of ['', 'APPROVE', 'paid ', 'DROP TABLE', null]) {
    await assert.rejects(
      () => store.reviewPayoutRequest({ reviewerUid: 'admin_x', requestId: request.id, decision }),
      (err) => err.code === 'INVALID_DECISION',
      `decision ${JSON.stringify(decision)} must be refused`
    );
  }
  const w = (await store.getWalletSummary(host)).wallet;
  assert.equal(w.reservedPayoutCoins, earnings, 'the coins stay reserved');
});

test('payout: a rejected request cannot be approved afterwards, and its coins come back once', { skip }, async () => {
  const store = await makeStore();
  const { host, earnings } = await hostWithEarnings(store, uid('rejp'));
  const request = await openRequest(store, host, earnings);
  await store.pool.query(`UPDATE payout_requests SET earliest_review_at = NOW() - interval '1 hour' WHERE id = $1`, [request.id]);

  const rs = await Promise.allSettled(Array.from({ length: 4 }, () =>
    store.reviewPayoutRequest({ reviewerUid: 'admin_x', requestId: request.id, decision: 'REJECTED' })));
  assert.equal(rs.filter((r) => r.status === 'fulfilled').length, 1, 'one rejection lands, the rest see a finalized request');

  const w = (await store.getWalletSummary(host)).wallet;
  assert.equal(w.reservedPayoutCoins, 0, 'nothing stays reserved');
  assert.equal(w.hostEarningsCoins + w.subAgentsEarningsCoins, earnings, 'the earnings came back exactly once');

  for (const decision of ['APPROVED', 'PAID']) {
    await assert.rejects(
      () => store.reviewPayoutRequest({ reviewerUid: 'admin_x', requestId: request.id, decision }),
      (err) => err.code === 'PAYOUT_ALREADY_FINALIZED',
      `a rejected request must not be ${decision}`
    );
  }
  const paid = await store.pool.query(`SELECT COUNT(*)::int AS n FROM ledger_entries WHERE entry_type = 'WITHDRAWAL' AND idempotency_key = $1`, [`payout_paid_${request.id}`]);
  assert.equal(paid.rows[0].n, 0, 'no WITHDRAWAL was ever written');
});

test('payout: the security hold blocks an early approval but not a rejection', { skip }, async () => {
  const store = await makeStore();
  const { host, earnings } = await hostWithEarnings(store, uid('hold'));
  const request = await openRequest(store, host, earnings);
  await store.pool.query(`UPDATE payout_requests SET earliest_review_at = NOW() + interval '1 hour' WHERE id = $1`, [request.id]);

  for (const decision of ['APPROVED', 'PAID']) {
    await assert.rejects(
      () => store.reviewPayoutRequest({ reviewerUid: 'admin_x', requestId: request.id, decision }),
      (err) => err.code === 'PAYOUT_HOLD_ACTIVE',
      `an approval inside the hold must be refused (${decision})`
    );
  }
  const w = (await store.getWalletSummary(host)).wallet;
  assert.equal(w.reservedPayoutCoins, earnings, 'still reserved, nothing paid out');

  const rejected = await store.reviewPayoutRequest({ reviewerUid: 'admin_x', requestId: request.id, decision: 'REJECTED', note: 'hold test' });
  assert.equal(rejected.request.status, 'REJECTED', 'a rejection is allowed during the hold');
  const w2 = (await store.getWalletSummary(host)).wallet;
  assert.equal(w2.hostEarningsCoins + w2.subAgentsEarningsCoins, earnings);
});

test('payout: the request amount is checked against real earnings', { skip }, async () => {
  const store = await makeStore();
  const { host, earnings } = await hostWithEarnings(store, uid('amt'));
  const bank = { bankAccountHolder: 'A', bankName: 'B', ibanOrAccount: 'SA4420000001234567891234' };

  await assert.rejects(
    () => store.createPayoutRequest({ uid: host, amountCoins: earnings + 1, ...bank }),
    (err) => err.code === 'INSUFFICIENT_EARNINGS',
    'asking for one coin more than the earnings must be refused'
  );
  for (const amount of [0, -500, 499, 12.5, 'NaN', null]) {
    await assert.rejects(
      () => store.createPayoutRequest({ uid: host, amountCoins: amount, ...bank }),
      (err) => err.code === 'MIN_PAYOUT_NOT_MET',
      `amount ${JSON.stringify(amount)} must be refused as below the minimum`
    );
  }
  const w = (await store.getWalletSummary(host)).wallet;
  assert.equal(w.hostEarningsCoins + w.subAgentsEarningsCoins, earnings, 'no failed attempt moved the earnings');
  assert.equal(w.reservedPayoutCoins, 0);

  // Since migration 054 the platform asks for no account, so a request that carries none is the
  // ordinary case rather than a refusal. The half above - one coin over the earnings, and every
  // amount below the minimum - is the half that has to stay hard; this half proves that accepting
  // the request writes nothing about where the money goes.
  const bare = await store.createPayoutRequest({ uid: host, amountCoins: earnings });
  assert.ok(bare && bare.request && bare.request.id, 'a request without a bank account is accepted');
  const stored = await store.pool.query(
    `SELECT bank_account_holder, bank_name, iban_or_account, iban_masked FROM payout_requests WHERE id = $1`,
    [bare.request.id]
  );
  assert.deepEqual(stored.rows[0], { bank_account_holder: '', bank_name: '', iban_or_account: '', iban_masked: '' },
    'and it stores no account: the four bank columns stay empty');
  const reserved = (await store.getWalletSummary(host)).wallet;
  assert.equal(reserved.reservedPayoutCoins, earnings, 'the accepted request reserves what it asked for');
});

test('payout: the Postgres summary reports the availability the payout check enforces', { skip }, async () => {
  // A hold is what makes availability differ from the buckets, so this store runs with one.
  const store = await createLedgerStore({ ...env, PAYOUT_SETTLEMENT_HOLD_HOURS: '48' });
  const sender = await withCoins(store, uid('ps6'), 1000);
  const host = await adult(store, uid('pay6'));
  await store.adminSetUserRolesAndCommission({
    reviewerAdminRole: 'SUPER_ADMIN', reviewerUid: 'system_auth_claims', targetUid: host, isHost: true, hostCommissionPercent: 60, agentCommissionPercent: 5 });
  for (let i = 0; i < 10; i++) {
    await store.sendGiftAtomic({ senderUid: sender, recipientUid: host, giftId: 'gift_diamond', coinsCost: 100, idempotencyKey: `av6_${host}_${i}` });
  }

  const summary = await store.getWalletSummary(host);
  assert.ok(summary.earningsAvailability, 'the Postgres summary carries the availability');
  assert.ok(summary.earningsAvailability.unsettledCoins > 0, 'fresh earnings are inside the hold');
  assert.equal(summary.earningsAvailability.availableEarningsCoins, 0, 'nothing is withdrawable yet');

  await assert.rejects(
    () => store.createPayoutRequest({ uid: host, amountCoins: 500, bankAccountHolder: 'A', bankName: 'B', ibanOrAccount: 'SA4420000001234567891234' }),
    (e) => e.code === 'EARNINGS_SETTLING' && e.details.availableEarnings === summary.earningsAvailability.availableEarningsCoins,
    'the refusal quotes the number the summary showed'
  );
});

test('payout: PAID without a bank reference is refused, and the request stays payable', { skip }, async () => {
  const store = await makeStore();
  const sender = await withCoins(store, uid('ps5'), 1000);
  const host = await adult(store, uid('pay5'));
  await store.adminSetUserRolesAndCommission({
    reviewerAdminRole: 'SUPER_ADMIN', reviewerUid: 'system_auth_claims', targetUid: host, isHost: true, hostCommissionPercent: 60, agentCommissionPercent: 5 });
  for (let i = 0; i < 10; i++) await store.sendGiftAtomic({ senderUid: sender, recipientUid: host, giftId: 'gift_diamond', coinsCost: 100, idempotencyKey: `p5_${host}_${i}` });
  const w = (await store.getWalletSummary(host)).wallet;
  const earnings = w.hostEarningsCoins + w.subAgentsEarningsCoins;
  const { request } = await store.createPayoutRequest({ uid: host, amountCoins: earnings, bankAccountHolder: 'A', bankName: 'B', ibanOrAccount: 'SA4420000001234567891234' });
  await store.pool.query(`UPDATE payout_requests SET earliest_review_at = NOW() - interval '1 hour' WHERE id = $1`, [request.id]);
  await store.reviewPayoutRequest({ reviewerUid: 'admin_y', requestId: request.id, decision: 'APPROVED' });

  for (const reference of [undefined, null, '', '   ']) {
    await assert.rejects(
      () => store.reviewPayoutRequest({ reviewerUid: 'admin_x', requestId: request.id, decision: 'PAID', paymentReference: reference }),
      (err) => err.code === 'PAYMENT_REFERENCE_REQUIRED',
      `a PAID decision with reference ${JSON.stringify(reference)} must be refused`
    );
  }
  const still = await store.pool.query(`SELECT status FROM payout_requests WHERE id = $1`, [request.id]);
  assert.equal(still.rows[0].status, 'APPROVED', 'a refused payment leaves the request approved and unpaid');
  const w2 = (await store.getWalletSummary(host)).wallet;
  assert.equal(w2.reservedPayoutCoins, earnings, 'reserved coins are untouched by a refused payment');

  const paid = await store.reviewPayoutRequest({ reviewerUid: 'admin_x', requestId: request.id, decision: 'PAID', paymentReference: 'SA-REF-1' });
  assert.equal(paid.request.status, 'PAID', 'a real reference still pays the request');
});
