// The claim #1085 makes is behavioural: a gift that loses a lock timeout is retried and charges once.
// Its unit tests read the source and the retry helper, which proves the wiring and not the outcome. This
// drives the outcome on a real PostgreSQL: a second session holds the sender's row for longer than
// lock_timeout, a gift is sent, and the test asserts what the user saw and what the ledger holds.
//
// Two cases, and the pair is the whole claim:
//   flag on  - the request succeeds, the ledger holds exactly one row for the key, the balance moved once
//   flag off - the request fails with 55P03, the ledger holds no row, the balance did not move
//
// The lock is taken on the sender's users row, which is the row the gift's first statement takes, and the
// retry is asserted by counting BEGIN on the store's own connections: a pass cannot come from the gift
// simply not contending.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PostgresLedgerStore } from '../src/ledgerStore.js';
import { runMigrations } from '../src/migrator.js';
import { closePoolAndDropDatabase } from './helpers/pgTeardown.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

// The pool carries the timeouts the server carries, or a blocked statement would wait for ever and there
// would be no lock timeout to retry. Shorter than the server's 2000 ms so the test costs a second rather
// than two.
const LOCK_TIMEOUT_MS = 800;
const HOLD_MS = LOCK_TIMEOUT_MS + 400;
let COST = 0; // read from the gift catalog: the server prices a gift, not the caller

async function withDatabase(prefix, env, fn) {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const name = `${prefix}_${process.pid}_${Date.now().toString(36)}`;
  const freshUrl = new URL(URL_DB);
  freshUrl.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({
      connectionString: freshUrl.toString(),
      max: 6,
      options: `-c lock_timeout=${LOCK_TIMEOUT_MS} -c statement_timeout=10000`
    });
    await runMigrations(pool);
    await fn({ pool, admin, url: freshUrl.toString() });
  } finally {
    await closePoolAndDropDatabase({ admin, pool, name }).catch((err) => { throw err; });
    await admin.end().catch(() => {});
  }
}

/** Counts BEGIN on every connection the store checks out, so a retry is visible as a second one. */
function countingPool(pool) {
  const counts = { begin: 0 };
  const wrapped = {
    ...pool,
    query: (...args) => pool.query(...args),
    connect: async (...args) => {
      const client = await pool.connect(...args);
      // A pooled client is checked out again and again: wrapping it on every checkout would count one
      // BEGIN several times as the wrappers stack.
      if (client.__countsBegin) return client;
      client.__countsBegin = true;
      const original = client.query.bind(client);
      client.query = (...q) => {
        if (String(q[0]).trim().toUpperCase() === 'BEGIN') counts.begin += 1;
        return original(...q);
      };
      return client;
    }
  };
  return { wrapped, counts };
}

async function fundedSender(pool, store, uid) {
  await store.ensureUser({ uid, displayName: uid });
  await store.submitAgeVerification({
    uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10
  });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
  await store.creditPlayPurchase({
    uid, packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 500, priceUsd: 20, purchaseToken: `pt_${uid}`
  });
  const res = await pool.query('SELECT points_balance FROM wallet_accounts WHERE uid = $1', [uid]);
  return Number(res.rows[0].points_balance);
}

/** The price the server charges for the gift this test sends. */
async function catalogPrice(pool) {
  const res = await pool.query('SELECT coins_cost FROM gift_catalog WHERE gift_id = $1', ['gift_rocket']);
  assert.equal(res.rowCount, 1, 'the seeded gift catalog has gift_rocket');
  return Number(res.rows[0].coins_cost);
}

const balanceOf = async (pool, uid) => Number((await pool.query('SELECT points_balance FROM wallet_accounts WHERE uid = $1', [uid])).rows[0].points_balance);
const rowsForKey = async (pool, key) => Number((await pool.query('SELECT count(*)::int AS n FROM ledger_entries WHERE idempotency_key = $1', [key])).rows[0].n);

