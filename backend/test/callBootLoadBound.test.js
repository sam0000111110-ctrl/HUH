// P5-07: boot loaded the whole current month of calls into memory, as full JSON payloads.
//
// That load is not optional - the monthly budget stop and the per-user daily and monthly minute caps
// are counted over it, and the previous fix that read only the newest 2,000 rows made the caps
// silently stop biting after a restart. But a month of payloads in memory to count minutes is a
// different problem from a month of minutes.
//
// The split: `calls` is what the engine acts on (live calls, anything recent, ended calls still
// retrying their billing, and the newest rows for history), and `usageRows` is the rest of the month
// reduced to the fields the caps read. The governor counts both, so the numbers are unchanged - which
// is the point, and what these tests pin.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PostgresCallStore } from '../src/callStore.js';
import { AuthoritativeCallEngine } from '../src/callEngine.js';

const NOW = Date.parse('2026-12-12T12:00:00Z');

/** A pool that answers the four loadState queries from canned rows and records the SQL. */
function poolWith({ calls = [], usage = [], config = null } = {}) {
  const issued = [];
  const pool = {
    query: async (sql, params = []) => {
      const flat = String(sql).replace(/\s+/g, ' ').trim();
      issued.push({ sql: flat, params });
      if (flat.includes('call_governance_config')) {
        return { rows: config ? [{ config_json: JSON.stringify(config) }] : [], rowCount: config ? 1 : 0 };
      }
      if (flat.startsWith('SELECT call_id,')) return { rows: usage, rowCount: usage.length };
      if (flat.includes('call_sessions')) return { rows: calls.map((c) => ({ payload_json: JSON.stringify(c) })), rowCount: calls.length };
      if (flat.includes('call_alerts')) return { rows: [], rowCount: 0 };
      if (flat.includes('call_completions')) return { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 0 };
    }
  };
  return { pool, issued };
}

function store(pool, env = {}) {
  return new PostgresCallStore({ pool, env: { NODE_ENV: 'test', ...env }, runSchemaMigrations: false, nowProvider: () => NOW });
}

const endedCall = (id, over = {}) => ({
  callId: id,
  roomName: `room_${id}`,
  callerId: 'u1',
  calleeId: 'u2',
  callType: 'AUDIO',
  status: 'ENDED',
  initiatedAt: NOW - 3 * 24 * 3600 * 1000,
  acceptedAt: NOW - 3 * 24 * 3600 * 1000,
  connectedDurationSeconds: 60,
  estimatedCost: 0.01,
  finalized: true,
  ...over
});

const usageRow = (id, over = {}) => ({
  call_id: id,
  caller_id: 'u1',
  callee_id: 'u2',
  call_type: 'AUDIO',
  status: 'ENDED',
  accepted_at: String(NOW - 3 * 24 * 3600 * 1000),
  initiated_at: String(NOW - 3 * 24 * 3600 * 1000),
  duration_seconds: '60',
  estimated_cost: '0.01',
  ...over
});

test('the month is bounded: full payloads for recent work, counters for the rest', async () => {
  const { pool, issued } = poolWith({ calls: [endedCall('recent')], usage: [usageRow('old1'), usageRow('old2')] });
  const loaded = await store(pool, { CALL_BOOT_MAX_ROWS: '5000' }).loadState();

  assert.deepEqual(loaded.calls.map((c) => c.callId), ['recent'], 'only what the engine acts on');
  assert.deepEqual(loaded.usageRows.map((r) => r.callId), ['old1', 'old2']);
  assert.equal(loaded.usageTruncated, false);

  const rowQuery = issued.find((s) => s.sql.includes('call_sessions') && s.sql.startsWith('(SELECT payload_json'));
  assert.match(rowQuery.sql, /LIMIT \$3::int/, 'the payload query is capped');
  const usageQuery = issued.find((s) => s.sql.startsWith('SELECT call_id,'));
  assert.ok(!usageQuery.sql.includes('payload_json, '), 'the month query returns columns, not payloads');
  assert.match(usageQuery.sql, /status IN \('ENDED','REJECTED','MISSED','FAILED'\)/, 'and only finished calls');
});

test('the governor counts the whole month, from both halves', async () => {
  // The loaded call and the compact rows are the same kind of finished call, and the monthly cost is
  // the sum of all three: this is the number the budget stop reads.
  const { pool } = poolWith({
    calls: [endedCall('recent')],
    usage: [usageRow('old1'), usageRow('old2')]
  });
  const loaded = await store(pool).loadState();
  const engine = new AuthoritativeCallEngine({ nowProvider: () => NOW });
  engine.hydrateState(loaded);
  const stats = engine._computeUsageStats(NOW);
  assert.equal(stats.monthlyTotalMinutes, 3);
  assert.ok(Math.abs(stats.monthlyCost - 0.03) < 1e-9, `monthlyCost=${stats.monthlyCost}`);
});

test('a call that arrives in both halves is counted once', async () => {
  const { pool } = poolWith({
    calls: [endedCall('both')],
    usage: [usageRow('both'), usageRow('only_usage')]
  });
  const loaded = await store(pool).loadState();
  assert.deepEqual(loaded.usageRows.map((r) => r.callId), ['only_usage'], 'the duplicate is dropped');
  const engine = new AuthoritativeCallEngine({ nowProvider: () => NOW });
  engine.hydrateState(loaded);
  assert.equal(engine._computeUsageStats(NOW).monthlyTotalMinutes, 2);
});

test('a month larger than the cap is reported, not silently counted short', async () => {
  const { pool } = poolWith({ usage: [usageRow('a'), usageRow('b')] });
  const loaded = await store(pool, { CALL_BOOT_USAGE_MAX_ROWS: '2' }).loadState();
  assert.equal(loaded.usageTruncated, true, 'the caller can see that the counters cover a slice');
});

test('the boot window is configurable and reaches the query as a timestamp', async () => {
  const { pool, issued } = poolWith({});
  await store(pool, { CALL_BOOT_WINDOW_HOURS: '12' }).loadState();
  const rowQuery = issued.find((s) => s.sql.startsWith('(SELECT payload_json'));
  assert.equal(rowQuery.params[0], NOW - 12 * 3600 * 1000);
  assert.equal(rowQuery.params[2], 5000);
});

test('a live call is never dropped by the bound', async () => {
  // The engine acts on live calls, so they are selected by status, not by age.
  const { pool, issued } = poolWith({});
  await store(pool).loadState();
  const rowQuery = issued.find((s) => s.sql.startsWith('(SELECT payload_json'));
  assert.match(rowQuery.sql, /status NOT IN \('ENDED','REJECTED','MISSED','FAILED'\)/);
  assert.match(rowQuery.sql, /endedBillingRetry/, 'a call still retrying its billing is loaded too');
});
