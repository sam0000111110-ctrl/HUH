// A fresh production database is whatever backend/migrations produces. The server never reads
// sql/schema.sql: the deploy path is the migration set, applied in order, to an empty database.
//
// This builds exactly that database - a new one, the migrations and nothing else - and then runs a
// small money smoke against it: two adults, a purchase, gifts, a payout request, a rejection, and
// the balance read back. It proves two things at once: no migration leans on something schema.sql
// would have provided, and the database a fresh deploy produces is one the money routes work
// against the moment the last migration commits.
//
// Runs only when AUDIT_PG_URL or DATABASE_URL is set, like the other database-backed tests.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createLedgerStore, COINS_PER_USD, MIN_PAYOUT_COINS } from '../src/ledgerStore.js';
import { loadMigrations, runMigrations } from '../src/migrator.js';
import { closePoolAndDropDatabase } from './helpers/pgTeardown.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

const BANK = { bankAccountHolder: 'A', bankName: 'B', ibanOrAccount: 'SA4420000001234567891234' };

test('a database built from the migrations alone runs the money routes', { skip, timeout: 180_000 }, async () => {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const name = `huh_fresh_${process.pid}_${Date.now().toString(36)}`;
  const freshUrl = new URL(URL_DB);
  freshUrl.pathname = `/${name}`;
  let pool = null;
  let store = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    // Hold no admin connection while the money routes run: the postgres-money job is where this
    // executes, and #744's commit had to remove a connection held open for the whole test because
    // the job ran out of them. A second client drops the database in the finally block.
    await admin.end();
    pool = new pg.Pool({ connectionString: freshUrl.toString(), max: 4 });

    // The deploy path, on an empty database. Nothing in this test reads sql/schema.sql.
    const migrations = loadMigrations();
    assert.ok(migrations.length > 0, 'there is a migration set to apply');
    const run = await runMigrations(pool);
    assert.equal(run.applied.length, migrations.length, 'every migration applies to an empty database, in order');
    assert.equal(run.skipped.length, 0);
    const recorded = await pool.query('SELECT count(*)::int AS n FROM schema_migrations');
    assert.equal(recorded.rows[0].n, migrations.length);

    const env = {
      ...process.env,
      DATABASE_URL: freshUrl.toString(),
      NODE_ENV: 'test',
      FIRST_PURCHASE_BONUS_PERCENT: '0',
      RANK_GIFT_DISCOUNT_ENABLED: 'false',
      PAYOUT_SETTLEMENT_HOLD_HOURS: '0'
    };
    store = await createLedgerStore(env);
    // A memory store would pass this whole smoke without touching the fresh database, so assert
    // which store the environment produced before believing any of it.
    assert.ok(store.pool, 'the smoke must run against the Postgres store, not the memory one');
    const adult = async (uid) => {
      await store.ensureUser({ uid, displayName: uid });
      await store.submitAgeVerification({ uid, displayName: uid, dob: '1990-01-01', acceptedTermsAt: Date.now(), acceptedPrivacyAt: Date.now() });
      await store.reviewAgeVerification({ reviewerUid: 'fresh_admin', targetUid: uid, decision: 'APPROVED' });
    };

    await adult('fresh_fan');
    await adult('fresh_host');
    await store.creditPlayPurchase({
      uid: 'fresh_fan', packageId: 'com.ayer.pkg', productId: 'coins_pack', coinsCredited: 2000,
      priceUsd: 2000 / COINS_PER_USD, purchaseToken: 'tok_fresh_fan', orderId: 'ord_fresh_fan', purchaseState: 1, acknowledged: true
    });
    await store.adminSetUserRolesAndCommission({
    reviewerAdminRole: 'SUPER_ADMIN',
      reviewerUid: 'system_auth_claims', targetUid: 'fresh_host', isHost: true, hostCommissionPercent: 60, agentCommissionPercent: 5
    });
    for (let i = 0; i < 12; i += 1) {
      await store.sendGiftAtomic({ senderUid: 'fresh_fan', recipientUid: 'fresh_host', giftId: 'gift_diamond', coinsCost: 100, idempotencyKey: `fresh_gift_${i}` });
    }
    const hostBefore = (await store.getWalletSummary('fresh_host')).wallet;
    assert.ok(hostBefore.hostEarningsCoins >= MIN_PAYOUT_COINS, `the gifts paid the host: ${hostBefore.hostEarningsCoins}`);

    const created = await store.createPayoutRequest({ uid: 'fresh_host', amountCoins: MIN_PAYOUT_COINS, ...BANK });
    const requestId = created.request.id;
    assert.equal((await store.getWalletSummary('fresh_host')).wallet.reservedPayoutCoins, MIN_PAYOUT_COINS);

    // A resend: the client re-POSTs the same payout request while one is open. It is refused and the
    // reservation does not move. This has to be asked here, while the request is open - after a
    // rejection there is nothing open to refuse, and the store is right to accept a new one.
    const resend = await store.createPayoutRequest({ uid: 'fresh_host', amountCoins: MIN_PAYOUT_COINS, ...BANK })
      .then(() => null, (err) => err);
    assert.equal(resend?.code, 'ACTIVE_PAYOUT_EXISTS', 'a second request while one is open is refused');
    assert.equal((await store.getWalletSummary('fresh_host')).wallet.reservedPayoutCoins, MIN_PAYOUT_COINS, 'and reserves nothing more');

    const rejected = await store.reviewPayoutRequest({ reviewerUid: 'fresh_admin', requestId, decision: 'REJECTED' });
    assert.equal(rejected.request.status, 'REJECTED');
    const hostAfter = (await store.getWalletSummary('fresh_host')).wallet;
    assert.equal(hostAfter.reservedPayoutCoins, 0, 'the rejection released the reservation');
    assert.equal(hostAfter.hostEarningsCoins, hostBefore.hostEarningsCoins, 'and put the coins back');

    // Approve: the reservation is taken, then released by the decision.
    const second = await store.createPayoutRequest({ uid: 'fresh_host', amountCoins: MIN_PAYOUT_COINS, ...BANK });
    assert.equal((await store.getWalletSummary('fresh_host')).wallet.reservedPayoutCoins, MIN_PAYOUT_COINS);
    // The 24-hour security hold is a real product rule: an approval before it ends is refused with
    // PAYOUT_HOLD_ACTIVE. Age this one request past the hold rather than working around the rule.
    await store.pool.query(`UPDATE payout_requests SET earliest_review_at = NOW() - INTERVAL '1 minute' WHERE id = $1`, [second.request.id]);
    const approved = await store.reviewPayoutRequest({ reviewerUid: 'fresh_admin', requestId: second.request.id, decision: 'APPROVED' });
    assert.equal(approved.request.status, 'APPROVED');
    // The approval is a decision, not a payment: the coins stay reserved until the payout is
    // actually recorded as PAID, which is the only place the reservation is released.
    assert.equal((await store.getWalletSummary('fresh_host')).wallet.reservedPayoutCoins, MIN_PAYOUT_COINS, 'the approval keeps the coins reserved');
    // Two people: fresh_admin approved above, a second reviewer records the transfer.
    const paid = await store.reviewPayoutRequest({ reviewerUid: 'fresh_admin2', requestId: second.request.id, decision: 'PAID', paymentReference: 'BANKREF-FRESH-1' });
    assert.equal(paid.request.status, 'PAID');
    assert.equal((await store.getWalletSummary('fresh_host')).wallet.reservedPayoutCoins, 0, 'recording the payout released the reservation');

    // Every coin in the system, summed across every bucket of every wallet. A gift, an unlock and a
    // refund are internal moves, so the total must not change: a per-field assertion cannot see a
    // coin created on one side without leaving the other, and this can. It is the cheapest guard in
    // the file.
    const walletTotal = async () => {
      const res = await store.pool.query(
        `SELECT COALESCE(SUM(points_balance), 0)::bigint AS coins,
                COALESCE(SUM(host_earnings_coins), 0)::bigint AS host,
                COALESCE(SUM(sub_agents_earnings_coins), 0)::bigint AS agents,
                COALESCE(SUM(reserved_payout_coins), 0)::bigint AS reserved,
                COALESCE(SUM(platform_revenue_coins), 0)::bigint AS platform,
                COALESCE(SUM(held_coins), 0)::bigint AS held,
                COALESCE(SUM(debt_coins), 0)::bigint AS debt
         FROM wallet_accounts`
      );
      const row = res.rows[0] || {};
      return ['coins', 'host', 'agents', 'reserved', 'platform', 'held', 'debt']
        .reduce((total, key) => total + Number(row[key] || 0), 0);
    };

    // Gift send: the sender pays and the host earns.
    const fanBeforeGift = (await store.getWalletSummary('fresh_fan')).wallet;
    const hostBeforeGift = (await store.getWalletSummary('fresh_host')).wallet;
    const totalBeforeGift = await walletTotal();
    await store.sendGiftAtomic({ senderUid: 'fresh_fan', recipientUid: 'fresh_host', giftId: 'gift_diamond', coinsCost: 100, idempotencyKey: 'fresh_gift_after' });
    const fanAfterGift = (await store.getWalletSummary('fresh_fan')).wallet;
    const hostAfterGift = (await store.getWalletSummary('fresh_host')).wallet;
    assert.equal(fanAfterGift.pointsBalance, fanBeforeGift.pointsBalance - 100, 'the sender paid the gift');
    // The exact share, not "more than before": a split that collapsed to one coin, or a platform cut
    // that swallowed the rest, used to stay green. The default commission is 50%, so 100 coins leaves
    // the host 50, and the economy config is what says so.
    // The effective share is the host's own commission, which this test set to 60 above; the
    // economy_config row is only the default for a host with none of their own.
    const hostPct = Number(
      (await store.pool.query('SELECT host_commission_percent FROM users WHERE uid = $1', ['fresh_host'])).rows[0]?.host_commission_percent ??
      (await store.pool.query('SELECT host_commission_percent FROM economy_config WHERE id = 1')).rows[0]?.host_commission_percent ?? 50
    );
    assert.equal(
      hostAfterGift.hostEarningsCoins - hostBeforeGift.hostEarningsCoins,
      Math.floor((100 * hostPct) / 100),
      `the host earned its share of the 100-coin gift at ${hostPct}%`
    );
    assert.equal(await walletTotal(), totalBeforeGift, 'the gift moved coins, it did not create or destroy any');

    // Paid-media unlock: the whole price goes to the seller, with no platform or agent cut.
    const MEDIA_MESSAGE = 'fresh_media_message';
    const fanBeforeUnlock = (await store.getWalletSummary('fresh_fan')).wallet;
    const hostBeforeUnlock = (await store.getWalletSummary('fresh_host')).wallet;
    const totalBeforeUnlock = await walletTotal();
    await store.sendGiftAtomic({
      senderUid: 'fresh_fan', recipientUid: 'fresh_host', giftId: `media_${MEDIA_MESSAGE}`, coinsCost: 50,
      idempotencyKey: 'fresh_unlock_1', allowMediaUnlock: true
    });
    const fanAfterUnlock = (await store.getWalletSummary('fresh_fan')).wallet;
    const hostAfterUnlock = (await store.getWalletSummary('fresh_host')).wallet;
    assert.equal(fanAfterUnlock.pointsBalance, fanBeforeUnlock.pointsBalance - 50, 'the buyer paid the unlock');
    assert.equal(hostAfterUnlock.hostEarningsCoins, hostBeforeUnlock.hostEarningsCoins + 50, 'the seller got the whole price');
    assert.equal(await walletTotal(), totalBeforeUnlock, 'the unlock moved coins, it did not create or destroy any');

    // Refund decide: the buyer asks for the unlock back, an admin approves, and the coins return.
    const refundRequest = await store.requestPaidMediaRefund({ buyerUid: 'fresh_fan', messageId: MEDIA_MESSAGE, sellerUid: 'fresh_host' });
    // The route returns {status, requestId} - PENDING when a human has to decide, REFUNDED when the
    // verdict already settled it. Read what it returned rather than assuming a review is needed.
    if (refundRequest.status === 'PENDING') {
      assert.ok(refundRequest.requestId, 'the pending refund carries its request id');
      const decided = await store.decidePaidMediaRefund({ requestId: refundRequest.requestId, reviewerUid: 'fresh_admin', approve: true });
      assert.equal(decided.request.status, 'APPROVED');
    } else {
      assert.equal(refundRequest.status, 'REFUNDED', `the refund settled without a review: ${refundRequest.status}`);
    }
    const fanAfterRefund = (await store.getWalletSummary('fresh_fan')).wallet;
    const hostAfterRefund = (await store.getWalletSummary('fresh_host')).wallet;
    assert.equal(fanAfterRefund.pointsBalance, fanAfterUnlock.pointsBalance + 50, 'the approved refund returned the coins');
    // The other half of a refund: paying the buyer from the platform while the seller keeps the
    // earnings is a real leak, and the balance assertion above cannot see it.
    assert.equal(
      hostAfterRefund.hostEarningsCoins,
      hostBeforeUnlock.hostEarningsCoins,
      'the refund took the seller\'s earnings back down with it'
    );
    assert.equal(await walletTotal(), totalBeforeUnlock, 'the refund moved coins back, it did not create any');
  } finally {
    if (store?.pool?.end && store.pool !== pool) await store.pool.end().catch(() => {});
    // The admin client is closed early on purpose, so the drop runs on a fresh one. The teardown
    // helper is what waits for the backends to go before dropping.
    const closer = new pg.Client({ connectionString: URL_DB });
    await closer.connect().catch(() => {});
    await closePoolAndDropDatabase({ admin: closer, pool, name });
    await closer.end().catch(() => {});
  }
});