/** Holds the sender's row the way a competing charge would, for longer than lock_timeout. */
async function holdSenderRow(url, uid, ms) {
  const holder = new pg.Client({ connectionString: url });
  await holder.connect();
  await holder.query('BEGIN');
  await holder.query('SELECT 1 FROM users WHERE uid = $1 FOR UPDATE', [uid]);
  // The lock is released by ending the holder's transaction, not by a timer resolving: an open
  // transaction holds the row until it rolls back.
  const release = new Promise((resolve) => setTimeout(() => {
    holder.query('ROLLBACK').then(() => resolve(), () => resolve());
  }, ms));
  return { holder, release };
}

test('flag on: a gift that loses the lock timeout is retried, charges once and answers 200', { skip }, async () => {
  await withDatabase('gift_retry_on', {}, async ({ pool, url }) => {
    const { wrapped, counts } = countingPool(pool);
    const store = new PostgresLedgerStore({
      pool: wrapped,
      env: { NODE_ENV: 'test', BANK_ENCRYPTION_KEY: 'k'.repeat(32), LEDGER_RETRY_LOCK_TIMEOUT: 'true', RANK_GIFT_DISCOUNT_ENABLED: 'false' }
    });
    COST = await catalogPrice(pool);
    const before = await fundedSender(pool, store, 'sender1');
    await store.ensureUser({ uid: 'recipient1', displayName: 'recipient1' });

    const key = 'gift_retry_on_1';
    const { holder, release } = await holdSenderRow(url, 'sender1', HOLD_MS);
    counts.begin = 0; // count the gift's attempts, not the setup's transactions
    let sent;
    try {
      sent = await store.sendGiftAtomic({ senderUid: 'sender1', recipientUid: 'recipient1', giftId: 'gift_rocket', coinsCost: COST, idempotencyKey: key });
      await release;
    } finally {
      await holder.query('ROLLBACK').catch(() => {});
      await holder.end().catch(() => {});
    }

    assert.ok(sent, 'the gift answered instead of throwing');
    assert.notEqual(sent.duplicate, true, 'it was charged, not answered as a duplicate');
    assert.equal(await rowsForKey(pool, key), 1, 'exactly one ledger row for the idempotency key');
    assert.equal(await balanceOf(pool, 'sender1'), before - COST, 'the sender paid once');
    assert.ok(counts.begin >= 2, `the transaction was attempted more than once (BEGIN count ${counts.begin})`);
  });
});

test('flag off: the same gift fails with the lock timeout and leaves the ledger untouched', { skip }, async () => {
  await withDatabase('gift_retry_off', {}, async ({ pool, url }) => {
    const { wrapped, counts } = countingPool(pool);
    const store = new PostgresLedgerStore({
      pool: wrapped,
      env: { NODE_ENV: 'test', BANK_ENCRYPTION_KEY: 'k'.repeat(32), RANK_GIFT_DISCOUNT_ENABLED: 'false' }
    });
    COST = await catalogPrice(pool);
    const before = await fundedSender(pool, store, 'sender2');
    await store.ensureUser({ uid: 'recipient2', displayName: 'recipient2' });

    const key = 'gift_retry_off_1';
    const { holder, release } = await holdSenderRow(url, 'sender2', HOLD_MS);
    counts.begin = 0; // count the gift's attempts, not the setup's transactions
    try {
      await assert.rejects(
        () => store.sendGiftAtomic({ senderUid: 'sender2', recipientUid: 'recipient2', giftId: 'gift_rocket', coinsCost: COST, idempotencyKey: key }),
        (e) => e.code === '55P03',
        'the lock timeout reaches the caller, which is the 500 the user saw'
      );
      await release;
    } finally {
      await holder.query('ROLLBACK').catch(() => {});
      await holder.end().catch(() => {});
    }

    assert.equal(await rowsForKey(pool, key), 0, 'nothing was charged');
    assert.equal(await balanceOf(pool, 'sender2'), before, 'the balance did not move');
    assert.equal(counts.begin, 1, 'one attempt, because the flag is off');
  });
});
