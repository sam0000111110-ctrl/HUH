// The monthly call budget stop and the per-user daily/monthly minute caps are counted over the
// engine's in-memory call map (callEngine.js _computeUsageStats). On boot that map is filled from
// PostgresCallStore.loadState, which used to read only the newest 2,000 call rows. At volume a
// month holds far more than 2,000 calls, so after a restart the caps were recounted over a slice
// and could silently stop biting. loadState now counts every row of the current UTC month.
//
// P5-07 bounded how those rows arrive: the payloads are loaded for live calls, for anything touched
// in the last CALL_BOOT_WINDOW_HOURS and for the newest CALL_BOOT_HISTORY_LIMIT rows, and the rest of
// the month arrives as compact usage rows (callStore.loadState) that the caps count the same way. The
// guarantee is unchanged - a restart still sees the whole month - and the third test below is what
// pins the split.
//
// Runs only against a real Postgres (AUDIT_PG_URL or DATABASE_URL), like the other pg tests.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PostgresCallStore } from '../src/callStore.js';
import { AuthoritativeCallEngine } from '../src/callEngine.js';

const URL = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL ? false : 'no Postgres configured (set AUDIT_PG_URL)';

const NOW = Date.now();
const MONTH_START = Date.UTC(new Date(NOW).getUTCFullYear(), new Date(NOW).getUTCMonth(), 1);
// The rows below span 2,500 seconds back from now; give the month that much room.
const roomInMonth = NOW - MONTH_START > 6 * 3_600_000;
const skipMonth = skip || (roomInMonth ? false : 'too early in the UTC month for this fixture');

const IN_MONTH = 2_500; // more than the old 2,000-row window
const OLDER = 50; // last month, older than every in-month row
const COST_PER_CALL = 0.01;

async function seed(pool) {
  await pool.query(`DELETE FROM call_sessions WHERE call_id LIKE 'hyd%'`);
  await pool.query(
    `INSERT INTO call_sessions (call_id, room_name, caller_id, callee_id, call_type, status, payload_json, updated_at)
     SELECT 'hyd' || g, 'room' || g, 'u' || (g % 7), 'u' || ((g + 1) % 7), 'AUDIO', 'ENDED',
            jsonb_build_object(
              'callId', 'hyd' || g, 'roomName', 'room' || g,
              'callerId', 'u' || (g % 7), 'calleeId', 'u' || ((g + 1) % 7),
              'callType', 'AUDIO', 'status', 'ENDED',
              'initiatedAt', (extract(epoch from ($1::timestamptz - (g || ' seconds')::interval)) * 1000)::bigint,
              'acceptedAt', (extract(epoch from ($1::timestamptz - (g || ' seconds')::interval)) * 1000)::bigint,
              'connectedDurationSeconds', 60, 'estimatedCost', $2::float8,
              'currencyCode', 'EGP', 'finalized', true),
            $1::timestamptz - (g || ' seconds')::interval
       FROM generate_series(1, $3::int) g`,
    [new Date(NOW), COST_PER_CALL, IN_MONTH]
  );
  await pool.query(
    `INSERT INTO call_sessions (call_id, room_name, caller_id, callee_id, call_type, status, payload_json, updated_at)
     SELECT 'hydold' || g, 'roomold' || g, 'u1', 'u2', 'AUDIO', 'ENDED',
            jsonb_build_object(
              'callId', 'hydold' || g, 'roomName', 'roomold' || g, 'callerId', 'u1', 'calleeId', 'u2',
              'callType', 'AUDIO', 'status', 'ENDED',
              'initiatedAt', (extract(epoch from ($1::timestamptz - (g || ' days')::interval)) * 1000)::bigint,
              'acceptedAt', (extract(epoch from ($1::timestamptz - (g || ' days')::interval)) * 1000)::bigint,
              'connectedDurationSeconds', 60, 'estimatedCost', $2::float8,
              'currencyCode', 'EGP', 'finalized', true),
            $1::timestamptz - (g || ' days')::interval
       FROM generate_series(1, $3::int) g`,
    [new Date(MONTH_START - 60_000), COST_PER_CALL, OLDER]
  );
}

test('every call of the current month is loaded, not only the newest 2,000', { skip: skipMonth }, async () => {
  const pool = new pg.Pool({ connectionString: URL, max: 1 });
  try {
    const store = new PostgresCallStore({ pool });
    await store.init();
    await seed(pool);

    const loaded = await store.loadState();
    const ids = new Set(loaded.calls.map((c) => c.callId));

    assert.equal(loaded.calls.length, ids.size, 'no call is loaded twice (the UNION dedupes)');
    for (let g = 1; g <= IN_MONTH; g++) {
      if (!ids.has(`hyd${g}`)) assert.fail(`call hyd${g} of the current month was not loaded`);
    }
    const olderLoaded = [...ids].filter((id) => id.startsWith('hydold')).length;
    assert.equal(olderLoaded, 0, 'history beyond the newest-2,000 window stays capped');

    // The point of the fix: the engine now sees the whole month, so the caps bite after a restart.
    const engine = new AuthoritativeCallEngine({ nowProvider: () => NOW });
    engine.hydrateState(loaded);
    const stats = engine._computeUsageStats(NOW);
    assert.equal(stats.monthKey, new Date(NOW).toISOString().slice(0, 7));
    assert.equal(engine.calls.size, IN_MONTH);
    assert.ok(
      Math.abs(stats.monthlyCost - IN_MONTH * COST_PER_CALL) < 0.001,
      `monthlyCost counted ${stats.monthlyCost}, expected ${IN_MONTH * COST_PER_CALL}`
    );
  } finally {
    await pool.end();
  }
});

