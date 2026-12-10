// A withdrawal the app sent and the network lost after the server committed. OkHttp resends the
// POST with the same body, and before this the resend was answered with 409 ACTIVE_PAYOUT_EXISTS:
// the host was told their money failed while it was sitting in review. The key the client mints for
// one attempt is stored on the request, and a resend answers with that request.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, PostgresLedgerStore } from '../src/ledgerStore.js';
import { createCallServer } from '../src/server.js';

process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const BANK = { bankAccountHolder: 'holder', bankName: 'bank', ibanOrAccount: 'SA4420000001234567891234' };

async function storeWithHost() {
  const store = new MemoryLedgerStore({
    nowProvider: () => 1_750_000_000_000,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), PAYOUT_SETTLEMENT_HOLD_HOURS: '0', FIRST_PURCHASE_BONUS_PERCENT: '0' }
  });
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'fan_1', isHost: false });
  await store.submitAgeVerification({ uid: 'fan_1', displayName: 'fan', email: 'f@e.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'fan_1', decision: 'APPROVED' });
  await store.creditPlayPurchase({ uid: 'fan_1', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 50000, priceUsd: 200, purchaseToken: 'pt_key' });
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'host_1', isHost: true, hostCommissionPercent: 60 });
  await store.submitAgeVerification({ uid: 'host_1', displayName: 'host_1', email: 'host_1@e.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'host_1', decision: 'APPROVED' });
  for (let i = 0; i < 12; i += 1) {
    await store.sendGiftAtomic({ senderUid: 'fan_1', recipientUid: 'host_1', giftId: 'gift_rocket', idempotencyKey: `gift_${i}` });
  }
  return store;
}

test('the same key twice writes one request and the second answer is the first one, marked duplicate', async () => {
  const store = await storeWithHost();
  const first = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, idempotencyKey: 'tap_1', ...BANK });
  assert.equal(first.duplicate, undefined, 'the first answer is a new request');
  const reservedOnce = (await store.getWalletSummary('host_1')).wallet.reservedPayoutCoins;
  assert.equal(reservedOnce, 500);

  const second = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, idempotencyKey: 'tap_1', ...BANK });
  assert.equal(second.duplicate, true);
  assert.equal(second.request.id, first.request.id, 'the resend answers with the request that exists');
  assert.equal(second.request.status, 'PENDING_REVIEW');

  const rows = await store.listPayoutRequests({ uid: 'host_1' });
  assert.equal(rows.length, 1, 'one attempt, one row');
  assert.equal((await store.getWalletSummary('host_1')).wallet.reservedPayoutCoins, reservedOnce, 'nothing was reserved twice');
});

test('a resend of an attempt that was cancelled or rejected still answers with that request', async () => {
  const store = await storeWithHost();
  const first = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, idempotencyKey: 'tap_c', ...BANK });
  await store.cancelPayoutRequest({ uid: 'host_1', requestId: first.request.id });

  const replay = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, idempotencyKey: 'tap_c', ...BANK });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.request.id, first.request.id);
  assert.equal(replay.request.status, 'CANCELLED', 'the key identifies the attempt, not the outcome');
  assert.equal((await store.listPayoutRequests({ uid: 'host_1' })).length, 1, 'and it did not start a new attempt');
});

test('a different key from the same host still meets the one-active-request rule', async () => {
  const store = await storeWithHost();
  await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, idempotencyKey: 'tap_a', ...BANK });
  await assert.rejects(
    () => store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, idempotencyKey: 'tap_b', ...BANK }),
    (err) => err.code === 'ACTIVE_PAYOUT_EXISTS' && err.statusCode === 409
  );
});

test('a caller that sends no key keeps the old refusal', async () => {
  const store = await storeWithHost();
  await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, ...BANK });
  await assert.rejects(
    () => store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, ...BANK }),
    (err) => err.code === 'ACTIVE_PAYOUT_EXISTS' && err.statusCode === 409
  );
});

