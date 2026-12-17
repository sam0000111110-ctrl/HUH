#!/usr/bin/env node
/**
 * Seed a PostgreSQL database with the data the mixed load test needs, at the size the problem
 * actually appears at.
 *
 * Why this exists as a script in the repository rather than a snippet in a chat log: the 6 December
 * load test measured 609 rps against a database whose size nobody recorded, so nobody could rebuild
 * it. The leaderboard's cost grows with `wallet_accounts` x `daily_activity_counters`; at 100 rows
 * it answers in a millisecond and every load test passes forever. This seeder writes the shape the
 * audit measured - 20,000 accounts, 1.8M activity rows, 600k ledger rows - so the cost is real and
 * the numbers are reproducible.
 *
 * What it writes (defaults; every size is an env override):
 *   users                    20,000   age-verified, ACTIVE, PUBLIC, no debt
 *   wallet_accounts          20,000   5,000,000 coins each, so a run spends rather than starves
 *   daily_activity_counters  1,800,000 = 20,000 accounts x 30 days x 3 activity types
 *   ledger_entries           600,000  = 20,000 accounts x 30 entries, oldest first
 *   iap_transactions         20,000   one purchase per account
 *   gift_events              100,000  public gifts, so the feed reads a real table
 *
 * Safety: refuses to touch a database that already holds accounts unless --reset is passed, and
 * refuses a non-loopback DATABASE_URL unless LOAD_ALLOW_REMOTE_DB=1. There is no Firebase, no
 * network call and no secret in this file.
 *
 * Usage:
 *   DATABASE_URL=postgres://huh:...@127.0.0.1:55434/huh node load/seed.mjs
 *   DATABASE_URL=... node load/seed.mjs --reset
 */
import pg from 'pg';
import { seedUid, seededRandom } from './ids.mjs';

const { Pool } = pg;

function intEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || String(raw).trim() === '') return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : fallback;
}

export const SEED = Object.freeze({
  users: intEnv('LOAD_USERS', 20000),
  activityDays: intEnv('LOAD_ACTIVITY_DAYS', 30),
  ledgerPerUser: intEnv('LOAD_LEDGER_PER_USER', 30),
  iapPerUser: intEnv('LOAD_IAP_PER_USER', 1),
  giftEvents: intEnv('LOAD_GIFT_EVENTS', 100000),
  startBalance: intEnv('LOAD_START_BALANCE', 5000000),
  batch: intEnv('LOAD_SEED_BATCH', 1000),
  seed: intEnv('LOAD_SEED_SEED', 20261206)
});

export const ACTIVITY_TYPES = Object.freeze(['GIFT_SENT', 'GIFT_RECEIVED', 'MATCH_COMPLETED']);

// The tables this seeder owns. `users` cascades to everything with a foreign key to it; gift_events
// has no foreign key (a gift outlives an account) so it is named explicitly.
export const SEED_TABLES = Object.freeze([
  // The leaderboard snapshot has no foreign key to users (a score is derived data, not an account),
  // so it is named here or a re-seed would leave a board describing the rows that were just replaced.
  'leaderboard_snapshot',
  'leaderboard_snapshot_meta',
  'gift_events',
  'ledger_entries',
  'ledger_holds',
  'iap_transactions',
  'subscription_grants',
  'daily_activity_counters',
  'coin_transfers',
  'agent_reward_issuances',
  'agent_coin_transfers',
  'wallet_accounts',
  'users'
]);

/** Row counts this seeder intends to write, for the summary it prints and for the docs. */
export function plannedCounts(config = SEED) {
  return {
    users: config.users,
    wallet_accounts: config.users,
    daily_activity_counters: config.users * config.activityDays * ACTIVITY_TYPES.length,
    ledger_entries: config.users * config.ledgerPerUser,
    iap_transactions: config.users * config.iapPerUser,
    gift_events: config.giftEvents
  };
}

