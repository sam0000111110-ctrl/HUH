// F8. `gift_events.stream_id` was written by every gift sent inside a room and read by nothing, so a
// broadcast had no coin total that outlived it: the only number was the realtime engine's in-memory
// `diamondsReceived`, which starts at zero again after a restart and disappears with the room. The
// public feed also stopped at 50 rows with no way past them, so a busy stream's feed just ended.
//
// What this pins: a per-stream total built from the rows the ledger wrote (coins, gifts, distinct
// senders, top gifts, coins per recipient), a feed that can be filtered to one room and paged past
// one page, and the two stores answering the same numbers for the same gifts.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { MemoryLedgerStore, PostgresLedgerStore, MAX_GIFT_FEED_LIMIT, MAX_GIFT_FEED_PAGE, MAX_TRACKED_STREAM_TOTALS } from '../src/ledgerStore.js';
import { restoreShippedGiftCatalog } from './helpers/giftCatalog.js';
import { runMigrations } from '../src/migrator.js';

const BASE_MS = Date.UTC(2026, 0, 10, 20, 0, 0);

async function makeMemoryStore() {
  const clock = { value: BASE_MS };
  const store = new MemoryLedgerStore({ nowProvider: () => clock.value });
  for (const uid of ['fan_1', 'fan_2', 'host_1', 'host_2']) {
    await store.ensureUser({ uid, displayName: uid, email: `${uid}@huh.app` });
    await store.submitAgeVerification({
      uid, displayName: uid, email: `${uid}@huh.app`, dob: '1999-03-15',
      acceptedTermsAt: 1000, acceptedPrivacyAt: 1000
    });
    await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
  }
  for (const uid of ['fan_1', 'fan_2']) {
    await store.creditPlayPurchase({
      uid, packageId: `pkg_${uid}`, productId: 'ayer_coins_100', coinsCredited: 200000,
      priceUsd: 800, purchaseToken: `pt_${uid}`
    });
  }
  return { store, clock };
}

let seq = 0;
async function gift(store, { senderUid = 'fan_1', recipientUid = 'host_1', giftId = 'gift_rose', streamId = null } = {}) {
  seq += 1;
  return store.sendGiftAtomic({
    senderUid,
    recipientUid,
    giftId,
    idempotencyKey: `stream_${seq}_${Math.random().toString(36).slice(2)}`,
    streamId
  });
}

test('a stream keeps its own coin total, built from the gifts filed against it', async () => {
  const { store, clock } = await makeMemoryStore();
  // The charge, not the catalog price: a rank discount means a gift can cost the sender less than
  // the list price, and the total has to be the coins the ledger actually moved.
  const rose = (await gift(store, { streamId: 'stream_a', giftId: 'gift_rose' })).coinsCost;
  clock.value = BASE_MS + 1000;
  const heart1 = (await gift(store, { streamId: 'stream_a', giftId: 'gift_heart' })).coinsCost;
  clock.value = BASE_MS + 2000;
  const heart2 = (await gift(store, { streamId: 'stream_a', giftId: 'gift_heart', senderUid: 'fan_2' })).coinsCost;
  clock.value = BASE_MS + 3000;
  const crown = (await gift(store, { streamId: 'stream_b', giftId: 'gift_crown' })).coinsCost;
  clock.value = BASE_MS + 4000;
  await gift(store, { giftId: 'gift_diamond' });                           // no room at all

  const a = await store.getStreamGiftTotals({ streamId: 'stream_a' });
  assert.equal(a.coinsTotal, rose + heart1 + heart2, 'coins of the gifts filed against this room, and only those');
  assert.equal(a.giftCount, 3);
  assert.equal(a.uniqueSenders, 2, 'fan_1 sent two of them');
  assert.equal(a.firstGiftAtMs, BASE_MS);
  assert.equal(a.lastGiftAtMs, BASE_MS + 2000);
  assert.deepEqual(a.topGifts.map((g) => [g.giftId, g.count, g.coins]), [['gift_heart', 2, heart1 + heart2], ['gift_rose', 1, rose]]);
  assert.deepEqual(a.recipients.map((r) => [r.uid, r.gifts, r.coins]), [['host_1', 3, rose + heart1 + heart2]]);

  const b = await store.getStreamGiftTotals({ streamId: 'stream_b' });
  assert.equal(b.coinsTotal, crown);
  assert.equal(b.giftCount, 1);

  const none = await store.getStreamGiftTotals({ streamId: 'stream_missing' });
  assert.deepEqual(
    [none.coinsTotal, none.giftCount, none.uniqueSenders, none.topGifts, none.recipients],
    [0, 0, 0, [], []],
    'a room with no gifts is zeroes, not null'
  );
});

