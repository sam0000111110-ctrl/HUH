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
  assert.match(serverSource, /new PostgresCallStore\(\{ pool: pgPool, \.\.\.\(nowProvider \? \{ nowProvider \} : \{\}\) \}\)/);
});

const URL = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL ? false : 'no Postgres configured (set AUDIT_PG_URL)';

test('postgres: a call row is stamped with the store clock, on insert and on update', { skip }, async () => {
  const pool = new pg.Pool({ connectionString: URL, max: 2 });
  try {
    const STAMP = Date.UTC(2024, 0, 15, 12, 34, 56, 789);
    const store = new PostgresCallStore({ pool, nowProvider: () => STAMP });
    await store.init();
    await pool.query(`DELETE FROM call_sessions WHERE call_id LIKE 'clk%'`);
    await store.upsertCall({ callId: 'clk1', roomName: 'r', callerId: 'a', calleeId: 'b', callType: 'AUDIO', status: 'ENDED' });
    const res = await pool.query(`SELECT updated_at FROM call_sessions WHERE call_id = 'clk1'`);
    const recorded = new Date(res.rows[0].updated_at).getTime();
    assert.equal(recorded, STAMP, `updated_at must be the store clock ${STAMP}, got ${recorded}`);
    assert.ok(Math.abs(recorded - Date.now()) > 24 * 3600 * 1000, 'must not be the database clock');
    // Update path stamps the same way.
    const later = STAMP + 5000;
    const store2 = new PostgresCallStore({ pool, nowProvider: () => later });
    await store2.upsertCall({ callId: 'clk1', roomName: 'r', callerId: 'a', calleeId: 'b', callType: 'AUDIO', status: 'ACTIVE' });
    const res2 = await pool.query(`SELECT updated_at FROM call_sessions WHERE call_id = 'clk1'`);
    assert.equal(new Date(res2.rows[0].updated_at).getTime(), later);
  } finally {
    await pool.query(`DELETE FROM call_sessions WHERE call_id LIKE 'clk%'`).catch(() => {});
    await pool.end();
  }
});
