// A gift catalog replace is destructive: `PUT /api/admin/gifts` sends the whole list, and every id
// missing from it is deleted. The gifts already sent under a dropped id stay in gift_events pointing
// at an id the catalog no longer has. Two things have to hold for that to be safe, and neither was
// pinned by a test.
//
// 1. A catalog that could duplicate or empty the list is refused before anything is written, and the
//    refusal leaves the stored catalog exactly as it was. normalizeGiftCatalog already refuses a
//    duplicate id, an empty list, more than the cap, and a list with no active gift; this is the test
//    that says so, and that the refusal is not half-applied.
//
// 2. A gift sent before its id was dropped still renders with the name and the price it was sent at,
//    and the money it moved does not move again. gift_events carries its own copy of the name and the
//    price (migration 008 says why), and the revenue split was written into the wallets and the ledger
//    when the gift was sent, so nothing about it is re-derived from the catalog afterwards. What the
//    row loses is the catalog's emoji and animation slot: the app falls back to a generic gift emoji
//    (GiftCatalogMapper.emojiForGiftId) and plays nothing.
//
// The audit row names the dropped ids and how many past gifts point at each, so a drop shows up in
// the trail instead of being visible only by diffing two audit rows.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLedgerStore, MemoryLedgerStore, COINS_PER_USD } from '../src/ledgerStore.js';
import { restoreShippedGiftCatalog } from './helpers/giftCatalog.js';

const URL = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL ? false : 'no Postgres configured (set AUDIT_PG_URL)';
const env = {
  ...process.env,
  DATABASE_URL: URL,
  FIRST_PURCHASE_BONUS_PERCENT: '0',
  RANK_GIFT_DISCOUNT_ENABLED: 'false',
  PAYOUT_SETTLEMENT_HOLD_HOURS: '0'
};
let seq = 0;
const uid = (p) => `${p}_${process.pid}_${Date.now().toString(36)}_${++seq}`;

async function adult(store, u) {
  await store.ensureUser({ uid: u, displayName: u });
  await store.submitAgeVerification({ uid: u, displayName: u, dob: '1990-01-01', acceptedTermsAt: Date.now(), acceptedPrivacyAt: Date.now() });
  await store.reviewAgeVerification({ reviewerUid: 'audit_admin', targetUid: u, decision: 'APPROVED' });
  return u;
}

async function fundedSender(store, coins = 1000) {
  const sender = await adult(store, uid('grs'));
  await store.creditPlayPurchase({
    uid: sender, packageId: 'com.ayer.pkg', productId: 'coins_pack', coinsCredited: coins,
    priceUsd: coins / COINS_PER_USD, purchaseToken: `tok_${sender}`, orderId: `ord_${sender}`,
    purchaseState: 1, acknowledged: true
  });
  return sender;
}

async function earningsOf(store, u) {
  const { wallet } = await store.getWalletSummary(u);
  return Number(wallet.hostEarningsCoins || 0) + Number(wallet.subAgentsEarningsCoins || 0);
}

async function balanceOf(store, u) {
  const { wallet } = await store.getWalletSummary(u);
  return Number(wallet.pointsBalance || 0);
}

/** The ids actually stored, read from the store's own place of record, not from a cached copy. */
async function storedCatalogIds(store) {
  if (store.mode === 'postgres') {
    const { rows } = await store.pool.query('SELECT gift_id FROM gift_catalog ORDER BY gift_id');
    return rows.map((r) => r.gift_id);
  }
  return Array.from(store.giftCatalog.keys()).sort();
}

/** The newest GIFT_CATALOG_REPLACED audit row, from whichever store is under test. */
async function lastCatalogAudit(store) {
  if (store.mode === 'postgres') {
    const { rows } = await store.pool.query(
      `SELECT actor_uid, details FROM audit_logs WHERE action = 'GIFT_CATALOG_REPLACED' ORDER BY id DESC LIMIT 1`
    );
    return rows[0] ? { actorUid: rows[0].actor_uid, details: rows[0].details } : null;
  }
  return store.auditLogs.find((e) => e.action === 'GIFT_CATALOG_REPLACED') || null;
}