/**
 * One batched INSERT for many rows.
 *
 * `INSERT ... VALUES ($1,$2),($3,$4),...` in batches of a thousand: no new dependency (COPY FROM
 * STDIN needs pg-copy-streams), and 2,500 parameters per statement stays well inside the 65,535
 * limit. Batching is what makes 2.5M rows take seconds instead of an hour.
 */
export async function insertRows(client, table, columns, rows, { batch = 1000, label = table } = {}) {
  const width = columns.length;
  const perStatement = Math.max(1, Math.min(batch, Math.floor(60000 / width)));
  let written = 0;
  for (let start = 0; start < rows.length; start += perStatement) {
    const slice = rows.slice(start, start + perStatement);
    const values = [];
    const params = [];
    for (const row of slice) {
      const placeholders = [];
      for (let c = 0; c < width; c += 1) {
        params.push(row[c]);
        placeholders.push(`$${params.length}`);
      }
      values.push(`(${placeholders.join(',')})`);
    }
    await client.query(
      `INSERT INTO ${table} (${columns.join(',')}) VALUES ${values.join(',')}`,
      params
    );
    written += slice.length;
    if (process.env.LOAD_SEED_VERBOSE === '1') {
      console.log(`  ${label}: ${written}/${rows.length}`);
    }
  }
  return written;
}