test('the total is not read off the display log, which is trimmed at 5000 rows', async () => {
  const { store } = await makeMemoryStore();
  await gift(store, { streamId: 'stream_a' });
  await gift(store, { streamId: 'stream_a' });
  // The trim drops the oldest display rows; the total has to survive it, or a long stream's own
  // total shrinks as the stream goes on.
  store.giftEvents.length = 0;
  const a = await store.getStreamGiftTotals({ streamId: 'stream_a' });
  assert.equal(a.coinsTotal, 10);
  assert.equal(a.giftCount, 2);
});

test('the feed pages past one page, filtered to a room, with no row lost or repeated', async () => {
  const { store, clock } = await makeMemoryStore();
  for (let i = 0; i < 60; i += 1) {
    clock.value = BASE_MS + i * 10;
    await gift(store, { streamId: 'stream_a' });
  }
  clock.value = BASE_MS + 10000;
  await gift(store, { streamId: 'stream_b' });

  const first = await store.listGiftFeedPage({ limit: 25, streamId: 'stream_a' });
  assert.equal(first.gifts.length, 25, 'more than the old 50-row cap is reachable one page at a time');
  assert.ok(first.nextCursor, 'a full page carries a cursor');
  const second = await store.listGiftFeedPage({ limit: 25, streamId: 'stream_a', before: first.nextCursor });
  const third = await store.listGiftFeedPage({ limit: 25, streamId: 'stream_a', before: second.nextCursor });
  assert.equal(second.gifts.length, 25);
  assert.equal(third.gifts.length, 10);
  assert.equal(third.nextCursor, null, 'the last page says there is nothing older');

  const seen = [...first.gifts, ...second.gifts, ...third.gifts].map((g) => g.id);
  assert.equal(seen.length, 60);
  assert.equal(new Set(seen).size, 60, 'no gift is returned twice');
  assert.ok([...first.gifts, ...second.gifts, ...third.gifts].every((g) => g.streamId === 'stream_a'));

  // A caller that sends no cursor sees the ceiling it always saw: 50 rows and a cursor, not 60 rows.
  const firstPage = await store.listGiftFeedPage({ limit: 60, streamId: 'stream_a' });
  assert.equal(firstPage.gifts.length, MAX_GIFT_FEED_LIMIT, 'the first page is bounded where it always was');
  assert.ok(firstPage.nextCursor, 'and it says how to continue');
  // Paging callers may ask for more than that, up to the page ceiling.
  const paged = await store.listGiftFeedPage({ limit: 60, streamId: 'stream_a', before: firstPage.nextCursor });
  assert.equal(paged.gifts.length, 10);
  const wide = await store.listGiftFeedPage({ limit: MAX_GIFT_FEED_PAGE + 500, streamId: 'stream_a', before: firstPage.nextCursor });
  assert.equal(wide.gifts.length, 10, 'a page is still bounded, and asking for more just bounds it');
  const noParams = await store.listGiftFeedPage({ streamId: 'stream_a' });
  assert.equal(noParams.gifts.length, 20, 'and no limit at all is still the default 20');
});

