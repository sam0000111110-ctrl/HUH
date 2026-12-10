// The gift catalog is admin-edited data and the Postgres store used to keep a copy of it on the
// instance. Two backend instances share one database, so an admin raising a price through one of them
// left the other selling the old price until it restarted.
//
// The sibling test, giftCatalogInstances.test.js, proves this against a real database. That one skips
// whenever no Postgres is configured, which is every ordinary run - so the fix would be proven only
// in CI. This one drives the same class through a stub pool instead: the store's own queries run
// against an in-memory table, so the suite covers the cross-instance read on every run, and the
// Postgres test covers the real transaction.
//
// The stub is a database stand-in, not a shortcut around the code: BEGIN/COMMIT, the catalog read,
// the delete-and-insert replace and the audit insert all go through the store's real methods.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PostgresLedgerStore } from '../src/ledgerStore.js';

/** A pool that answers the handful of statements the catalog path issues, over one shared table. */
function stubPool(rows = []) {
  const state = {
    catalog: rows.map((r) => ({ ...r })),
    audit: []
  };
  const query = async (text, params = []) => {
    const q = String(text).trim();
    if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') return { rowCount: 0, rows: [] };
    // The replace takes the table lock before it reads anything, so a second replace queues instead
    // of colliding on the primary key. A stub has one caller and nothing to serialize, so the lock is
    // acknowledged and does nothing here; the real one is exercised against a database by
    // giftCatalogInstances.test.js.
    if (q.startsWith('LOCK TABLE gift_catalog')) return { rowCount: 0, rows: [] };
    if (q.startsWith('SELECT gift_id, name_ar')) {
      return { rowCount: state.catalog.length, rows: state.catalog.map((r) => ({ ...r })) };
    }
    if (q.startsWith('SELECT gift_id FROM gift_catalog')) {
      return { rowCount: state.catalog.length, rows: state.catalog.map((r) => ({ gift_id: r.gift_id })) };
    }
    if (q.startsWith('SELECT gift_id, COUNT(*)::int')) {
      // The replace counts the past gifts that point at each dropped id. This stub has no gift_events
      // table, so the answer is "none", which is the shape a fresh database gives.
      return { rowCount: 0, rows: [] };
    }
    if (q.startsWith('DELETE FROM gift_catalog')) {
      const n = state.catalog.length;
      state.catalog = [];
      return { rowCount: n, rows: [] };
    }
    if (q.startsWith('INSERT INTO gift_catalog')) {
      const [gift_id, name_ar, name_en, emoji, coins_cost, tier, animation_key, sound_key, sort_order, is_active] = params;
      state.catalog.push({ gift_id, name_ar, name_en, emoji, coins_cost, tier, animation_key, sound_key, sort_order, is_active });
      return { rowCount: 1, rows: [] };
    }
    if (q.startsWith('INSERT INTO audit_logs')) {
      state.audit.push({ params });
      return { rowCount: 1, rows: [] };
    }
    throw new Error(`stubPool: unexpected statement: ${q.slice(0, 80)}`);
  };
  return {
    state,
    async connect() {
      return { query, release() {} };
    },
    async query(text, params) {
      return query(text, params);
    }
  };
}

const SEED = [
  { gift_id: 'gift_rose', name_ar: 'وردة حمراء', name_en: 'Red Rose', emoji: '🌹', coins_cost: 5, tier: 'STANDARD', animation_key: 'gift_rose', sound_key: 'gift_rose', sort_order: 10, is_active: true },
  { gift_id: 'gift_crown', name_ar: 'تاج الملوك', name_en: 'Royal Crown', emoji: '👑', coins_cost: 50, tier: 'PREMIUM', animation_key: 'gift_crown', sound_key: 'gift_crown', sort_order: 30, is_active: true }
];

const store = (pool) => new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test' } });

test('a gift price changed by one instance is what another instance prices', async () => {
  const pool = stubPool(SEED);
  const instanceA = store(pool);
  const instanceB = store(pool);

  // B reads first, so whatever it keeps is the state from before the admin's change.
  const before = await instanceB.getGiftCatalog({ includeInactive: true });
  assert.equal(before.length, 2, 'the catalog has rows');
  const raised = before[0].coinsCost + 50;

  await instanceA.replaceGiftCatalog(
    before.map((g) => ({ ...g, coinsCost: g.giftId === before[0].giftId ? raised : g.coinsCost })),
    { actorUid: 'admin_1' }
  );

  const after = await instanceB.getGiftCatalog({ includeInactive: true });
  const seen = after.find((g) => g.giftId === before[0].giftId);
  assert.equal(seen.coinsCost, raised, `${before[0].giftId} must be ${raised} on the other instance, not the ${before[0].coinsCost} it loaded at boot`);
});

