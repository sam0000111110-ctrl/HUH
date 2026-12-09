// One stream end is one audit row, even when two writers race.
//
// The Postgres writer read then inserted, so two processes ending the same stream in the same
// moment could both see nothing and both write. Migration 041 puts a partial unique index on the
// STREAM_ENDED dedupe key and the writer inserts ON CONFLICT DO NOTHING, so the database decides.
//
// A fake pool cannot block, so this runs only when AUDIT_PG_URL or DATABASE_URL is set, like the
// other database-backed tests, and the postgres-money job is where it actually executes.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { PostgresLedgerStore } from '../src/ledgerStore.js';
import { runMigrations } from '../src/migrator.js';
import { closePoolAndDropDatabase } from './helpers/pgTeardown.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

async function freshStore(admin) {
  const name = `huh_streamend_${process.pid}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const freshUrl = new URL(URL_DB);
  freshUrl.pathname = `/${name}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const pool = new pg.Pool({ connectionString: freshUrl.toString(), max: 8 });
  await runMigrations(pool);
  const store = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test' } });
  return { pool, store, name };
}

const endAudit = (store, streamId, path) => store.recordStreamEndedAudit({
  actorUid: 'livekit_webhook',
  streamId,
  details: { endedRole: 'SYSTEM', reason: 'WEBHOOK_ROOM_FINISHED', path }
});

test('eight simultaneous writers for one stream leave one row', { skip, timeout: 120_000 }, async () => {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  let made = null;
  try {
    made = await freshStore(admin);
    const { store, pool, name } = made;

    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => endAudit(store, 'stream_race', `WRITER_${i}`))
    );
    const fresh = results.filter((r) => r.duplicate === false);

    const rows = await pool.query(
      `SELECT count(*)::int AS n FROM audit_logs WHERE action = 'STREAM_ENDED' AND target_id = 'stream_race'`
    );
    assert.equal(rows.rows[0].n, 1, 'one stream end is one row');
    assert.equal(fresh.length, 1, 'exactly one writer was told it inserted the row');
    assert.equal(results.filter((r) => r.duplicate === true).length, 7, 'the rest were told they duplicated it');

    // The index is what made that true, so it has to exist and be the one the writer infers.
    const idx = await pool.query(
      `SELECT indexdef FROM pg_indexes WHERE tablename = 'audit_logs' AND indexname = 'audit_logs_stream_ended_dedupe_key'`
    );
    assert.equal(idx.rowCount, 1, 'the dedupe index is there');
    assert.match(idx.rows[0].indexdef, /UNIQUE/);
    assert.match(idx.rows[0].indexdef, /action = 'STREAM_ENDED'/);
  } finally {
    if (made) await closePoolAndDropDatabase({ admin, pool: made.pool, name: made.name });
    await admin.end();
  }
});

test('the migration cleans duplicates that are already there before it builds the index', { skip, timeout: 120_000 }, async () => {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  let made = null;
  try {
    made = await freshStore(admin);
    const { pool, name } = made;

    // Put the table back in the state a database that raced would be in: no index, three rows for
    // one stream, and one row that carries no dedupe key at all because it predates the key.
    await pool.query(`DROP INDEX audit_logs_stream_ended_dedupe_key`);
    for (const marker of ['first', 'second', 'third']) {
      await pool.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details)
         VALUES ('livekit_webhook','STREAM_ENDED','stream_dirty',$1)`,
        [JSON.stringify({ dedupeKey: 'stream-ended:stream_dirty', marker })]
      );
    }
    await pool.query(
      `INSERT INTO audit_logs (actor_uid, action, target_id, details)
       VALUES ('livekit_webhook','STREAM_ENDED','stream_old','{}'::jsonb)`
    );

    const sql = readFileSync(new URL('../migrations/041_stream_ended_dedupe.sql', import.meta.url), 'utf8');
    await pool.query(sql);

    const kept = await pool.query(
      `SELECT details->>'marker' AS marker FROM audit_logs WHERE target_id = 'stream_dirty'`
    );
    assert.equal(kept.rowCount, 1, 'the duplicates are gone');
    assert.equal(kept.rows[0].marker, 'first', 'and the earliest row is the one kept');

    const legacy = await pool.query(
      `SELECT count(*)::int AS n FROM audit_logs WHERE target_id = 'stream_old'`
    );
    assert.equal(legacy.rows[0].n, 1, 'a row with no dedupe key is left alone, not merged with another');

    const idx = await pool.query(
      `SELECT 1 FROM pg_indexes WHERE tablename = 'audit_logs' AND indexname = 'audit_logs_stream_ended_dedupe_key'`
    );
    assert.equal(idx.rowCount, 1, 'and the index is built afterwards');
  } finally {
    if (made) await closePoolAndDropDatabase({ admin, pool: made.pool, name: made.name });
    await admin.end();
  }
});
