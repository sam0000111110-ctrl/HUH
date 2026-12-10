// What a gift is when the writer does not say. Until this head both stores answered "public": the
// Postgres INSERT named nine columns and left the visibility column to its default TRUE, and the memory
// writer's parameter defaulted to true. A writer that forgot the column therefore published a gift, and
// the feed and the per-stream totals would show coins a sender meant to keep.
//
// Now the default is private in both stores and both shipped paths say what they mean instead of leaning
// on it: the memory gift path passes isPublic: true and the Postgres INSERT names the column with TRUE.
// So the behaviour of a gift sent through the app is unchanged - that is what the parity case in
// streamGiftTotals.test.js pins - and what changes is the answer to a writer that says nothing.
//
// This file is the second half: a row written without the column, in either store, is not published.
// Red-before is migration 046: drop it and the Postgres case below reddens, because the row lands TRUE.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { MemoryLedgerStore, PostgresLedgerStore } from '../src/ledgerStore.js';
import { runMigrations } from '../src/migrator.js';

const BASE_MS = Date.UTC(2026, 0, 10, 20, 0, 0);

test('a gift the memory store writes without a visibility is private', async () => {
  const clock = { value: BASE_MS };
  const store = new MemoryLedgerStore({ nowProvider: () => clock.value });
  await store.ensureUser({ uid: 'fan_1', displayName: 'fan_1', email: 'fan_1@huh.app' });
  await store.ensureUser({ uid: 'host_1', displayName: 'host_1', email: 'host_1@huh.app' });
  store._recordGiftEventSync({
    senderUid: 'fan_1', recipientUid: 'host_1', giftId: 'gift_rose', giftName: 'وردة حمراء',
    coinsCost: 5, streamId: 'stream_d'
  });

  const page = await store.listGiftFeedPage({ streamId: 'stream_d' });
  const totals = await store.getStreamGiftTotals({ streamId: 'stream_d' });
  const profile = await store.getPublicProfile('host_1');
  assert.equal(page.gifts.length, 0, 'the feed does not show it');
  assert.equal(totals.giftCount, 0, 'the stream total does not count it');
  assert.equal(profile.giftsReceivedCount, 0, 'the profile does not count it');
  assert.equal(profile.recentGifts.length, 0, 'and does not list it');
});

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skipPg = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

let sharedPool = null;
let schemaOnce = null;
function pgPool() {
  if (!sharedPool) sharedPool = new pg.Pool({ connectionString: URL_DB, max: 1 });
  return sharedPool;
}
function ensureSchema(pool) {
  if (!schemaOnce) schemaOnce = runMigrations(pool);
  return schemaOnce;
}
test.after(async () => {
  if (sharedPool) await sharedPool.end().catch(() => {});
});

test('a gift the Postgres store writes without the column is private', { skip: skipPg, timeout: 180_000 }, async () => {
  const tag = Math.random().toString(36).slice(2, 8);
  const pool = pgPool();
  await ensureSchema(pool);
  const store = new PostgresLedgerStore({
    pool,
    env: { NODE_ENV: 'test', BANK_ENCRYPTION_KEY: 'k'.repeat(32), PAYOUT_SETTLEMENT_HOLD_HOURS: '0', FIRST_PURCHASE_BONUS_PERCENT: '0' }
  });
  const fan = `fan_dv_${tag}`;
  const host = `host_dv_${tag}`;
  await store.ensureUser({ uid: fan, displayName: fan, email: `${fan}@huh.app` });
  await store.ensureUser({ uid: host, displayName: host, email: `${host}@huh.app` });

  // Nine columns, no visibility: the shape a writer that has not been updated would use.
  const streamId = `pg_default_${tag}`;
  await pool.query(
    `INSERT INTO gift_events (id, sender_uid, sender_name, recipient_uid, recipient_name, gift_id, gift_name, coins_cost, stream_id)
     VALUES ($1,$2,$2,$3,$3,'gift_rose','وردة حمراء',5,$4)`,
    [`pg_gift_default_${tag}`, fan, host, streamId]
  );
  const row = await pool.query(`SELECT is_public FROM gift_events WHERE id = $1`, [`pg_gift_default_${tag}`]);
  assert.equal(row.rows[0].is_public, false, 'the column default is private, so the row is private');

  const page = await store.listGiftFeedPage({ streamId });
  const totals = await store.getStreamGiftTotals({ streamId });
  const profile = await store.getPublicProfile(host);
  assert.equal(page.gifts.length, 0, 'the feed does not show it');
  assert.equal(totals.giftCount, 0, 'the stream total does not count it');
  assert.equal(profile.giftsReceivedCount, 0, 'the profile does not count it');

  await pool.query(`DELETE FROM gift_events WHERE stream_id = $1`, [streamId]);
});