// The same question for a generated column: a fresh production database must carry revenue_micros as
// GENERATED ALWAYS, and must refuse any writer that names it. schema.sql has it, but the deploy path
// never reads schema.sql - so this asserts it on the database the migrations actually produce.
test('a fresh database carries revenue_micros as a generated column and refuses a value', { skip, timeout: 180_000 }, async () => {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const name = `huh_fresh_rev_${process.pid}_${Date.now().toString(36)}`;
  const freshUrl = new URL(URL_DB);
  freshUrl.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: freshUrl.toString(), max: 4 });
    await runMigrations(pool);

    const col = await pool.query(
      `SELECT is_generated, generation_expression FROM information_schema.columns
        WHERE table_name = 'iap_transactions' AND column_name = 'revenue_micros'`
    );
    assert.equal(col.rowCount, 1, 'the column exists on a fresh database');
    assert.equal(col.rows[0].is_generated, 'ALWAYS');
    assert.match(String(col.rows[0].generation_expression || ''), /amount_source[\s\S]*amount_micros/);

    await pool.query(`INSERT INTO users (uid) VALUES ('rev_fresh') ON CONFLICT (uid) DO NOTHING`);
    const base = `INSERT INTO iap_transactions
      (purchase_token, order_id, uid, package_id, product_id, coins_credited, amount_micros, currency_code, amount_source, purchase_state, acknowledged, verification_source)`;
    await pool.query(
      `${base} VALUES ('rev_fresh_catalog','o1','rev_fresh','pkg','prod',110,990000,'USD','catalog_usd',0,TRUE,'test')`
    );
    await pool.query(
      `${base} VALUES ('rev_fresh_reported','o2','rev_fresh','pkg','prod',110,61234567,'EGP','google_play',0,TRUE,'test')`
    );
    const rows = await pool.query(
      `SELECT purchase_token, revenue_micros FROM iap_transactions
        WHERE purchase_token IN ('rev_fresh_catalog','rev_fresh_reported') ORDER BY purchase_token`
    );
    assert.deepEqual(
      rows.rows.map((r) => [r.purchase_token, Number(r.revenue_micros)]),
      [['rev_fresh_catalog', 0], ['rev_fresh_reported', 61234567]],
      'the generated figure is the safe one on a fresh database too'
    );

    await assert.rejects(
      () => pool.query(
        `INSERT INTO iap_transactions
          (purchase_token, order_id, uid, package_id, product_id, coins_credited, amount_micros, currency_code, amount_source, revenue_micros, purchase_state, acknowledged, verification_source)
         VALUES ('rev_fresh_written','o3','rev_fresh','pkg','prod',110,990000,'USD','catalog_usd',990000,0,TRUE,'test')`
      ),
      /revenue_micros/,
      'a fresh database refuses a writer that names the generated column'
    );
  } finally {
    await closePoolAndDropDatabase({ admin, pool, name }).catch((err) => { throw err; });
    await admin.end().catch(() => {});
  }
});