test('a second replace is visible too, so the read is per use and not a one-time refresh', async () => {
  const pool = stubPool(SEED);
  const instanceA = store(pool);
  const instanceB = store(pool);

  await instanceB.getGiftCatalog({ includeInactive: true });
  const first = await instanceA.getGiftCatalog({ includeInactive: true });
  await instanceA.replaceGiftCatalog(
    first.map((g) => ({ ...g, coinsCost: g.giftId === 'gift_crown' ? 300 : g.coinsCost })),
    { actorUid: 'admin_2' }
  );
  const afterFirst = await instanceB.getGiftCatalog({ includeInactive: true });
  assert.equal(afterFirst.find((g) => g.giftId === 'gift_crown').coinsCost, 300, 'the first replace reached B');

  const second = await instanceA.getGiftCatalog({ includeInactive: true });
  await instanceA.replaceGiftCatalog(
    second.map((g) => ({ ...g, coinsCost: g.giftId === 'gift_crown' ? 500 : g.coinsCost })),
    { actorUid: 'admin_2' }
  );
  const afterSecond = await instanceB.getGiftCatalog({ includeInactive: true });
  assert.equal(afterSecond.find((g) => g.giftId === 'gift_crown').coinsCost, 500,
    'and so did the second, which a copy refreshed once would have missed');
});

test('the price a send charges comes from the replaced rows, not from the listing', async () => {
  const pool = stubPool(SEED);
  const instanceA = store(pool);
  const instanceB = store(pool);

  // B reads the catalog, then A reprices the rose. getGiftCatalog is only half of it: the number a
  // send actually charges comes from _resolveGiftForPriceTx, so an implementation that refreshed the
  // listing and kept a copy for pricing would pass every other case here and still charge the old
  // price. This case drives the pricing path itself, with the stub pool standing in for the client.
  await instanceB.getGiftCatalog({ includeInactive: true });
  const current = await instanceA.getGiftCatalog({ includeInactive: true });
  const oldPrice = current.find((g) => g.giftId === 'gift_rose').coinsCost;
  const raised = oldPrice + 50;
  // B prices the rose before A reprices it. That call matters: a copy memoised inside the price path
  // alone would prime here with the old rows, so the refusal below has to discriminate rather than
  // pass because the price path happened to be asked for the first time after the replace.
  const primed = await instanceB._resolveGiftForPriceTx(pool, { giftId: 'gift_rose', coinsCost: oldPrice });
  assert.equal(primed.coinsCost, oldPrice, 'B prices the old row before the admin changes it');
  await instanceA.replaceGiftCatalog(
    current.map((g) => (g.giftId === 'gift_rose' ? { ...g, coinsCost: raised } : g)),
    { actorUid: 'admin_price' }
  );

  await assert.rejects(
    () => instanceB._resolveGiftForPriceTx(pool, { giftId: 'gift_rose', coinsCost: oldPrice }),
    (err) => {
      assert.equal(err.code, 'GIFT_PRICE_MISMATCH', `the old price must be refused, got ${err.code || err.name}: ${err.message}`);
      assert.equal(err.details?.expectedCoinsCost, raised, 'and the refusal names the price the catalog now holds');
      return true;
    }
  );
  const gift = await instanceB._resolveGiftForPriceTx(pool, { giftId: 'gift_rose', coinsCost: raised });
  assert.equal(gift.coinsCost, raised, `the charge must be the new price ${raised}, not the ${oldPrice} B loaded at boot`);
});

test('a gift id dropped by one instance is gone for an instance that read the old list', async () => {
  const pool = stubPool(SEED);
  const instanceA = store(pool);
  const instanceB = store(pool);

  const beforeB = await instanceB.getGiftCatalog({ includeInactive: true });
  assert.ok(beforeB.some((g) => g.giftId === 'gift_crown'), 'B saw the crown before the drop');

  await instanceA.replaceGiftCatalog(beforeB.filter((g) => g.giftId !== 'gift_crown'), { actorUid: 'admin_3' });

  const afterB = await instanceB.getGiftCatalog({ includeInactive: true });
  assert.ok(!afterB.some((g) => g.giftId === 'gift_crown'), 'the dropped id is gone on the other instance, not cached there');
});
