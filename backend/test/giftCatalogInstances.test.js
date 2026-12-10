// The gift catalog is admin-edited data. Two backend instances share one database, and an admin
// raises a price through one of them: the other must charge the new price on its next read, not the
// catalog it happened to load at boot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pgSkipReason, pgTestUrl } from './helpers/pgTestConfig.js';
import { waitUntilReplaceIsBlocked } from './helpers/lockBarrier.js';

test('a gift price changed by one instance is what another instance prices', { skip: pgSkipReason(), timeout: 150_000 }, async () => {
  const pg = (await import('pg')).default;
  const { PostgresLedgerStore } = await import('../src/ledgerStore.js');
  const { runMigrations } = await import('../src/migrator.js');
  const base = pgTestUrl();
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  const name = `huh_gift_${process.pid}_${Date.now().toString(36)}`;
  const url = new URL(base);
  url.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: url.toString(), max: 6 });
    await runMigrations(pool);
    const instanceA = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test' } });
    const instanceB = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test' } });

    // B reads first, so whatever it keeps is the state from before the admin's change.
    const before = await instanceB.getGiftCatalog({ includeInactive: true });
    assert.ok(before.length > 0, 'the catalog has rows');
    const target = before[0];
    const raised = target.coinsCost + 50;

    await instanceA.replaceGiftCatalog(
      before.map((g) => ({ ...g, coinsCost: g.giftId === target.giftId ? raised : g.coinsCost })),
      { actorUid: 'admin_1' }
    );

    const after = await instanceB.getGiftCatalog({ includeInactive: true });
    const seen = after.find((g) => g.giftId === target.giftId);
    assert.equal(seen.coinsCost, raised, `${target.giftId} must be ${raised} on the other instance, not the ${target.coinsCost} it loaded at boot`);
  } finally {
    // Close the pool before the drop: a pool still holding connections makes DROP DATABASE wait on
    // them, which is the flake that made a suite look red for a reason nobody could see.
    if (pool) await pool.end().catch(() => {});
    const closer = new pg.Client({ connectionString: base });
    await closer.connect().catch(() => {});
    await closer.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch((err) => { console.error(err.message); });
    await closer.end().catch(() => {});
    // Every client opened here is closed, or the run passes and then hangs: the first version of this
    // test left the setup client connected and the process never exited.
    await admin.end().catch(() => {});
  }
});

// A replace is a delete of every row followed by an insert of the new ones, inside one transaction.
// Two admins saving at once therefore race on the same table, and the guarantee that has to hold is
// that the catalog a reader ends up with is one of the two saves - never a mixture of both, never
// empty, and never a rejection.
//
// The interleaving is forced rather than hoped for. A second transaction deletes the catalog and
// writes its own rows, then holds them uncommitted while this replace starts. That is the window the
// collision lives in: the replace's DELETE can only wait on the rows the other save deleted, and the
// rows the other save inserted are invisible to it, so if nothing serialises the two, the replace
// inserts the same primary keys and gets 23505. With the table lock it waits for the other save,
// then deletes and writes its own rows. Run with the LOCK line removed, this test fails every time;
// the previous version of it started both saves on a cold pool and passed 5 runs out of 5 with the
// bug present, which is why it is written this way.
test('two concurrent replaces leave one of the two catalogs, not a mixture', { skip: pgSkipReason(), timeout: 150_000 }, async () => {
  const pg = (await import('pg')).default;
  const { PostgresLedgerStore } = await import('../src/ledgerStore.js');
  const { runMigrations } = await import('../src/migrator.js');
  const base = pgTestUrl();
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  const name = `huh_giftrace_${process.pid}_${Date.now().toString(36)}`;
  const url = new URL(base);
  url.pathname = `/${name}`;
  let pool = null;
  let inflight = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: url.toString(), max: 6 });
    await runMigrations(pool);
    const instanceB = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test' } });

    const current = await instanceB.getGiftCatalog({ includeInactive: true });
    const kept = current.slice(0, 2).map((g) => ({ ...g, coinsCost: 10 }));
    const other = current.slice(0, 2).map((g) => ({ ...g, coinsCost: 20 }));

    // The other admin's save, held open: it has deleted the catalog and written its own rows and has
    // not committed, so this replace can see neither its rows nor any row to delete.
    inflight = new pg.Client({ connectionString: url.toString() });
    await inflight.connect();
    await inflight.query('BEGIN');
    await inflight.query('DELETE FROM gift_catalog');
    for (const g of other) {
      await inflight.query(
        `INSERT INTO gift_catalog (gift_id, name_ar, name_en, emoji, coins_cost, tier, animation_key, sound_key, sort_order, is_active, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [g.giftId, g.name, g.nameEn, g.emoji, g.coinsCost, g.tier, g.animationKey, g.soundKey, g.sortOrder, g.isActive, 'admin_a']
      );
    }

    const replace = instanceB.replaceGiftCatalog(kept, { actorUid: 'admin_b' });
    // Wait for the replace to be blocked on the held rows rather than for a fixed sleep to pass: on a
    // loaded runner a sleep lets the commit below land first, and then this replace deletes ordinary
    // committed rows and the test passes with the LOCK line removed.
    await waitUntilReplaceIsBlocked(pool, 'gift_catalog', replace, inflight.processID);
    await inflight.query('COMMIT');
    const settled = await Promise.allSettled([replace]);
    // A rejection here is a real failure, not a retryable one: the store retries deadlocks and
    // serialization failures, and a primary-key violation is neither.
    if (settled[0].status === 'rejected') throw settled[0].reason;

    const after = await instanceB.getGiftCatalog({ includeInactive: true });
    const ids = after.map((g) => g.giftId).sort();
    assert.equal(ids.length, 2, 'the catalog is not empty and not doubled');
    assert.deepEqual(ids, kept.map((g) => g.giftId).sort(), 'and it is the same id set both saves wrote');
    const prices = after.map((g) => g.coinsCost);
    assert.ok(
      prices.every((p) => p === 10),
      `the replace that ran second is the catalog, not a mixture with the save it waited on: got ${JSON.stringify(prices)}`
    );
  } finally {
    if (inflight) await inflight.end().catch(() => {});
    if (pool) await pool.end().catch(() => {});
    const closer = new pg.Client({ connectionString: base });
    await closer.connect().catch(() => {});
    await closer.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch((err) => { console.error(err.message); });
    await closer.end().catch(() => {});
    await admin.end().catch(() => {});
  }
});
