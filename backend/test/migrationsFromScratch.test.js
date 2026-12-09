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

    const rejected = await store.reviewPayoutRequest({ reviewerUid: 'fresh_admin', requestId, decision: 'REJECTED' });
    assert.equal(rejected.request.status, 'REJECTED');
    const hostAfter = (await store.getWalletSummary('fresh_host')).wallet;
    assert.equal(hostAfter.reservedPayoutCoins, 0, 'the rejection released the reservation');
    assert.equal(hostAfter.hostEarningsCoins, hostBefore.hostEarningsCoins, 'and put the coins back');
  } finally {
    if (store?.pool?.end) await store.pool.end().catch(() => {});
    if (pool) await pool.end().catch(() => {});
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => {});
    await admin.end().catch(() => {});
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
    if (pool) await pool.end().catch(() => {});
    await admin.query(`DROP DATABASE IF EXISTS ${name}`).catch(() => {});
    await admin.end().catch(() => {});
  }
});
