// Two sweeps at the same instant, or two server instances, both look for an open MEDIA_QUOTA report
// for the same account, both find none, and both insert: the reviewer gets two rows for one account
// and the second is noise to dismiss. The read is a fast path, not the guard. A partial unique index
// on the open rows makes the row decide, and the loser is handed the report the winner filed.
//
// A fake pool cannot interleave, so this needs a real database and runs only when AUDIT_PG_URL or
// DATABASE_URL is set, like the other database-backed tests; the postgres-money job is where it runs
// and that job fails if a database-backed test skips instead of running.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PostgresLedgerStore } from '../src/ledgerStore.js';
import { runMigrations } from '../src/migrator.js';
import { closePoolAndDropDatabase } from './helpers/pgTeardown.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

test('two sweeps at the same instant file one open media-quota report', { skip, timeout: 120_000 }, async () => {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const name = `huh_quota_flag_${process.pid}_${Date.now().toString(36)}`;
  const freshUrl = new URL(URL_DB);
  freshUrl.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: freshUrl.toString(), max: 8 });
    await runMigrations(pool);
    const store = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test' } });
    const flag = () => store.flagMediaQuota({
      uid: 'over_1', objects: 400, bytes: 10, limitObjects: 300, limitBytes: 1e9
    });
    const results = await Promise.all([flag(), flag()]);

    const rows = await pool.query(
      `SELECT count(*)::int AS n FROM moderation_reports
        WHERE report_type = 'MEDIA_QUOTA' AND target_user_id = 'over_1' AND status = 'PENDING_REVIEW'`
    );
    assert.equal(rows.rows[0].n, 1, 'one open report, not two');
    assert.equal(results.filter((r) => r.flagged).length, 1, 'exactly one call filed it');
    assert.equal(results[0].report.id, results[1].report.id, 'both callers name the same report');

    // The index is the guard, not the read: a second open row for the same account is refused by the
    // database itself, whatever order the two sweeps happen to run in.
    await assert.rejects(
      pool.query(
        `INSERT INTO moderation_reports (id, report_type, target_user_id, reporter_uid, reason, details, priority)
         VALUES ('rep_dupe','MEDIA_QUOTA','over_1','system','MEDIA_QUOTA','{}','NORMAL')`
      ),
      (err) => err.code === '23505',
      'a second open media-quota report for the same account is refused by the index'
    );
  } finally {
    await closePoolAndDropDatabase({ admin, pool, name }).catch((err) => { throw err; });
    await admin.end().catch(() => {});
  }
});
