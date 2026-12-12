// loadState picks the rows of the current UTC month by updated_at, and the engine then counts the
// budget and minute caps over them on its own clock. The window used the database's NOW() and the
// rows were stamped with the database's NOW(), while the engine ran on nowProvider. Same defect
// as the ledger clock: consistent until a clock is injected (a replay, skew between the app server
// and the database), then the window and the engine disagree about which calls are this month.
// The store now takes the clock the engine uses; this holds both halves of it.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { PostgresCallStore } from '../src/callStore.js';
import { runMigrations } from '../src/migrator.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = readFileSync(path.join(here, '..', 'src', 'callStore.js'), 'utf8');
const serverSource = readFileSync(path.join(here, '..', 'src', 'server.js'), 'utf8');

test('the call store has no month window or call_sessions stamp on the database clock', () => {
  assert.deepEqual(source.match(/date_trunc\('month', NOW\(\)/g) || [], [], 'a month window still reads NOW()');
  const windows = source.match(/date_trunc\('month', to_timestamp\(\$1::double precision\/1000\)/g) || [];
  assert.equal(windows.length, 1, 'loadState measures the month on the store clock');
  const sessionUpserts = source.split('INSERT INTO call_sessions').slice(1);
  assert.equal(sessionUpserts.length, 1, 'exactly one call_sessions insert');
  const stmt = sessionUpserts[0].split('`')[0];
  assert.ok(!/NOW\(\)/.test(stmt), 'the call_sessions upsert still stamps updated_at with NOW()');
  assert.equal((stmt.match(/to_timestamp\(\$8::double precision\/1000\)/g) || []).length, 2, 'insert and update both use the store clock');
});

test('the store takes its clock from the same provider as the engine', () => {
  assert.match(source, /this\.now = nowProvider;/);
  assert.match(
    serverSource,
    /new PostgresCallStore\(\{ pool: pgPool, env, \.\.\.\(nowProvider \? \{ nowProvider \} : \{\}\) \}\)/,
    'the store is given the environment the boot-load bounds are read from'
  );
});

// The window, by value. A source assertion cannot tell a window measured on the store clock from one
// measured on the database's, because in production the two are the same instant; only a clock the
// database does not share separates them. The row below sits in January 2024 on the store clock and
// is reachable only through the month window: the newest-2,000 branch is filled with February rows,
// so if the window reads the database's NOW() the row is not loaded, and if it reads the injected
// clock it is.
const URL = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL ? false : 'no Postgres configured (set AUDIT_PG_URL)';

// One connection for the whole file, and the schema applied once on it. A PGlite socket server
// serves a single connection: a second one is reset mid-query ("Connection terminated
// unexpectedly"), which is why every Postgres case here shares this pool at max: 1 rather than
// opening its own. The stores are built with runSchemaMigrations off and lean on ensureSchema.
let sharedPool = null;
let schemaOnce = null;
function pgPool() {
  if (!sharedPool) sharedPool = new pg.Pool({ connectionString: URL, max: 1 });
  return sharedPool;
}
function ensureSchema(pool) {
  if (!schemaOnce) schemaOnce = runMigrations(pool);
  return schemaOnce;
}
test.after(async () => {
  if (sharedPool) await sharedPool.end().catch(() => {});
});

test('postgres: loadState measures the month on the store clock, not on the database clock', { skip, timeout: 120_000 }, async () => {
  const pool = pgPool();
  const JAN_MS = Date.UTC(2024, 0, 20, 12, 0, 0);   // the row the window has to find
  const FEB_MS = Date.UTC(2024, 1, 10, 12, 0, 0);   // the clock that puts it outside the month
  try {
    await ensureSchema(pool);
    const store = new PostgresCallStore({ pool, nowProvider: () => FEB_MS, runSchemaMigrations: false });
    await store.init();
    await pool.query(`DELETE FROM call_sessions WHERE call_id LIKE 'clkwin%'`);
    // 2,001 rows in February, so the newest-2,000 branch cannot reach back into January on its own.
    // Batched: one 2,001-row statement is more than this harness takes in one go.
    for (let batch = 0; batch < 11; batch += 1) {
      await pool.query(
        `INSERT INTO call_sessions (call_id, room_name, caller_id, callee_id, call_type, status, payload_json, updated_at)
         SELECT 'clkwinfeb' || ($1::int * 200 + g), 'r' || ($1::int * 200 + g), 'a', 'b', 'AUDIO', 'ENDED',
                jsonb_build_object('callId', 'clkwinfeb' || ($1::int * 200 + g), 'callType', 'AUDIO', 'status', 'ENDED',
                                   'initiatedAt', $2::bigint, 'acceptedAt', $2::bigint),
                to_timestamp($2::double precision/1000)
           FROM generate_series(1, 200) g`,
        [batch, FEB_MS]
      );
    }
    await pool.query(
      `INSERT INTO call_sessions (call_id, room_name, caller_id, callee_id, call_type, status, payload_json, updated_at)
       VALUES ('clkwinjan', 'rjan', 'a', 'b', 'AUDIO', 'ENDED',
               jsonb_build_object('callId', 'clkwinjan', 'callType', 'AUDIO', 'status', 'ENDED',
                                  'initiatedAt', $1::bigint, 'acceptedAt', $1::bigint),
               to_timestamp($1::double precision/1000))`,
      [JAN_MS]
    );

    const february = await new PostgresCallStore({ pool, nowProvider: () => FEB_MS, runSchemaMigrations: false }).loadState();
    const febIds = new Set(february.calls.map((c) => c.callId));
    assert.ok(febIds.has('clkwinfeb1'), 'a February call is inside February');
    assert.ok(!febIds.has('clkwinjan'), 'a January call is outside February, and the history branch cannot reach it');

    // The same rows, a clock that puts the January row inside the month. Nothing in the database moved
    // between these two reads: only the injected clock did.
    const january = await new PostgresCallStore({ pool, nowProvider: () => JAN_MS, runSchemaMigrations: false }).loadState();
    const janIds = new Set(january.calls.map((c) => c.callId));
    assert.ok(janIds.has('clkwinjan'), 'a January call is inside January');
  } finally {
    await pool.query(`DELETE FROM call_sessions WHERE call_id LIKE 'clkwin%'`).catch(() => {});
  }
});

test('postgres: a call row is stamped with the store clock, on insert and on update', { skip }, async () => {
  const pool = pgPool();
  try {
    const STAMP = Date.UTC(2024, 0, 15, 12, 34, 56, 789);
    await ensureSchema(pool);
    const store = new PostgresCallStore({ pool, nowProvider: () => STAMP, runSchemaMigrations: false });
    await store.init();
    await pool.query(`DELETE FROM call_sessions WHERE call_id LIKE 'clk%'`);
    await store.upsertCall({ callId: 'clk1', roomName: 'r', callerId: 'a', calleeId: 'b', callType: 'AUDIO', status: 'ENDED' });
    const res = await pool.query(`SELECT updated_at FROM call_sessions WHERE call_id = 'clk1'`);
    const recorded = new Date(res.rows[0].updated_at).getTime();
    assert.equal(recorded, STAMP, `updated_at must be the store clock ${STAMP}, got ${recorded}`);
    assert.ok(Math.abs(recorded - Date.now()) > 24 * 3600 * 1000, 'must not be the database clock');
    // Update path stamps the same way.
    const later = STAMP + 5000;
    const store2 = new PostgresCallStore({ pool, nowProvider: () => later, runSchemaMigrations: false });
    await store2.upsertCall({ callId: 'clk1', roomName: 'r', callerId: 'a', calleeId: 'b', callType: 'AUDIO', status: 'ACTIVE' });
    const res2 = await pool.query(`SELECT updated_at FROM call_sessions WHERE call_id = 'clk1'`);
    assert.equal(new Date(res2.rows[0].updated_at).getTime(), later);
  } finally {
    await pool.query(`DELETE FROM call_sessions WHERE call_id LIKE 'clk%'`).catch(() => {});
  }
});
