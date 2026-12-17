import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The ledger's money rows used to take created_at from the column default, which is the database
// clock, while the memory store stamped the same rows from the store clock and the dashboard's
// month window read the store clock on one side and NOW() on the other. Each store was internally
// consistent, so production agreed; the two diverge the moment a clock is injected (a replay, a
// backfill, skew between the app server and the database) and then one gift counts in December in
// one store and January in the other. This file holds that shut from the source side: every
// INSERT INTO ledger_entries has to name created_at and pass the store's clock, and neither store
// may measure the month window against a clock other than the one that stamped the rows.
const here = path.dirname(fileURLToPath(import.meta.url));
const storeSource = readFileSync(path.join(here, '..', 'src', 'ledgerStore.js'), 'utf8');
const postgresSource = readFileSync(path.join(here, '..', 'src', 'ledger', 'postgresLedgerStore.js'), 'utf8');

// One entry per INSERT INTO ledger_entries, carrying the statement text (the template literal up to
// its closing backtick) and the parameter array that follows it.
function ledgerInserts(source) {
  const lines = source.split('\n');
  const found = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (!lines[i].includes('INSERT INTO ledger_entries')) continue;
    let j = i;
    while (j < lines.length) {
      const line = lines[j].trimEnd();
      if (j > i && (line.endsWith('`') || line.endsWith('`,'))) break;
      j += 1;
    }
    // The argument list after the statement: from the next '[' to its matching ']'.
    let k = j + 1;
    while (k < lines.length && !lines[k].includes('[')) k += 1;
    let depth = 0;
    let end = k;
    for (; end < lines.length; end += 1) {
      for (const ch of lines[end]) {
        if (ch === '[') depth += 1;
        else if (ch === ']') {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      if (depth === 0) break;
    }
    found.push({
      line: i + 1,
      stmt: lines.slice(i, j + 1).join('\n'),
      args: lines.slice(k, Math.min(end + 1, lines.length)).join('\n'),
    });
    i = end;
  }
  return found;
}

const memoryInserts = ledgerInserts(storeSource);
const postgresInserts = ledgerInserts(postgresSource);
const inserts = [...memoryInserts, ...postgresInserts];

test('every ledger insert is found, so the checks below cannot pass on an empty list', () => {
  // The count is the guard: a new INSERT INTO ledger_entries makes this fail, which is the point -
  // the author has to stamp the row rather than inherit the database clock. Update the number only
  // after the new statement names created_at and passes this.now().
  //
  // 38, not 37, since the treasury charge grew a second INSERT: with PLATFORM_REVENUE_SNAPSHOT_ENABLED
  // on it writes the PLATFORM_REVENUE row without the balance it used to read (balance_after NULL) and
  // without the wallet update, and it is a separate statement rather than a conditional column so the
  // flag-off path keeps the statement it always had. It passes this.now() like the other 37.
  assert.equal(memoryInserts.length, 0, 'the Memory implementation has no SQL ledger_entries inserts');
  assert.equal(postgresInserts.length, 38, 'the Postgres implementation owns all 38 INSERT INTO ledger_entries statements');
  assert.equal(
    inserts.length,
    38,
    `expected 38 ledger inserts across ledgerStore.js (${memoryInserts.length} Memory) and postgresLedgerStore.js (${postgresInserts.length} Postgres), found ${inserts.length}; if an INSERT was added, stamp it with created_at = this.now() and raise the count`
  );
});

test('no ledger insert leaves created_at to the column default', () => {
  const unstamped = inserts.filter((site) => {
    const columns = site.stmt.slice(site.stmt.indexOf('(', site.stmt.indexOf('ledger_entries')) + 1, site.stmt.indexOf(')'));
    if (!/\bcreated_at\b/.test(columns)) return true;
    return !/to_timestamp\(\$\d+::double precision\/1000\)/.test(site.stmt);
  });
  assert.deepEqual(
    unstamped.map((site) => site.line),
    [],
    'these ledger inserts let the database stamp created_at: ' + unstamped.map((site) => site.line).join(', ')
  );
});

test('every ledger insert passes the store clock as the stamp argument', () => {
  const missing = inserts.filter((site) => !/\bthis\.now\(\)/.test(site.args));
  assert.deepEqual(
    missing.map((site) => site.line),
    [],
    'these ledger inserts do not pass this.now() in their parameter array: ' + missing.map((site) => site.line).join(', ')
  );
});

test('the stamp argument is the highest parameter of each statement, so no index is reused', () => {
  const wrong = [];
  for (const site of inserts) {
    const stamp = site.stmt.match(/to_timestamp\(\$(\d+)::double precision\/1000\)/);
    if (!stamp) continue;
    const stampIndex = Number(stamp[1]);
    const others = [...site.stmt.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
    const highestOther = Math.max(...others.filter((n) => n !== stampIndex), 0);
    if (stampIndex !== highestOther + 1) wrong.push(site.line);
  }
  assert.deepEqual(wrong, [], 'these ledger inserts stamp with a parameter index that collides: ' + wrong.join(', '));
});

test('the Postgres month window reads the store clock, not the database clock', () => {
  const dbClockWindows = [storeSource, postgresSource].flatMap((source) => source.match(/date_trunc\('month', NOW\(\)/g) || []);
  assert.deepEqual(dbClockWindows, [], 'a month window in either store must not measure against NOW()');
  const storeClockWindows = postgresSource.match(/date_trunc\('month', to_timestamp\(\$2::double precision\/1000\)/g) || [];
  assert.equal(storeClockWindows.length, 2, 'the two Postgres figures-query windows must measure from the store clock');
});

test('the memory month window reads the store clock', () => {
  const memoryWindow = storeSource.match(/const monthStartMs = Date\.UTC\(nowDate\.getUTCFullYear\(\), nowDate\.getUTCMonth\(\), 1\);/g) || [];
  assert.equal(memoryWindow.length, 1, 'the memory month window should be derived from this.now()');
  assert.match(storeSource, /const nowDate = new Date\(this\.now\(\)\);/, 'the memory month window must start from the store clock');
});

// The cases above prove the shape of the fix: every insert names created_at and passes this.now().
// They cannot prove the value in the row came from the store rather than from the database, and
// that is the defect - the recorded time of every money row was whatever the database thought it
// was. This case pins the value: with nowProvider fixed to a known instant far from the real clock,
// the row's created_at has to be that instant. Run by the postgres-money job; skipped without
// AUDIT_PG_URL.
const PG_URL = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skipPg = PG_URL ? false : 'no Postgres configured (set AUDIT_PG_URL)';

test('postgres: a money row records the store clock, not the database clock', { skip: skipPg }, async () => {
  const { createLedgerStore } = await import('../src/ledgerStore.js');
  const STAMP_MS = Date.UTC(2024, 0, 15, 12, 34, 56, 789);
  const store = await createLedgerStore({
    ...process.env,
    DATABASE_URL: PG_URL,
    FIRST_PURCHASE_BONUS_PERCENT: '0',
    BANK_ENCRYPTION_KEY: 'k'.repeat(32)
  });
  const stampUid = `stamp_${process.pid}_${Date.now().toString(36)}`;
  await store.ensureUser({ uid: stampUid, displayName: stampUid });
  const realNow = store.now;
  store.now = () => STAMP_MS;
  try {
    await store.claimDailyBonus({ uid: stampUid, deviceId: `stamp-device-${process.pid}` });
  } finally {
    store.now = realNow;
  }
  const res = await store.pool.query(
    'SELECT created_at FROM ledger_entries WHERE uid = $1 ORDER BY created_at DESC LIMIT 1',
    [stampUid]
  );
  assert.equal(res.rowCount, 1, 'the daily claim should have written one ledger row');
  const recorded = new Date(res.rows[0].created_at).getTime();
  assert.equal(recorded, STAMP_MS, `created_at must be the store clock ${STAMP_MS}, got ${recorded}`);
  assert.ok(
    Math.abs(recorded - Date.now()) > 24 * 3600 * 1000,
    'the row must not be stamped with the database clock'
  );
});