test('old ended-call billing retries hydrate outside the 2,000-call history window', { skip: skipMonth }, async () => {
  const pool = new pg.Pool({ connectionString: URL, max: 1 });
  try {
    const store = new PostgresCallStore({ pool });
    await store.init();
    await seed(pool);
    await pool.query(`UPDATE call_sessions SET payload_json = payload_json || '{"endedBillingRetry":true}' WHERE call_id = 'hydold1'`);
    const loaded = await store.loadState();
    assert.equal(loaded.calls.some((c) => c.callId === 'hydold1' && c.endedBillingRetry), true);
    assert.equal(loaded.calls.some((c) => c.callId === 'hydold2'), false);
  } finally {
    await pool.query(`DELETE FROM call_sessions WHERE call_id LIKE 'hyd%'`);
    await pool.end();
  }
});

test('a month older than the boot window still counts, as compact usage rows', { skip: skipMonth }, async () => {
  // The contract, stated so the fixture cannot assert something the load never promised: the payload
  // query is live calls + the boot window + billing retries, plus the newest CALL_BOOT_HISTORY_LIMIT
  // rows for the history view whatever their age (that branch predates this change and is what the
  // dashboard lists). So the split is exercised by putting the history limit below the row count:
  // five rows arrive as payloads because they are the newest five, and the other twenty-five arrive
  // as compact usage rows. Both halves are counted by the caps.
  const pool = new pg.Pool({ connectionString: URL, max: 1 });
  try {
    const store = new PostgresCallStore({
      pool,
      env: { CALL_BOOT_WINDOW_HOURS: '24', CALL_BOOT_MAX_ROWS: '100', CALL_BOOT_HISTORY_LIMIT: '5' }
    });
    await store.init();
    await pool.query(`DELETE FROM call_sessions WHERE call_id LIKE 'hydage%'`);
    // 30 finished calls, three days old: inside the month, outside the 24-hour boot window, each with
    // its own updated_at so "the newest five" is a definite five rather than any five.
    await pool.query(
      `INSERT INTO call_sessions (call_id, room_name, caller_id, callee_id, call_type, status, payload_json, updated_at)
       SELECT 'hydage' || g, 'roomage' || g, 'u1', 'u2', 'AUDIO', 'ENDED',
              jsonb_build_object(
                'callId', 'hydage' || g, 'roomName', 'roomage' || g, 'callerId', 'u1', 'calleeId', 'u2',
                'callType', 'AUDIO', 'status', 'ENDED',
                'initiatedAt', (extract(epoch from ($1::timestamptz - (3 || ' days')::interval)) * 1000)::bigint,
                'acceptedAt', (extract(epoch from ($1::timestamptz - (3 || ' days')::interval)) * 1000)::bigint,
                'connectedDurationSeconds', 60, 'estimatedCost', $2::float8,
                'currencyCode', 'EGP', 'finalized', true),
              $1::timestamptz - (3 || ' days')::interval - (g || ' minutes')::interval
         FROM generate_series(1, 30) g`,
      [new Date(NOW), COST_PER_CALL]
    );
    const loaded = await store.loadState();
    const inCalls = loaded.calls.filter((c) => String(c.callId).startsWith('hydage'));
    const inUsage = loaded.usageRows.filter((r) => String(r.callId).startsWith('hydage'));
    assert.equal(inCalls.length, 5, 'the newest five arrive as payloads, for the history view');
    assert.equal(inUsage.length, 25, 'and the other twenty-five arrive as compact usage rows');
    assert.equal(
      new Set([...inCalls.map((c) => c.callId), ...inUsage.map((r) => r.callId)]).size,
      30,
      'every row of the month is counted exactly once, in one half or the other'
    );

    const engine = new AuthoritativeCallEngine({ nowProvider: () => NOW });
    engine.hydrateState(loaded);
    const stats = engine._computeUsageStats(NOW);
    assert.ok(
      stats.monthlyTotalMinutes >= 30,
      `the caps still see those minutes (counted ${stats.monthlyTotalMinutes})`
    );
  } finally {
    await pool.query(`DELETE FROM call_sessions WHERE call_id LIKE 'hydage%'`);
    await pool.end();
  }
});
