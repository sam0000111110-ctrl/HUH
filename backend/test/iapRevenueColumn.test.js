// amount_micros is our catalog price for almost every row, because Google's ProductPurchase resource
// reports no price. A report that sums amount_micros would count a price list as revenue, so the
// database carries the safe figure next to it: revenue_micros is the amount only when the receipt
// reported it, and 0 otherwise. Generated, so no writer can disagree with amount_source.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

const EXPRESSION = /GENERATED ALWAYS AS \(CASE WHEN amount_source = 'google_play' THEN amount_micros ELSE 0 END\) STORED/;

test('both the migration and schema.sql define revenue_micros as the generated safe figure', () => {
  const migration = readFileSync(new URL('../migrations/025_iap_amount_source.sql', import.meta.url), 'utf8');
  const schema = readFileSync(new URL('../sql/schema.sql', import.meta.url), 'utf8');
  assert.match(migration, EXPRESSION);
  assert.match(schema, EXPRESSION);
});

test('revenue_micros is 0 for a catalog row, the amount for a reported charge, and cannot be written', { skip, timeout: 60_000 }, async () => {
  const { createCallServer } = await import('../src/server.js');
  const pg = (await import('pg')).default;
  const srv = createCallServer({
    env: {
      ...process.env,
      DATABASE_URL: URL_DB,
      NODE_ENV: 'development',
      LIVEKIT_URL: 'wss://livekit.test.invalid',
      LIVEKIT_API_KEY: 'lk_key',
      LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
      ALLOW_DEV_AUTH: 'true'
    }
  });
  await srv.getLedger();
  const client = new pg.Client({ connectionString: URL_DB });
  await client.connect();
  try {
    await client.query(`INSERT INTO users (uid) VALUES ('rev_user') ON CONFLICT (uid) DO NOTHING`);
    const insert = (token, micros, currency, source) => client.query(
      `INSERT INTO iap_transactions
         (purchase_token, order_id, uid, package_id, product_id, coins_credited, amount_micros, currency_code, amount_source, purchase_state, acknowledged, verification_source)
       VALUES ($1,'order_1','rev_user','pkg','prod',110,$2,$3,$4,0,TRUE,'test')
       ON CONFLICT (purchase_token) DO NOTHING`,
      [token, micros, currency, source]
    );
    await insert('rev_catalog', 990000, 'USD', 'catalog_usd');
    await insert('rev_reported', 61234567, 'EGP', 'google_play');

    const res = await client.query(
      `SELECT purchase_token, amount_micros, revenue_micros FROM iap_transactions
        WHERE purchase_token IN ('rev_catalog','rev_reported') ORDER BY purchase_token`
    );
    assert.deepEqual(
      res.rows.map((r) => [r.purchase_token, Number(r.amount_micros), Number(r.revenue_micros)]),
      [['rev_catalog', 990000, 0], ['rev_reported', 61234567, 61234567]]
    );

    await assert.rejects(
      () => client.query(
        `INSERT INTO iap_transactions
           (purchase_token, order_id, uid, package_id, product_id, coins_credited, amount_micros, currency_code, amount_source, revenue_micros, purchase_state, acknowledged, verification_source)
         VALUES ('rev_handwritten','order_2','rev_user','pkg','prod',110,990000,'USD','catalog_usd',990000,0,TRUE,'test')`
      ),
      /revenue_micros/
    );
  } finally {
    await client.query(`DELETE FROM iap_transactions WHERE purchase_token LIKE 'rev_%'`).catch(() => {});
    await client.end();
  }
});
