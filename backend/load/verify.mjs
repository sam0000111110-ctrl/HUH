#!/usr/bin/env node
/**
 * Post-run invariants: did the money come out right?
 *
 * The load client reports HTTP outcomes. This checks the database the server wrote to, because a
 * 200 is the server's opinion and the ledger is the fact. Three things it can catch that an error
 * count cannot:
 *
 *   - a charge that answered 200 but never reached the ledger (a lost write),
 *   - a ledger entry with no matching successful request (a double charge),
 *   - an account whose balance disagrees with its own newest ledger entry (a torn transaction).
 *
 * Usage:
 *   DATABASE_URL=... node load/verify.mjs --result /tmp/load.json
 */
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { MONEY_ENTRY_TYPES } from './mixed-load.mjs';

const { Pool } = pg;

/**
 * Ledger entry type -> the client-side counter that should match it.
 *
 * The counts are compared exactly. A tolerance here would be a way for a lost charge to pass, and
 * the whole point of running the writes is to notice when they are lost.
 */
export function expectedCharges(result) {
  // Written by the load client as it runs, warmup included. The fallback sums the level summaries
  // for a result file from an older run that did not carry the counter.
  if (result.moneyCharges) return { ...result.moneyCharges };
  const out = {};
  for (const level of result.levels || []) {
    for (const [endpointId, entryType] of Object.entries(MONEY_ENTRY_TYPES)) {
      const e = (level.summary?.endpoints || []).find((x) => x.endpoint === endpointId);
      if (!e) continue;
      out[entryType] = (out[entryType] || 0) + e.ok;
    }
  }
  return out;
}

export async function checkInvariants({ pool, result }) {
  const startedAt = new Date(Number(result.runStartedAtMs)).toISOString();
  const endedAt = new Date(Number(result.runEndedAtMs) + 2000).toISOString();
  const checks = [];

  const negative = await pool.query(
    `SELECT count(*)::int AS n FROM wallet_accounts WHERE points_balance < 0 OR debt_coins < 0`
  );
  checks.push({
    name: 'no negative balances',
    ok: negative.rows[0].n === 0,
    detail: `${negative.rows[0].n} accounts with a negative balance`
  });

  const drift = await pool.query(
    `SELECT count(*)::int AS n FROM (
       SELECT w.uid, w.points_balance,
              (SELECT e.balance_after FROM ledger_entries e
                WHERE e.uid = w.uid AND e.bucket = 'POINTS'
                ORDER BY e.created_at DESC, e.id DESC LIMIT 1) AS last_balance
         FROM wallet_accounts w
        WHERE w.uid LIKE 'load_u%'
     ) t
     WHERE t.last_balance IS DISTINCT FROM t.points_balance`
  );
  checks.push({
    // POINTS only: a gift also writes a HOST_EARNINGS row for the recipient, which moves a different
    // counter. Comparing the points balance against that row would fail on every recipient.
    name: 'points balance equals its newest POINTS ledger entry',
    ok: drift.rows[0].n === 0,
    detail: `${drift.rows[0].n} accounts disagree with their own ledger`
  });

  const duplicates = await pool.query(
    `SELECT count(*)::int AS n FROM (
       SELECT idempotency_key FROM ledger_entries GROUP BY idempotency_key HAVING count(*) > 1
     ) t`
  );
  checks.push({
    name: 'no duplicated idempotency key',
    ok: duplicates.rows[0].n === 0,
    detail: `${duplicates.rows[0].n} keys used twice`
  });

  const charged = await pool.query(
    `SELECT entry_type, count(*)::int AS n FROM ledger_entries
      WHERE created_at >= $1 AND created_at <= $2 AND uid LIKE 'load_u%'
      GROUP BY entry_type`,
    [startedAt, endedAt]
  );
  const chargedByType = {};
  for (const row of charged.rows) chargedByType[row.entry_type] = row.n;
  const expected = expectedCharges(result);
  for (const [entryType, count] of Object.entries(expected)) {
    const actual = chargedByType[entryType] || 0;
    checks.push({
      name: `${entryType} ledger entries match the ${count} answered charges`,
      ok: actual === count,
      detail: `ledger ${actual}, client ${count}`
    });
  }

  return checks;
}

async function main() {
  const args = process.argv.slice(2);
  const resultIndex = args.indexOf('--result');
  const resultPath = resultIndex >= 0 ? args[resultIndex + 1] : null;
  if (!process.env.DATABASE_URL || !resultPath) {
    console.error('Usage: DATABASE_URL=... node load/verify.mjs --result /tmp/load.json');
    process.exitCode = 2;
    return;
  }
  const result = JSON.parse(readFileSync(resultPath, 'utf8'));
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.PG_SSL === 'false' ? false : undefined,
    max: 2
  });
  try {
    const checks = await checkInvariants({ pool, result });
    let failed = 0;
    console.log('');
    console.log('LEDGER INVARIANTS (after the run)');
    for (const check of checks) {
      if (!check.ok) failed += 1;
      console.log(`  ${check.ok ? 'PASS' : 'FAIL'}  ${check.name}${check.ok ? '' : ` - ${check.detail}`}`);
    }
    console.log('');
    if (failed > 0) {
      console.log(`VERDICT: FAIL (correctness) - ${failed} ledger invariant(s) broken`);
      process.exitCode = 1;
    } else {
      console.log('VERDICT: PASS - the writes the run made are in the ledger exactly once');
    }
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && process.argv[1].endsWith('verify.mjs')) {
  main().catch((err) => {
    console.error('Verify failed:', err?.message || err);
    process.exitCode = 1;
  });
}
