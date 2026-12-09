// A migration can fail on data a bug left behind, and this runner stops at the first failure - so a
// database that dies inside 029 never reaches a later file that would have cleaned the rows up. The
// repair has to run before the loop. This is that case, against a real database: the schema as it
// stood before 029, two open MEDIA_QUOTA reports for one account (which is exactly what the read-
// then-insert produced), and then the rest of the set on top.
//
// Runs only when AUDIT_PG_URL or DATABASE_URL is set, like the other database-backed tests.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { DEFAULT_MIGRATIONS_DIR, loadMigrations, runMigrations } from '../src/migrator.js';
import { closePoolAndDropDatabase } from './helpers/pgTeardown.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

test(
  'a database that already holds duplicate open reports migrates instead of failing the boot',
  { skip, timeout: 180_000 },
  async () => {
    const admin = new pg.Client({ connectionString: URL_DB });
    await admin.connect();
    const name = `huh_repair_${process.pid}_${Date.now().toString(36)}`;
    const freshUrl = new URL(URL_DB);
    freshUrl.pathname = `/${name}`;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'huh-migrations-'));
    let pool = null;
    try {
      await admin.query(`CREATE DATABASE ${name}`);
      pool = new pg.Pool({ connectionString: freshUrl.toString(), max: 4 });

      // The schema as it stood just before 029, applied the deploy way.
      const all = loadMigrations();
      const before = all.filter((m) => m.version <= '028');
      assert.ok(before.length > 0 && before.length < all.length, 'the migration set has a 029 to get past');
      for (const migration of before) {
        fs.copyFileSync(
          path.join(DEFAULT_MIGRATIONS_DIR, migration.filename),
          path.join(tmp, migration.filename)
        );
      }
      const first = await runMigrations(pool, { migrationsDir: tmp });
      assert.equal(first.applied.length, before.length);

      // Two sweeps at the same instant, or two server instances: two open rows for one account.
      // A third account has one open row and must be left exactly as it is. And two different people
      // reporting the same profile is not a duplicate of anything: createModerationReport dedupes on
      // reporter + target + chat + message + stream, so two open USER_PROFILE rows for one target are
      // two reports a reviewer has to read, and neither may be dismissed by a repair that runs on
      // every boot.
      await pool.query(
        `INSERT INTO moderation_reports (id, report_type, target_user_id, reporter_uid, reason, status, created_at)
         VALUES ('dup_old', 'MEDIA_QUOTA', 'dup_target', 'system', 'over quota', 'PENDING_REVIEW', NOW() - INTERVAL '2 hours'),
                ('dup_new', 'MEDIA_QUOTA', 'dup_target', 'system', 'over quota', 'PENDING_REVIEW', NOW() - INTERVAL '1 hour'),
                ('solo', 'MEDIA_QUOTA', 'solo_target', 'system', 'over quota', 'PENDING_REVIEW', NOW()),
                ('profile_a', 'USER_PROFILE', 'profile_target', 'reporter_a', 'impersonation', 'PENDING_REVIEW', NOW() - INTERVAL '3 hours'),
                ('profile_b', 'USER_PROFILE', 'profile_target', 'reporter_b', 'harassment', 'PENDING_REVIEW', NOW() - INTERVAL '2 hours')`
      );

      // What a boot does now: the rest of the set, with 029's unique index among them.
      const second = await runMigrations(pool);
      const repair = second.repairs.find((r) => r.name === 'duplicate_open_media_quota_reports');
      assert.ok(repair, 'the boot reports the repair it ran');
      assert.equal(repair.repaired, 1, 'one duplicate row is reconciled');
      assert.deepEqual(repair.targets, [{ reportType: 'MEDIA_QUOTA', targetUserId: 'dup_target' }]);

      const open = await pool.query(
        `SELECT id FROM moderation_reports WHERE status = 'PENDING_REVIEW' ORDER BY id`
      );
      assert.deepEqual(
        open.rows.map((r) => r.id),
        ['dup_new', 'profile_a', 'profile_b', 'solo'],
        'the newest open MEDIA_QUOTA row per target survives, and no other kind of report is touched'
      );

      const profile = await pool.query(
        `SELECT id, status FROM moderation_reports WHERE report_type = 'USER_PROFILE' ORDER BY id`
      );
      assert.deepEqual(
        profile.rows.map((r) => `${r.id}:${r.status}`),
        ['profile_a:PENDING_REVIEW', 'profile_b:PENDING_REVIEW'],
        'two people reporting one profile are two open reports, not a duplicate'
      );

      const dismissed = await pool.query(`SELECT status, details FROM moderation_reports WHERE id = 'dup_old'`);
      assert.equal(dismissed.rowCount, 1);
      assert.equal(dismissed.rows[0].status, 'DISMISSED');
      assert.match(dismissed.rows[0].details, /auto-repaired at boot/, 'the row says why it was dismissed');

      const index = await pool.query(
        `SELECT indexname FROM pg_indexes
          WHERE tablename = 'moderation_reports' AND indexname = 'moderation_reports_open_media_quota_idx'`
      );
      assert.equal(index.rowCount, 1, '029 created the index once the duplicates were gone');

      // A fresh database has nothing to repair, so the probe costs one query and changes nothing.
      const freshRepair = first.repairs.find((r) => r.name === 'duplicate_open_media_quota_reports');
      assert.ok(freshRepair, 'the boot reports the repair it ran');
      assert.equal(freshRepair.repaired, 0, 'a fresh database has nothing to repair');

      // Idempotent: a second boot on the same database has nothing left to repair.
      const third = await runMigrations(pool);
      const again = third.repairs.find((r) => r.name === 'duplicate_open_media_quota_reports');
      assert.equal(again.repaired, 0);
    } finally {
      await closePoolAndDropDatabase({ admin, pool, name }).catch((err) => { throw err; });
      await admin.end();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
);