test('paging stays whole when every gift lands in the same millisecond', async () => {
  // The clock never moves, so all 60 rows share one instant: the cursor has to be the row, not the
  // time, or the tie group is either repeated on every page or skipped entirely.
  const { store } = await makeMemoryStore();
  for (let i = 0; i < 60; i += 1) {
    await gift(store, { streamId: 'stream_tie' });
  }
  const first = await store.listGiftFeedPage({ limit: 25, streamId: 'stream_tie' });
  const second = await store.listGiftFeedPage({ limit: 25, streamId: 'stream_tie', before: first.nextCursor });
  const third = await store.listGiftFeedPage({ limit: 25, streamId: 'stream_tie', before: second.nextCursor });
  assert.deepEqual([first.gifts.length, second.gifts.length, third.gifts.length], [25, 25, 10]);
  assert.equal(third.nextCursor, null);
  const ids = [...first.gifts, ...second.gifts, ...third.gifts].map((g) => g.id);
  assert.equal(new Set(ids).size, 60, 'every gift exactly once, though every one shares an instant');
  assert.equal(new Set([...first.gifts, ...second.gifts, ...third.gifts].map((g) => g.createdAtMs)).size, 1);
});

test('a cursor whose row has been trimmed returns an empty page', async () => {
  // The display log is capped at 5,000 rows, so a slow pager can hold a cursor for a row that is no
  // longer there. The fallback is the instant comparison, the same one Postgres applies for the same
  // cursor, and for a trimmed cursor it returns nothing - everything older has been trimmed too - so
  // the caller sees the end of the feed rather than a page that repeats or skips the tie group.
  const { store, clock } = await makeMemoryStore();
  for (let i = 0; i < 5; i += 1) {
    clock.value = BASE_MS + i * 1000;   // distinct instants, so a time-based fallback would answer
    await gift(store, { streamId: 'stream_trim' });
  }
  const first = await store.listGiftFeedPage({ limit: 2, streamId: 'stream_trim' });
  assert.ok(first.nextCursor);
  store.giftEvents.length = 0;   // the trim, as it would fall on an old page
  const afterTrim = await store.listGiftFeedPage({ limit: 2, streamId: 'stream_trim', before: first.nextCursor });
  assert.deepEqual(afterTrim.gifts, [], 'nothing older that this log can show');
  assert.equal(afterTrim.nextCursor, null, 'and it does not offer a cursor it cannot honour');
});

test('the host of a recorded broadcast session is answerable after the room is gone', async () => {
  const { store } = await makeMemoryStore();
  await store.recordBroadcastSession({
    streamId: 'stream_a', hostUid: 'host_1', startedAtMs: BASE_MS, endedAtMs: BASE_MS + 600_000
  });
  assert.equal(await store.getBroadcastSessionHost({ streamId: 'stream_a' }), 'host_1');
  assert.equal(await store.getBroadcastSessionHost({ streamId: 'stream_missing' }), null);
});

// Nothing writes `is_public = false` yet, and that is the reason this is pinned now rather than later:
// the totals answer a public question, so the day a private gift exists it must be in neither the feed
// nor the total. The two have to agree by construction, not by two filters that happen to match today.
test('a private gift is in neither the feed nor the stream total', async () => {
  const { store, clock } = await makeMemoryStore();
  clock.value = BASE_MS;
  await gift(store, { streamId: 'stream_p', giftId: 'gift_rose' });
  clock.value = BASE_MS + 1000;
  store._recordGiftEventSync({
    senderUid: 'fan_2', recipientUid: 'host_1', giftId: 'gift_heart', giftName: 'قلب نيون',
    coinsCost: 15, streamId: 'stream_p', isPublic: false
  });

  const page = await store.listGiftFeedPage({ streamId: 'stream_p' });
  const totals = await store.getStreamGiftTotals({ streamId: 'stream_p' });
  assert.equal(page.gifts.length, 1, 'the feed shows the public gift and not the private one');
  assert.equal(totals.giftCount, 1, 'and the total counts the same one gift');
  assert.equal(totals.uniqueSenders, 1, 'the private gift does not add its sender');
  assert.deepEqual(totals.topGifts.map((g) => g.giftId), ['gift_rose'], 'and does not appear in the top gifts');
  assert.equal(
    totals.coinsTotal,
    page.gifts.reduce((n, g) => n + g.coinsCost, 0),
    'the total is exactly the coins the feed shows'
  );
});