function assertLoopbackOrAllowed(databaseUrl) {
  let host;
  try {
    host = new URL(databaseUrl).hostname;
  } catch {
    throw new Error('DATABASE_URL is not a URL');
  }
  const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '';
  if (!loopback && process.env.LOAD_ALLOW_REMOTE_DB !== '1') {
    throw new Error(
      `Refusing to seed ${host}: this writes 2.5M rows and can truncate. ` +
        'Set LOAD_ALLOW_REMOTE_DB=1 only for a database that exists to be loaded.'
    );
  }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const reset = args.has('--reset');
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL is required (see backend/load/README.md).');
    process.exitCode = 2;
    return;
  }
  assertLoopbackOrAllowed(databaseUrl);

  const pool = new Pool({
    connectionString: databaseUrl,
    ssl: process.env.PG_SSL === 'false' ? false : undefined,
    max: 1
  });
  const client = await pool.connect();
  const startedAt = Date.now();
  try {
    const existing = await client.query('SELECT count(*)::int AS n FROM users');
    const accounts = existing.rows[0].n;
    if (accounts > 0 && !reset) {
      console.error(
        `This database already holds ${accounts} accounts. The seeder will not mix its rows into ` +
          'someone else\'s data. Pass --reset to truncate the load tables first.'
      );
      process.exitCode = 3;
      return;
    }
    if (accounts > 0 && reset) {
      // Only the tables this database actually has: a seed run against a checkout older than a
      // migration should not fail on a table that does not exist yet.
      const present = await client.query(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = ANY($1::text[])`,
        [SEED_TABLES]
      );
      const names = new Set(present.rows.map((r) => r.tablename));
      const toTruncate = SEED_TABLES.filter((t) => names.has(t));
      console.log(`--reset: truncating ${toTruncate.join(', ')}`);
      if (toTruncate.length > 0) {
        await client.query(`TRUNCATE ${toTruncate.join(', ')} RESTART IDENTITY CASCADE`);
      }
    }

    const counts = plannedCounts();
    console.log(JSON.stringify({ seeding: counts }));

    const rand = seededRandom(SEED.seed);
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;

    // users + wallets. Every account is what the load client needs it to be: adult-verified (gift
    // and spend both refuse an unverified sender), ACTIVE and PUBLIC (the leaderboard filters on
    // both, so an account that is neither is invisible to the query under test).
    const userRows = [];
    const walletRows = [];
    const balanceByUid = [];
    for (let i = 1; i <= SEED.users; i += 1) {
      const uid = seedUid(i);
      userRows.push([
        uid,
        `Load User ${i}`,
        '',
        '',
        'SA',
        'SA',
        'MALE',
        '1998-01-01',
        27,
        true,
        'VERIFIED',
        'ACTIVE',
        'PUBLIC',
        i % 50 === 0, // is_host: 400 accounts can open a broadcast
        new Date(now - Math.floor(rand() * 300) * day).toISOString()
      ]);
      // The balance has to survive the run: 7% of the mix is a charge, so a lean account turns into
      // 402s and the report measures the seeder, not the server.
      const spent = Math.floor(rand() * 1000);
      const balance = SEED.startBalance - spent;
      walletRows.push([uid, balance, spent]);
      // The ledger history below has to end on exactly this balance: the verifier treats "wallet
      // balance equals its newest ledger entry" as an invariant, and a seeder that fudges it would
      // make every run fail that check for a reason that has nothing to do with the server.
      balanceByUid.push(balance);
    }

    console.log('users');
    await insertRows(
      client,
      'users',
      [
        'uid',
        'display_name',
        'email',
        'phone_number',
        'country',
        'country_code',
        'gender',
        'dob',
        'age_years',
        'age_verified',
        'age_verification_status',
        'status',
        'profile_visibility',
        'is_host',
        'created_at'
      ],
      userRows,
      { batch: SEED.batch }
    );

    console.log('wallet_accounts');
    await insertRows(
      client,
      'wallet_accounts',
      ['uid', 'points_balance', 'total_points_spent'],
      walletRows,
      { batch: SEED.batch }
    );

    // The leaderboard's cost lives in this table: it LEFT JOINs every account to every activity row
    // and sums by type, so the row count is the query's cost.
    console.log(`daily_activity_counters (${counts.daily_activity_counters} rows)`);
    const activityColumns = ['uid', 'day_key', 'activity_type', 'activity_count'];
    let activityBatch = [];
    for (let i = 1; i <= SEED.users; i += 1) {
      const uid = seedUid(i);
      for (let d = 0; d < SEED.activityDays; d += 1) {
        const dayKey = new Date(now - d * day).toISOString().slice(0, 10);
        for (const type of ACTIVITY_TYPES) {
          activityBatch.push([uid, dayKey, type, Math.floor(rand() * 5)]);
        }
        if (activityBatch.length >= 5000) {
          await insertRows(client, 'daily_activity_counters', activityColumns, activityBatch, {
            batch: SEED.batch,
            label: 'daily_activity_counters'
          });
          activityBatch = [];
        }
      }
    }
    if (activityBatch.length > 0) {
      await insertRows(client, 'daily_activity_counters', activityColumns, activityBatch, {
        batch: SEED.batch,
        label: 'daily_activity_counters'
      });
    }

    // Ledger history: 30 entries per account, each a 5-coin gift, with `balance_after` walking down
    // from the seeded balance. The last entry's `balance_after` is the account's balance, which is
    // the invariant the verifier re-checks after a run.
    console.log(`ledger_entries (${counts.ledger_entries} rows)`);
    const ledgerColumns = [
      'entry_uuid',
      'uid',
      'entry_type',
      'bucket',
      'delta',
      'balance_after',
      'idempotency_key',
      'description',
      'created_at'
    ];
    let ledgerBatch = [];
    for (let i = 1; i <= SEED.users; i += 1) {
      const uid = seedUid(i);
      // Walk down from the wallet's own balance plus what these entries are about to take, so the
      // last entry lands on the balance the wallet row carries.
      let balance = balanceByUid[i - 1] + 5 * SEED.ledgerPerUser;
      for (let e = 0; e < SEED.ledgerPerUser; e += 1) {
        const delta = -5;
        balance += delta;
        ledgerBatch.push([
          `load-seed-${uid}-${e}`,
          uid,
          'GIFT_SENT',
          'POINTS',
          delta,
          balance,
          `load_seed_${uid}_${e}`,
          'seeded load history',
          new Date(now - (SEED.ledgerPerUser - e) * 60000).toISOString()
        ]);
      }
      if (ledgerBatch.length >= 5000) {
        await insertRows(client, 'ledger_entries', ledgerColumns, ledgerBatch, {
          batch: SEED.batch,
          label: 'ledger_entries'
        });
        ledgerBatch = [];
      }
    }
    if (ledgerBatch.length > 0) {
      await insertRows(client, 'ledger_entries', ledgerColumns, ledgerBatch, {
        batch: SEED.batch,
        label: 'ledger_entries'
      });
    }

    // Purchases. `iap_transactions` has no index on uid, and the leaderboard sums this table per
    // account - so these rows are part of the cost under test, not decoration.
    console.log(`iap_transactions (${counts.iap_transactions} rows)`);
    const iapRows = [];
    for (let i = 1; i <= SEED.users; i += 1) {
      const uid = seedUid(i);
      for (let p = 0; p < SEED.iapPerUser; p += 1) {
        iapRows.push([
          `load-token-${uid}-${p}`,
          uid,
          'coins_pack_load',
          'coins_pack_load',
          5000,
          0,
          'catalog_usd',
          1,
          true,
          'load_seed'
        ]);
      }
    }
    await insertRows(
      client,
      'iap_transactions',
      [
        'purchase_token',
        'uid',
        'package_id',
        'product_id',
        'coins_credited',
        'amount_micros',
        'amount_source',
        'purchase_state',
        'acknowledged',
        'verification_source'
      ],
      iapRows,
      { batch: SEED.batch }
    );

    // The public gift feed reads this table newest-first with a public flag.
    console.log(`gift_events (${counts.gift_events} rows)`);
    const giftIds = ['gift_rose', 'gift_heart', 'gift_crown', 'gift_diamond'];
    const giftCosts = { gift_rose: 5, gift_heart: 15, gift_crown: 50, gift_diamond: 100 };
    const giftRows = [];
    for (let g = 0; g < SEED.giftEvents; g += 1) {
      const sender = seedUid(1 + Math.floor(rand() * SEED.users));
      const recipient = seedUid(1 + Math.floor(rand() * SEED.users));
      const giftId = giftIds[Math.floor(rand() * giftIds.length)];
      giftRows.push([
        `load-gift-${g}`,
        sender,
        `Load User ${sender.slice(-6)}`,
        recipient,
        `Load User ${recipient.slice(-6)}`,
        giftId,
        giftId,
        giftCosts[giftId],
        true,
        new Date(now - Math.floor(rand() * 7 * day)).toISOString()
      ]);
    }
    await insertRows(
      client,
      'gift_events',
      [
        'id',
        'sender_uid',
        'sender_name',
        'recipient_uid',
        'recipient_name',
        'gift_id',
        'gift_name',
        'coins_cost',
        'is_public',
        'created_at'
      ],
      giftRows,
      { batch: SEED.batch }
    );

    const actual = await client.query(`
      SELECT
        (SELECT count(*) FROM users)::int AS users,
        (SELECT count(*) FROM wallet_accounts)::int AS wallet_accounts,
        (SELECT count(*) FROM daily_activity_counters)::int AS daily_activity_counters,
        (SELECT count(*) FROM ledger_entries)::int AS ledger_entries,
        (SELECT count(*) FROM iap_transactions)::int AS iap_transactions,
        (SELECT count(*) FROM gift_events)::int AS gift_events
    `);
    console.log(
      JSON.stringify(
        {
          ok: true,
          seconds: Math.round((Date.now() - startedAt) / 100) / 10,
          rows: actual.rows[0]
        },
        null,
        2
      )
    );
  } finally {
    client.release();
    await pool.end();
  }
}

if (process.argv[1] && process.argv[1].endsWith('seed.mjs')) {
  main().catch((err) => {
    console.error('Seed failed:', err?.message || err);
    process.exitCode = 1;
  });
}
