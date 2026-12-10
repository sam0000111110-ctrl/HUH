// The dedupe that makes the report-count ban rule mean anything is one statement in the Postgres
// store: an INSERT whose WHERE NOT EXISTS refuses a second open row for the same reporter, target,
// chat, message and stream. The memory store has its own test for the same rule; this is the half
// that runs in production.
//
// Nothing asserted the rule until this file. One other suite reads the statement's text:
// childSafetyCases asserts it contains `WHERE NOT EXISTS (`, which catches the clause being deleted
// and nothing about the key inside it. The two suites that file reports against - reportThresholdBan
// and moderationQueuePostgresWalk - never repeat a dedupe key, so removing the clause leaves them
// green; that was checked by removing it against a clean database, not assumed.
//
// Here the assertions are the dedupe itself: the same filing twice is the first row and says so, a
// different message is a second row, and a second person reporting the same message is a second row
// - which is the count the ban rule reads.
//
// The last test needs no database. It reads the statement the store builds and checks that the guard
// compares all five key columns, each against the parameter that carries it, so a key column dropped
// from the guard fails in the default backend job too - where the database-backed test above is
// skipped, and where nothing else would notice.
//
// The database test runs only when AUDIT_PG_URL or DATABASE_URL is set, like the other
// database-backed tests; the last test runs everywhere.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PostgresLedgerStore } from '../src/ledgerStore.js';
import { runMigrations } from '../src/migrator.js';
import { closePoolAndDropDatabase } from './helpers/pgTeardown.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

const filing = (extra = {}) => ({
  reportType: 'USER_PROFILE',
  reporterUid: 'reporter_a',
  targetUserId: 'target_1',
  chatId: 'c1',
  messageId: 'm1',
  reason: 'abuse',
  ...extra
});

test('the same report filed twice is one open row, and a different message or reporter is another', { skip, timeout: 120_000 }, async () => {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const name = `huh_report_dedupe_${process.pid}_${Date.now().toString(36)}`;
  const freshUrl = new URL(URL_DB);
  freshUrl.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: freshUrl.toString(), max: 8 });
    await runMigrations(pool);
    const store = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test' } });

    const first = await store.createModerationReport(filing());
    const again = await store.createModerationReport(filing());
    assert.equal(again.id, first.id, 'the repeat is handed back the row that already exists');
    assert.equal(again.duplicate, true, 'and says so, so the route can answer 200 instead of 201');
    const afterRepeat = await pool.query(
      `SELECT count(*)::int AS n FROM moderation_reports WHERE reporter_uid = 'reporter_a'`
    );
    assert.equal(afterRepeat.rows[0].n, 1, 'one row in the table, not two queue entries for a moderator to dismiss');

    const otherMessage = await store.createModerationReport(filing({ messageId: 'm2' }));
    assert.notEqual(otherMessage.id, first.id, 'a different message is a different report');

    const otherReporter = await store.createModerationReport(filing({ reporterUid: 'reporter_b' }));
    assert.notEqual(otherReporter.id, first.id, 'a second person reporting the same message is a second report');
    assert.notEqual(otherReporter.duplicate, true, 'the second reporter is not a duplicate of the first');

    const total = await pool.query(`SELECT count(*)::int AS n FROM moderation_reports`);
    assert.equal(total.rows[0].n, 3, 'three distinct filings are three rows: the dedupe is per reporter and per reference');
  } finally {
    await closePoolAndDropDatabase({ admin, pool, name }).catch((err) => { throw err; });
    await admin.end().catch(() => {});
  }
});

test('the dedupe guard compares every key column, against the parameter that carries it', async () => {
  const seen = [];
  const row = {
    id: 'rep_fake',
    report_type: 'USER_PROFILE',
    reporter_uid: 'reporter_sentinel',
    target_user_id: 'target_sentinel',
    stream_id: 'stream_sentinel',
    chat_id: 'chat_sentinel',
    message_id: 'message_sentinel',
    reason: 'abuse',
    details: '',
    status: 'PENDING_REVIEW',
    priority: 'NORMAL',
    low_trust: false,
    created_at: new Date(0)
  };
  const pool = {
    query: async (sql, params) => {
      seen.push({ sql, params });
      // The distinct-reporter count that follows an insert answers "nobody else reported them", so the
      // threshold path stays out of this assertion.
      if (/count\(DISTINCT reporter_uid\)/.test(sql)) return { rows: [{ n: 0 }], rowCount: 1 };
      return { rows: [row], rowCount: 1 };
    }
  };
  const store = new PostgresLedgerStore({ pool, env: {} });
  await store.createModerationReport({
    reportType: 'USER_PROFILE',
    reporterUid: 'reporter_sentinel',
    targetUserId: 'target_sentinel',
    streamId: 'stream_sentinel',
    chatId: 'chat_sentinel',
    messageId: 'message_sentinel',
    reason: 'abuse'
  });

  const insert = seen.find((entry) => /INSERT INTO moderation_reports/.test(entry.sql));
  assert.ok(insert, 'the store files a report with one insert statement');
  const statement = insert.sql.replace(/\s+/g, ' ');
  const guardAt = statement.indexOf('WHERE NOT EXISTS');
  assert.ok(guardAt > 0, 'the duplicate guard travels inside the insert statement');

  // Each key column must be compared, and against the parameter holding that column's own value: a
  // guard that compared two columns to the same placeholder would dedupe on the wrong key.
  // The guard is only a dedupe over open reports: the status predicate is what lets a dismissed
  // report be filed again. Dropping it would make a dismissal suppress the next filing of the same
  // thing, so it is asserted here next to the keys.
  assert.match(statement.slice(guardAt), /status = 'PENDING_REVIEW'/);

  const keys = [
    ['reporter_uid', 'reporter_sentinel'],
    ['target_user_id', 'target_sentinel'],
    ['chat_id', 'chat_sentinel'],
    ['message_id', 'message_sentinel'],
    ['stream_id', 'stream_sentinel']
  ];
  for (const [column, value] of keys) {
    const columnAt = statement.indexOf(column, guardAt);
    assert.notEqual(columnAt, -1, `the guard must compare ${column}`);
    const bound = statement.slice(columnAt, columnAt + 80).match(/\$(\d+)/);
    assert.ok(bound, `the guard must bind ${column} to a parameter`);
    const carriedBy = insert.params.indexOf(value) + 1;
    assert.ok(carriedBy > 0, `${column} must be passed to the statement`);
    assert.equal(
      bound[1],
      String(carriedBy),
      `the guard must compare ${column} against the parameter that carries it`
    );
  }
});