// The memory store keeps a bounded map of stream totals and drops the least recently updated stream
// when it is full. Nothing about the figure it answers afterwards looks different from a whole one, so
// the figure has to carry its own warning. Without that, a room that was quiet long enough comes back
// reporting a total built from the gifts after its eviction and reads as the room's whole history.
test('a total the cap has thrown away says it is not the whole one', async () => {
  const { store, clock } = await makeMemoryStore();
  clock.value = BASE_MS;
  await gift(store, { streamId: 'stream_quiet', giftId: 'gift_rose' });

  const before = await store.getStreamGiftTotals({ streamId: 'stream_quiet' });
  assert.equal(before.complete, true, 'a stream the cap still holds answers with a whole total');
  assert.equal(before.giftCount, 1);

  // Fill the map past its cap with other rooms until this one is the least recently updated.
  for (let i = 0; i <= MAX_TRACKED_STREAM_TOTALS; i += 1) {
    clock.value = BASE_MS + 1000 + i;
    store._recordGiftEventSync({
      senderUid: 'fan_1', recipientUid: 'host_1', giftId: 'gift_rose', giftName: 'وردة حمراء',
      coinsCost: 5, streamId: `stream_other_${i}`, isPublic: true
    });
  }

  const evicted = await store.getStreamGiftTotals({ streamId: 'stream_quiet' });
  assert.equal(evicted.giftCount, 0, 'the cap dropped the room, so nothing is left to count');
  assert.equal(evicted.complete, false, 'and the empty answer is marked partial, not whole');

  // Gifting it again rebuilds a real total, and it is still only the gifts from here on.
  clock.value = BASE_MS + 5000;
  await gift(store, { streamId: 'stream_quiet', giftId: 'gift_rose' });
  const rebuilt = await store.getStreamGiftTotals({ streamId: 'stream_quiet' });
  assert.equal(rebuilt.giftCount, 1, 'the rebuilt total counts the new gift');
  assert.equal(rebuilt.coinsTotal, 5);
  assert.equal(rebuilt.complete, false, 'and still says the earlier gifts are not in it');

  const other = await store.getStreamGiftTotals({ streamId: `stream_other_${MAX_TRACKED_STREAM_TOTALS}` });
  assert.equal(other.complete, true, 'a stream the cap is holding is unaffected');
  assert.equal(other.giftCount, 1);
});

// The set exists to label what the map dropped, so it must not outgrow the map: a set that grows with
// every eviction is the slow leak the cap was written to stop, just moved one field over.
test('the set of evicted ids cannot outgrow the map it annotates', async () => {
  const { store, clock } = await makeMemoryStore();
  const writes = MAX_TRACKED_STREAM_TOTALS * 3;
  for (let i = 0; i < writes; i += 1) {
    clock.value = BASE_MS + i;
    store._recordGiftEventSync({
      senderUid: 'fan_1', recipientUid: 'host_1', giftId: 'gift_rose', giftName: 'وردة حمراء',
      coinsCost: 5, streamId: `stream_bulk_${i}`, isPublic: true
    });
  }
  assert.equal(store.streamGiftTotals.size, MAX_TRACKED_STREAM_TOTALS, 'the map is at its cap');
  assert.ok(
    store.streamGiftTotalsEvicted.size <= MAX_TRACKED_STREAM_TOTALS,
    `the evicted set holds ${store.streamGiftTotalsEvicted.size} ids against a cap of ${MAX_TRACKED_STREAM_TOTALS}`
  );
  assert.equal(
    store.streamGiftTotalsEvicted.has('stream_bulk_0'), false,
    'the first room evicted has been forgotten by the set too, oldest first'
  );
  assert.equal(
    store.streamGiftTotalsEvicted.has(`stream_bulk_${writes - MAX_TRACKED_STREAM_TOTALS - 1}`), true,
    'and the most recent eviction is still marked'
  );
});

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skipPg = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

