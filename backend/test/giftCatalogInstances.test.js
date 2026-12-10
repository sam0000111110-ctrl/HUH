// The gift catalog is admin-edited data. Two backend instances share one database, and an admin
// raises a price through one of them: the other must charge the new price on its next read, not the
// catalog it happened to load at boot.
import test from 'node:test';
import assert from 'node:assert/strict';

test('a gift price changed by one instance is what another instance prices', { skip: process.env.AUDIT_PG_URL ? false : 'no Postgres configured (set AUDIT_PG_URL)', timeout: 150_000 }, async () => {
  const pg = (await import('pg')).default;
  const { PostgresLedgerStore } = await import('../src/ledgerStore.js');
  const { runMigrations } = await import('../src/migrator.js');
  const base = process.env.AUDIT_PG_URL;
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
// empty. The replace takes an EXCLUSIVE lock on gift_catalog before the delete, which serializes two
// concurrent replaces, so the code does enforce it - and this test asserts the lock holds.
test('two concurrent replaces leave one of the two catalogs, not a mixture', { skip: process.env.AUDIT_PG_URL ? false : 'no Postgres configured (set AUDIT_PG_URL)', timeout: 150_000 }, async () => {
  const pg = (await import('pg')).default;
  const { PostgresLedgerStore } = await import('../src/ledgerStore.js');
  const { runMigrations } = await import('../src/migrator.js');
  const base = process.env.AUDIT_PG_URL;
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  const name = `huh_giftrace_${process.pid}_${Date.now().toString(36)}`;
  const url = new URL(base);
  url.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: url.toString(), max: 6 });
    await runMigrations(pool);
    const instanceA = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test' } });
    const instanceB = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test' } });

    const current = await instanceA.getGiftCatalog({ includeInactive: true });
    const kept = current.slice(0, 2).map((g) => ({ ...g, coinsCost: 10 }));
    const other = current.slice(0, 2).map((g) => ({ ...g, coinsCost: 20 }));

    const settled = await Promise.allSettled([
      instanceA.replaceGiftCatalog(kept, { actorUid: 'admin_a' }),
      instanceB.replaceGiftCatalog(other, { actorUid: 'admin_b' })
    ]);
    // A deadlock between the two deletes is retried by the store; a rejection here would be a real
    // failure, so it is named rather than swallowed.
    for (const result of settled) {
      if (result.status === 'rejected') throw result.reason;
    }

    const after = await instanceA.getGiftCatalog({ includeInactive: true });
    const ids = after.map((g) => g.giftId).sort();
    assert.equal(ids.length, 2, 'the catalog is not empty and not doubled');
    assert.deepEqual(ids, kept.map((g) => g.giftId).sort(), 'and it is the same id set both saves wrote');
    const prices = after.map((g) => g.coinsCost);
    assert.ok(
      prices.every((p) => p === 10) || prices.every((p) => p === 20),
      `every row comes from one save, not a mixture: got ${JSON.stringify(prices)}`
    );
  } finally {
    if (pool) await pool.end().catch(() => {});
    const closer = new pg.Client({ connectionString: base });
    await closer.connect().catch(() => {});
    await closer.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch((err) => { console.error(err.message); });
    await closer.end().catch(() => {});
    await admin.end().catch(() => {});
  }
});