for (const [label, makeStore] of [
  ['memory store', () => new MemoryLedgerStore({ env })],
  ['postgres store', () => createLedgerStore(env)]
]) {
  const gated = label === 'postgres store' ? { skip } : {};

  test(`${label}: a catalog that duplicates an id, or carries none, is refused and the stored catalog stays`, gated, async () => {
    const store = await makeStore();
    const before = await storedCatalogIds(store);
    assert.ok(before.length > 0, 'the store starts with a catalog');
    const current = await store.getGiftCatalog({ includeInactive: true });

    await assert.rejects(
      () => store.replaceGiftCatalog([...current, { ...current[0] }], { actorUid: 'admin_dup' }),
      (err) => err.message === 'DUPLICATE_GIFT_ID',
      'two entries with one id must be refused, not one of them kept'
    );
    assert.deepEqual(await storedCatalogIds(store), before, 'a refused duplicate replace must not touch the stored catalog');

    await assert.rejects(
      () => store.replaceGiftCatalog([], { actorUid: 'admin_empty' }),
      (err) => err.message === 'EMPTY_GIFT_CATALOG',
      'an empty list would delete every gift and leave the app with nothing to sell'
    );
    assert.deepEqual(await storedCatalogIds(store), before, 'a refused empty replace must not touch the stored catalog');

    const audit = await lastCatalogAudit(store);
    assert.notEqual(audit?.actorUid, 'admin_dup', 'a refused replace is not an economy change and must not be audited as one');
    assert.notEqual(audit?.actorUid, 'admin_empty', 'a refused replace is not an economy change and must not be audited as one');
  });

  test(`${label}: a gift sent before its id was dropped still renders, and its money does not move again`, gated, async () => {
    const store = await makeStore();
    const sender = await fundedSender(store, 1000);
    const host = await adult(store, uid('grh'));

    const sent = await store.sendGiftAtomic({
      senderUid: sender, recipientUid: host, giftId: 'gift_rocket', coinsCost: 600, idempotencyKey: `gr_${host}`
    });
    assert.equal(sent.coinsCost, 600, 'the gift was charged at the catalog price');
    const earningsBefore = await earningsOf(store, host);
    const balanceBefore = await balanceOf(store, sender);
    assert.ok(earningsBefore > 0, 'the host was paid for the gift');

    const feedBefore = await store.listGiftFeed({ limit: 10 });
    const rowBefore = feedBefore.find((e) => e.giftId === 'gift_rocket');
    assert.ok(rowBefore, 'the sent gift is in the feed');

    // The admin's next save of the catalog does not include the rocket.
    const current = await store.getGiftCatalog({ includeInactive: true });
    await store.replaceGiftCatalog(
      current.filter((g) => g.giftId !== 'gift_rocket'),
      { actorUid: 'admin_drop' }
    );
    assert.ok(!(await storedCatalogIds(store)).includes('gift_rocket'), 'the id is gone from the catalog');

    const feedAfter = await store.listGiftFeed({ limit: 10 });
    const rowAfter = feedAfter.find((e) => e.id === rowBefore.id);
    assert.ok(rowAfter, 'the gift that was already sent is still in the feed');
    assert.equal(rowAfter.giftId, 'gift_rocket', 'it keeps the id it was sent under');
    assert.equal(rowAfter.giftName, rowBefore.giftName, 'the row carries its own name, so a drop cannot blank it');
    assert.equal(rowAfter.coinsCost, 600, 'and its own price, so a drop cannot re-price it');

    assert.equal(await earningsOf(store, host), earningsBefore, 'the host\'s earnings are not re-derived from the catalog');
    assert.equal(await balanceOf(store, sender), balanceBefore, 'and the sender is not charged or refunded by a catalog edit');

    const audit = await lastCatalogAudit(store);
    assert.deepEqual(audit.details.removedGiftIds, ['gift_rocket'], 'the audit row names the dropped id');
    assert.equal(audit.details.removedGiftEventCounts.gift_rocket, 1, 'and how many past gifts point at it');
  });
}

// The count the audit row reports is read to decide whether dropping a gift id is safe, so it has to
// be the gifts that point at the id, not the ones that still fit in the display log. `giftEvents`
// keeps the newest 5000 rows, and the memory store counted that log: a gift sent 5008 times was
// reported as 5000, while Postgres - which counts the whole `gift_events` table - answered 5008. The
// #802 test sent one gift, so it could not see the trim.
test('memory store: a dropped id is counted past the 5000-row feed trim', async () => {
  const store = new MemoryLedgerStore({ env });
  const giftId = 'gift_rose';
  const listCoinsCost = (await store.getGiftCatalog({ includeInactive: true })).find((g) => g.giftId === giftId).coinsCost;
  const sends = 5008;
  const sender = await fundedSender(store, sends * listCoinsCost + 1000);
  const host = await adult(store, uid('grt'));

  for (let i = 0; i < sends; i += 1) {
    await store.sendGiftAtomic({
      senderUid: sender, recipientUid: host, giftId, coinsCost: listCoinsCost, idempotencyKey: `grt_${host}_${i}`
    });
  }
  assert.equal(store.giftEvents.length, 5000, 'the log itself is capped at 5000 rows, which is what made the count wrong');

  const current = await store.getGiftCatalog({ includeInactive: true });
  await store.replaceGiftCatalog(current.filter((g) => g.giftId !== giftId), { actorUid: 'admin_drop_rose' });

  const audit = await lastCatalogAudit(store);
  assert.deepEqual(audit.details.removedGiftIds, [giftId], 'the audit row names the dropped id');
  assert.equal(
    audit.details.removedGiftEventCounts[giftId],
    sends,
    'and every gift that points at it, not only the 5000 rows still in the trimmed log'
  );
});