// One connection and one schema for the file. A PGlite socket server serves a single connection, and
// it ignores the database name in the connection string (every connection lands in `postgres`), so a
// "fresh database" per case is not available here: each run uses its own ids instead.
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

test('postgres: the same gifts give the same totals and the same pages as the memory store', { skip: skipPg, timeout: 180_000 }, async () => {
  const tag = Math.random().toString(36).slice(2, 8);
  const pool = pgPool();
  await ensureSchema(pool);
  const store = new PostgresLedgerStore({
    pool,
    env: { NODE_ENV: 'test', BANK_ENCRYPTION_KEY: 'k'.repeat(32), PAYOUT_SETTLEMENT_HOLD_HOURS: '0', FIRST_PURCHASE_BONUS_PERCENT: '0' }
  });
  // The shipped catalog, set here rather than assumed: this database is shared with every other file
  // in the postgres-money job, and giftCatalogReplaceGuard drops gifts from it to prove a replace is
  // destructive. Asking for the list this test prices from is also what makes the parity claim mean
  // something, since the memory store prices from the same list.
  await restoreShippedGiftCatalog(store, `admin_${tag}`);
  const verify = async (uid) => {
    await store.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
    await store.reviewAgeVerification({ reviewerUid: `admin_${tag}`, targetUid: uid, decision: 'APPROVED' });
  };
  const fan1 = `fan1_${tag}`;
  const fan2 = `fan2_${tag}`;
  const host1 = `host1_${tag}`;
  for (const uid of [fan1, fan2, host1]) {
    await verify(uid);
    await store.adminSetUserRolesAndCommission({ reviewerUid: `admin_${tag}`, reviewerAdminRole: 'SUPER_ADMIN', targetUid: uid, isHost: uid === host1 });
  }
  for (const uid of [fan1, fan2]) {
    await store.creditPlayPurchase({ uid, packageId: `pkg_${uid}`, productId: 'ayer_coins_100', coinsCredited: 200000, priceUsd: 800, purchaseToken: `pt_${uid}` });
  }

  // The index the two reads need. Without it both walk the table inside the request.
  const idx = await pool.query(`SELECT indexname FROM pg_indexes WHERE tablename = 'gift_events'`);
  assert.ok(
    idx.rows.some((r) => r.indexname === 'idx_gift_events_stream'),
    'migration 045 lands the (stream_id, created_at DESC) index'
  );

  const streamA = `pg_stream_a_${tag}`;
  const streamB = `pg_stream_b_${tag}`;
  const send = (opts) => gift(store, { ...opts, recipientUid: host1 });
  const rose = (await send({ senderUid: fan1, streamId: streamA, giftId: 'gift_rose' })).coinsCost;
  const heart1 = (await send({ senderUid: fan1, streamId: streamA, giftId: 'gift_heart' })).coinsCost;
  const heart2 = (await send({ senderUid: fan2, streamId: streamA, giftId: 'gift_heart' })).coinsCost;
  await send({ senderUid: fan1, streamId: streamB, giftId: 'gift_crown' });
  await send({ senderUid: fan1, giftId: 'gift_diamond' });   // no room at all

  const a = await store.getStreamGiftTotals({ streamId: streamA });
  assert.equal(a.coinsTotal, rose + heart1 + heart2);
  assert.equal(a.giftCount, 3);
  assert.equal(a.uniqueSenders, 2);
  assert.deepEqual(a.topGifts.map((g) => [g.giftId, g.count, g.coins]), [['gift_heart', 2, heart1 + heart2], ['gift_rose', 1, rose]]);
  assert.deepEqual(a.recipients.map((r) => [r.uid, r.gifts, r.coins]), [[host1, 3, rose + heart1 + heart2]]);
  assert.ok(a.firstGiftAtMs > 0 && a.lastGiftAtMs >= a.firstGiftAtMs);
  assert.equal(a.complete, true, 'and it answers a whole total here, the same as the memory store would');

  const pageStream = `pg_page_${tag}`;
  for (let i = 0; i < 60; i += 1) {
    await send({ senderUid: fan1, streamId: pageStream, giftId: 'gift_rose' });
  }
  const unpaged = await store.listGiftFeedPage({ limit: 80, streamId: pageStream });
  assert.equal(unpaged.gifts.length, MAX_GIFT_FEED_LIMIT, 'the first page keeps the ceiling it always had');
  const first = await store.listGiftFeedPage({ limit: 25, streamId: pageStream });
  const second = await store.listGiftFeedPage({ limit: 25, streamId: pageStream, before: first.nextCursor });
  const third = await store.listGiftFeedPage({ limit: 25, streamId: pageStream, before: second.nextCursor });
  assert.deepEqual([first.gifts.length, second.gifts.length, third.gifts.length], [25, 25, 10]);
  assert.equal(third.nextCursor, null);
  const seen = [...first.gifts, ...second.gifts, ...third.gifts].map((g) => g.id);
  assert.equal(new Set(seen).size, 60, 'no gift is returned twice, including across equal timestamps');

  await store.recordBroadcastSession({ streamId: streamA, hostUid: host1, startedAtMs: Date.now() - 60_000, endedAtMs: Date.now() });
  assert.equal(await store.getBroadcastSessionHost({ streamId: streamA }), host1);
});