test('the route answers a resend with 200 and duplicate, and the first send with 201', async () => {
  const store = await storeWithHost();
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
  const call = (body) => fetch(`${base}/api/payouts/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer u:host_1' },
    body: JSON.stringify(body)
  }).then(async (r) => ({ status: r.status, json: await r.json() }));
  try {
    const body = { amountCoins: 500, idempotencyKey: 'route_key_1', ...BANK };
    const first = await call(body);
    assert.equal(first.status, 201);
    assert.equal(first.json.request.status, 'PENDING_REVIEW');

    const again = await call(body);
    assert.equal(again.status, 200, 'a resend is not a failure');
    assert.equal(again.json.duplicate, true);
    assert.equal(again.json.request.id, first.json.request.id);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('a key reused for a different amount or account is refused, not answered with the old request', async () => {
  const store = await storeWithHost();
  const first = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, idempotencyKey: 'tap_m', ...BANK });
  assert.equal(first.request.amountCoins, 500);

  await assert.rejects(
    () => store.createPayoutRequest({ uid: 'host_1', amountCoins: 700, idempotencyKey: 'tap_m', ...BANK }),
    (err) => err.code === 'IDEMPOTENCY_KEY_REUSED' && err.statusCode === 409
  );
  await assert.rejects(
    () => store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, idempotencyKey: 'tap_m', ...BANK, bankName: 'another bank' }),
    (err) => err.code === 'IDEMPOTENCY_KEY_REUSED'
  );
  await assert.rejects(
    () => store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, idempotencyKey: 'tap_m', ...BANK, ibanOrAccount: 'SA9999999999999999999999' }),
    (err) => err.code === 'IDEMPOTENCY_KEY_REUSED'
  );
  assert.equal((await store.listPayoutRequests({ uid: 'host_1' })).length, 1, 'the first attempt stands and nothing was added');
});

test('a malformed key is a 400 before anything is reserved', async () => {
  const store = await storeWithHost();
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
  const call = (idempotencyKey) => fetch(`${base}/api/payouts/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer u:host_1' },
    body: JSON.stringify({ amountCoins: 500, idempotencyKey, ...BANK })
  }).then(async (r) => ({ status: r.status, json: await r.json() }));
  try {
    const spaced = await call('bad key!');
    assert.equal(spaced.status, 400);
    assert.equal(spaced.json.error, 'IDEMPOTENCY_KEY_INVALID');

    const long = await call('a'.repeat(129));
    assert.equal(long.status, 400);
    assert.equal(long.json.error, 'IDEMPOTENCY_KEY_INVALID');

    assert.equal((await store.listPayoutRequests({ uid: 'host_1' })).length, 0, 'a refused key reserved nothing');
    assert.equal((await store.getWalletSummary('host_1')).wallet.reservedPayoutCoins, 0);

    const good = await call('a'.repeat(128));
    assert.equal(good.status, 201, 'the bound is 128, not 127');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

// The memory store is the half that runs in tests; the database is the half that runs in
// production, and the partial unique index is what decides when two resends arrive together and
// both pass the read. This needs a real database, so it runs only when AUDIT_PG_URL or
// DATABASE_URL is set - the postgres-money job is where it executes.
const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skipPg = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

test('the database keeps one row per key, including when two resends arrive together', { skip: skipPg, timeout: 120_000 }, async () => {
  const pg = (await import('pg')).default;
  const { PostgresLedgerStore } = await import('../src/ledgerStore.js');
  const { runMigrations } = await import('../src/migrator.js');
  const name = `huh_payout_key_${process.pid}_${Date.now().toString(36)}`;
  const freshUrl = new URL(URL_DB);
  freshUrl.pathname = `/${name}`;
  let pool = null;
  let admin = null;
  try {
    // The admin client is opened only to create and drop the database. Every database-gated test in
    // this suite runs in parallel against one server, so holding a connection open for the length of
    // the test is how the whole job runs out of them and the server starts terminating connections.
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
    await store.creditPlayPurchase({ uid: 'fan_1', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 50000, priceUsd: 200, purchaseToken: 'pt_pg_key' });
    await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'host_1', isHost: true, hostCommissionPercent: 60 });
    await store.submitAgeVerification({ uid: 'host_1', displayName: 'host_1', email: 'host_1@e.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
    await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'host_1', decision: 'APPROVED' });
    for (let i = 0; i < 12; i += 1) {
      await store.sendGiftAtomic({ senderUid: 'fan_1', recipientUid: 'host_1', giftId: 'gift_rocket', idempotencyKey: `gift_${i}` });
    }

    const first = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, idempotencyKey: 'pg_key_1', ...BANK });
    const replay = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, idempotencyKey: 'pg_key_1', ...BANK });
    assert.equal(replay.duplicate, true);
    assert.equal(replay.request.id, first.request.id);

    const rows = await pool.query(`SELECT count(*)::int AS n, min(client_request_key) AS k FROM payout_requests WHERE uid = 'host_1'`);
    assert.equal(rows.rows[0].n, 1, 'one row for one attempt');
    assert.equal(rows.rows[0].k, 'pg_key_1');

    // The same key with different money is a second attempt, not a resend.
    await assert.rejects(
      () => store.createPayoutRequest({ uid: 'host_1', amountCoins: 700, idempotencyKey: 'pg_key_1', ...BANK }),
      (err) => err.code === 'IDEMPOTENCY_KEY_REUSED' && err.statusCode === 409
    );

    // Two resends that race: the read in each transaction can pass, so the index is what refuses the
    // second insert, and the loser has to answer with the winner's row rather than an error.
    await store.cancelPayoutRequest({ uid: 'host_1', requestId: first.request.id });
    const raced = await Promise.allSettled([
      store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, idempotencyKey: 'pg_key_race', ...BANK }),
      store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, idempotencyKey: 'pg_key_race', ...BANK })
    ]);
    const ok = raced.filter((r) => r.status === 'fulfilled').map((r) => r.value);
    assert.equal(ok.length, 2, `both callers get an answer: ${raced.filter((r) => r.status === 'rejected').map((r) => r.reason && r.reason.message).join(' | ')}`);
    assert.equal(new Set(ok.map((r) => r.request.id)).size, 1, 'the same request id for both');
    const racedRows = await pool.query(`SELECT count(*)::int AS n FROM payout_requests WHERE uid = 'host_1' AND client_request_key = 'pg_key_race'`);
    assert.equal(racedRows.rows[0].n, 1, 'one row for one racing key');
  } finally {
    if (pool) await pool.end().catch(() => {});
    const closer = admin || new pg.Client({ connectionString: URL_DB });
    if (!admin) await closer.connect().catch(() => {});
    await closer.query(`DROP DATABASE IF EXISTS ${name}`).catch(() => {});
    await closer.end().catch(() => {});
  }
});