// Both stores price a send from the catalog as it stands at that moment, so a send naming a dropped
// id is refused by both: the memory store from the catalog it holds, the Postgres store from the
// rows, now that #800 removed the copy it used to keep per instance.
for (const [label, makeStore] of [
  ['memory store', () => new MemoryLedgerStore({ env })],
  ['postgres store', () => createLedgerStore(env)]
]) {
  const gated = label === 'postgres store' ? { skip } : {};

  test(`${label}: a send naming a dropped id is refused and costs the sender nothing`, gated, async () => {
    const store = await makeStore();
    const sender = await fundedSender(store, 1000);
    const host = await adult(store, uid('grx'));

    const current = await store.getGiftCatalog({ includeInactive: true });
    await store.replaceGiftCatalog(current.filter((g) => g.giftId !== 'gift_car'), { actorUid: 'admin_drop_car' });
    const balanceBefore = await balanceOf(store, sender);

    await assert.rejects(
      () => store.sendGiftAtomic({ senderUid: sender, recipientUid: host, giftId: 'gift_car', coinsCost: 300, idempotencyKey: `grdrop_${host}` }),
      (err) => err.code === 'UNKNOWN_GIFT_ID',
      'a gift the catalog no longer lists cannot be bought'
    );
    assert.equal(await balanceOf(store, sender), balanceBefore, 'a refused gift must not take the sender\'s coins');
    assert.equal(await earningsOf(store, host), 0, 'and must not pay the host');
    // Put the dropped id back: this database is shared with every other file in the job, and a file
    // that buys a gift would otherwise find the catalog this test left behind.
    await restoreShippedGiftCatalog(store);
  });
}

// The Postgres store counts the whole `gift_events` table, and that is the only reason its number is
// right. A LIMIT, a visibility filter or a join added to the audit query later would make it wrong in
// exactly the way the memory store was wrong, so this twin asks the table for the figure itself and
// compares it to what the audit row recorded. A modest number of gifts is enough: the count has no
// cap to walk past here, and the 5000-row trim this row is about only exists on the memory store.
test('postgres store: the drop count is the table\'s own count, with no cap or filter in between', { skip }, async () => {
  const store = await createLedgerStore(env);
  const giftId = 'gift_heart';
  const listCoinsCost = (await store.getGiftCatalog({ includeInactive: true })).find((g) => g.giftId === giftId).coinsCost;
  const sends = 12;
  const sender = await fundedSender(store, sends * listCoinsCost + 1000);
  const host = await adult(store, uid('grq'));

  for (let i = 0; i < sends; i += 1) {
    await store.sendGiftAtomic({
      senderUid: sender, recipientUid: host, giftId, coinsCost: listCoinsCost, idempotencyKey: `grq_${host}_${i}`
    });
  }

  // The expected figure, read from the table rather than from the store's audit code. The database is
  // shared with the other files in this suite, so it is the table that says how many rows there are.
  const { rows } = await store.pool.query('SELECT COUNT(*)::int AS n FROM gift_events WHERE gift_id = $1', [giftId]);
  const expected = rows[0].n;
  assert.ok(expected >= sends, 'the gifts this test sent are rows in gift_events');

  const current = await store.getGiftCatalog({ includeInactive: true });
  await store.replaceGiftCatalog(current.filter((g) => g.giftId !== giftId), { actorUid: 'admin_drop_heart' });

  const audit = await lastCatalogAudit(store);
  assert.deepEqual(audit.details.removedGiftIds, [giftId], 'the audit row names the dropped id');
  assert.equal(
    audit.details.removedGiftEventCounts[giftId],
    expected,
    'the audit row counts the table, with no LIMIT, no visibility filter and no join in between'
  );
  await restoreShippedGiftCatalog(store);
});