test('postgres: a private gift is in neither the feed nor the stream total', { skip: skipPg, timeout: 180_000 }, async () => {
  const tag = Math.random().toString(36).slice(2, 8);
  const pool = pgPool();
  await ensureSchema(pool);
  const store = new PostgresLedgerStore({
    pool,
    env: { NODE_ENV: 'test', BANK_ENCRYPTION_KEY: 'k'.repeat(32), PAYOUT_SETTLEMENT_HOLD_HOURS: '0', FIRST_PURCHASE_BONUS_PERCENT: '0' }
  });
  // Written straight into the table, because nothing in the API can make a private gift yet: that is
  // the point of pinning it before the feature exists.
  const streamId = `pg_private_${tag}`;
  await pool.query(
    `INSERT INTO gift_events (id, sender_uid, sender_name, recipient_uid, recipient_name, gift_id, gift_name, coins_cost, stream_id, is_public, created_at)
     VALUES ($1,'fan_1','fan_1','host_1','host_1','gift_rose','وردة حمراء',5,$3,TRUE, NOW() - INTERVAL '1 second'),
            ($2,'fan_2','fan_2','host_1','host_1','gift_heart','قلب نيون',15,$3,FALSE, NOW())`,
    [`pg_gift_public_${tag}`, `pg_gift_private_${tag}`, streamId]
  );

  const page = await store.listGiftFeedPage({ streamId });
  const totals = await store.getStreamGiftTotals({ streamId });
  assert.equal(page.gifts.length, 1, 'the feed shows the public gift and not the private one');
  assert.equal(totals.giftCount, 1, 'and the total counts the same one gift');
  assert.equal(totals.uniqueSenders, 1, 'the private gift does not add its sender');
  assert.deepEqual(totals.topGifts.map((g) => g.giftId), ['gift_rose'], 'and does not appear in the top gifts');
  assert.equal(
    totals.coinsTotal,
    page.gifts.reduce((n, g) => n + g.coinsCost, 0),
    'the total is exactly the coins the feed shows'
  );
  assert.equal(totals.complete, true, 'and Postgres answers a whole total, because it keeps the history');
  await pool.query(`DELETE FROM gift_events WHERE stream_id = $1`, [streamId]);
});