// Two unique indexes live on payout_requests and both raise 23505. A resend of a live request
// violates both at once and the engine then names payout_requests_one_active_per_uid, so the name
// cannot tell a replay from a different attempt; the key lookup does:
//   uniq_payout_request_client_key     the same attempt arrived twice
//   payout_requests_one_active_per_uid a different attempt is in review, or the same one resent
// This store throws the 23505 the losing insert would have thrown, with the constraint the database
// names, so the catch runs exactly as it would in production.
function racingStore({ constraint, winnerRow = null, winnerAfterFirstRead = false }) {
  let keyReads = 0;
  const pool = {
    async query(sql) {
      const text = String(sql);
      if (text.includes('client_request_key = $2')) {
        keyReads += 1;
        const found = winnerRow && (!winnerAfterFirstRead || keyReads > 1);
        return found ? { rowCount: 1, rows: [winnerRow] } : { rowCount: 0, rows: [] };
      }
      // The payout store reads the coin-transfer switch before it creates a request. These fixtures
      // have no switch set, which is the state every account starts in.
      if (text.startsWith('SELECT coin_transfer_enabled FROM users WHERE uid = $1')) {
        return { rowCount: 1, rows: [{ coin_transfer_enabled: false }] };
      }
      if (text.includes('FROM wallet_accounts WHERE uid = $1')) {
        return {
          rowCount: 1,
          rows: [{
            uid: 'host_1', points_balance: 0, free_coins_remaining: 0, total_accumulated_points: 0,
            host_earnings_coins: 0, host_earnings_withdrawable_coins: 0,
            sub_agents_earnings_coins: 0, sub_agents_earnings_withdrawable_coins: 0,
            reserved_payout_coins: 500, debt_coins: 0, updated_at: new Date(1_750_000_000_000)
          }]
        };
      }
      throw new Error('unexpected query in the racing store: ' + text.slice(0, 60));
    }
  };
  const store = new PostgresLedgerStore({ pool, env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32) } });
  store._withTx = async () => {
    const err = new Error('duplicate key value violates unique constraint "' + constraint + '"');
    err.code = '23505';
    err.constraint = constraint;
    throw err;
  };
  return store;
}

const WINNER_ROW = {
  id: 'payout_winner', uid: 'host_1', amount_coins: 500, usd_equivalent_cents: 250,
  payout_method: 'BANK_TRANSFER', bank_account_holder: 'holder', bank_name: 'bank',
  iban_or_account: BANK.ibanOrAccount, iban_masked: '************1234',
  from_sub_agents_coins: 0, from_host_coins: 500, status: 'PENDING_REVIEW',
  client_request_key: 'tap_a', created_at: new Date(1_750_000_000_000)
};

test('a second attempt racing the first with a different key answers 409, not a 500', async () => {
  const store = racingStore({ constraint: 'payout_requests_one_active_per_uid' });
  await assert.rejects(
    () => store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, idempotencyKey: 'tap_b', ...BANK }),
    (err) => err.code === 'ACTIVE_PAYOUT_EXISTS' && err.statusCode === 409
  );
});

test('the same attempt racing itself answers with the row the winner wrote', async () => {
  // The winner commits between the read before the transaction and the one inside it, which is the
  // race the index exists for. Both reads in this store answer the same question.
  const store = racingStore({
    constraint: 'uniq_payout_request_client_key',
    winnerRow: WINNER_ROW,
    winnerAfterFirstRead: true
  });
  const out = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, idempotencyKey: 'tap_a', ...BANK });
  assert.equal(out.duplicate, true);
  assert.equal(out.request.id, 'payout_winner');
});

test('a resend of a live request, which the engine reports as the one-active index, still answers with the winner row', async () => {
  const store = racingStore({
    constraint: 'payout_requests_one_active_per_uid',
    winnerRow: WINNER_ROW,
    winnerAfterFirstRead: true
  });
  const out = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, idempotencyKey: 'tap_a', ...BANK });
  assert.equal(out.duplicate, true);
  assert.equal(out.request.id, 'payout_winner');
});

test('a 23505 that names no constraint is still an answer about the money, not a 500', async () => {
  // Some drivers leave the constraint out. The only other unique index this insert can hit is the
  // one-active rule, so the caller gets the 409 they would have got a moment later either way.
  const store = racingStore({ constraint: '' });
  await assert.rejects(
    () => store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, idempotencyKey: 'tap_c', ...BANK }),
    (err) => err.code === 'ACTIVE_PAYOUT_EXISTS' && err.statusCode === 409
  );
});
