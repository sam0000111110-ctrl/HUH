// Two admin replaces of the same table, at the same time.
//
// setRankTiers and updateBadgeLevels are delete-every-row-then-insert, like replaceGiftCatalog, and
// neither took a table lock. The DELETE only locks rows that exist, so when two admins save at once
// both reach the INSERT and the second dies on the primary key (23505): a save refused for saving at
// the same time as someone else, which for badge levels lands in front of an admin as a generic
// failure message.
//
// Each test forces the interleaving instead of hoping for it. A second transaction deletes the table
// and writes its own rows, then holds them uncommitted while the replace starts: the replace's DELETE
// can only wait on the rows the other save deleted, and the rows the other save inserted are
// invisible to it, so without a lock it inserts the same keys. With the lock it waits, then writes
// its own rows. Remove the LOCK line and each test fails every run.
//
// The wait for the replace to reach the server is read from pg_stat_activity, not a fixed sleep: a
// sleep long enough on an idle machine lets the held transaction commit first on a loaded runner,
// and then the DELETE finds ordinary committed rows and the test passes with the LOCK line removed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pgSkipReason, pgTestUrl } from './helpers/pgTestConfig.js';
import { waitUntilReplaceIsBlocked } from './helpers/lockBarrier.js';

const SKIP = pgSkipReason();

async function withFreshDatabase(prefix, fn) {
  const pg = (await import('pg')).default;
  const { runMigrations } = await import('../src/migrator.js');
  const base = pgTestUrl();
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  const name = `huh_${prefix}_${process.pid}_${Date.now().toString(36)}`;
  const url = new URL(base);
  url.pathname = `/${name}`;
  let pool = null;
  let held = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: url.toString(), max: 6 });
    await runMigrations(pool);
    held = new pg.Client({ connectionString: url.toString() });
    await held.connect();
    await fn({ pool, held });
  } finally {
    if (held) await held.end().catch(() => {});
    if (pool) await pool.end().catch(() => {});
    const closer = new pg.Client({ connectionString: base });
    await closer.connect().catch(() => {});
    await closer.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch((err) => { console.error(err.message); });
    await closer.end().catch(() => {});
    await admin.end().catch(() => {});
  }
}

test('two concurrent rank-tier replaces leave one of the two sets, not a rejection', { skip: SKIP, timeout: 150_000 }, async () => {
  const { PostgresLedgerStore } = await import('../src/ledgerStore.js');
  await withFreshDatabase('rankrace', async ({ pool, held }) => {
    const store = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test' } });
    const seeded = await store.getRankTiers();
    const mine = seeded.map((t) => ({ ...t, name: `${t.name} B` }));
    const theirs = seeded.map((t) => ({ ...t, name: `${t.name} A` }));
    // The table has to hold committed rows for the replace's DELETE to wait on them.
    await store.setRankTiers(seeded, { actorUid: 'admin_seed' });

    await held.query('BEGIN');
    await held.query('DELETE FROM rank_tiers');
    for (const t of theirs) {
      await held.query(
        `INSERT INTO rank_tiers (tier, name_ar, name_en, min_score, updated_by) VALUES ($1,$2,$3,$4,$5)`,
        [t.tier, t.name, t.nameEn, t.minScore, 'admin_a']
      );
    }

    const replace = store.setRankTiers(mine, { actorUid: 'admin_b' });
    await waitUntilReplaceIsBlocked(pool, 'rank_tiers', replace, held.processID);
    await held.query('COMMIT');
    const settled = await Promise.allSettled([replace]);
    // A deadlock or serialization failure is retried by the store; a primary-key violation is not,
    // so a rejection here is the bug.
    if (settled[0].status === 'rejected') throw settled[0].reason;

    const after = await store.getRankTiers();
    assert.equal(after.length, mine.length, 'every tier is present, none doubled');
    assert.deepEqual(after.map((t) => t.tier).sort(), mine.map((t) => t.tier).sort());
    assert.ok(
      after.every((t) => t.name.endsWith(' B')),
      `the second save is the whole table, not a mixture: got ${JSON.stringify(after.map((t) => t.name))}`
    );
  });
});

test('two concurrent badge-level replaces leave one of the two sets, not a rejection', { skip: SKIP, timeout: 150_000 }, async () => {
  const { PostgresLedgerStore } = await import('../src/ledgerStore.js');
  await withFreshDatabase('badgerace', async ({ pool, held }) => {
    const store = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test' } });
    const seeded = await store.getBadgeLevels();
    const mine = seeded.map((l) => ({ ...l, nameAr: `${l.nameAr} ب` }));
    const theirs = seeded.map((l) => ({ ...l, nameAr: `${l.nameAr} أ` }));
    await store.updateBadgeLevels({ reviewerUid: 'admin_seed', levels: seeded });

    await held.query('BEGIN');
    await held.query('DELETE FROM badge_levels');
    for (const l of theirs) {
      await held.query(
        `INSERT INTO badge_levels (level, name_ar, name_en, min_broadcast_seconds, min_total_views, updated_by, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,NOW())`,
        [l.level, l.nameAr, l.nameEn, l.minBroadcastSeconds, l.minTotalViews, 'admin_a']
      );
    }

    const replace = store.updateBadgeLevels({ reviewerUid: 'admin_b', levels: mine });
    await waitUntilReplaceIsBlocked(pool, 'badge_levels', replace, held.processID);
    await held.query('COMMIT');
    const settled = await Promise.allSettled([replace]);
    if (settled[0].status === 'rejected') throw settled[0].reason;

    const after = await store.getBadgeLevels();
    assert.equal(after.length, mine.length, 'every level is present, none doubled');
    assert.deepEqual(after.map((l) => l.level).sort(), mine.map((l) => l.level).sort());
    assert.ok(
      after.every((l) => l.nameAr.endsWith(' ب')),
      `the second save is the whole table, not a mixture: got ${JSON.stringify(after.map((l) => l.nameAr))}`
    );
  });
});
