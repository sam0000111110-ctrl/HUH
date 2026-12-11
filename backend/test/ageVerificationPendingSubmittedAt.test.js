// The PENDING 409 answers submittedAtMs the same way on both stores.
//
// Memory answered `Number(existing.submittedAtMs || 0)`; Postgres answered null when the row had no
// submitted_at. The same refusal therefore carried a different body depending on which store the
// deployment runs, and a client reading submittedAtMs got 0 on one and null on the other - a
// submission in 1970 that never happened.
//
// Nothing reads the field. The Kotlin client's only mention of it is the declaration at
// app/src/main/java/com/example/data/remote/BackendPlatformApi.kt:394, and the refusal body is parsed
// by extractErrorInfo, which reads `error` and `message` only, out of the {error, message, details}
// body server.js answers a CallEngineError with. So the honest shape is the one that claims no time
// nobody recorded: null.
//
// submitted_at is TIMESTAMPTZ NOT NULL DEFAULT NOW() (backend/migrations/001_initial_schema.sql:129),
// so the two stores only ever disagreed in a state one of them cannot store. The table below names,
// per row, which stores can hold its input: the absent state is real for a memory record (seeded, or
// written before the field existed) and impossible for a Postgres row, so its Postgres half drives
// the same function with a query that hands it the row the column forbids. The last test asserts the
// column is still NOT NULL, so the day it is relaxed a live row can carry no timestamp and that stub
// stops being hypothetical.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, createLedgerStore } from '../src/ledgerStore.js';
import { runMigrations } from '../src/migrator.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

// A submission instant, written out, so the body is read against a number rather than against a clock.
const SUBMITTED_AT_MS = 1_760_000_000_000;
const NOW_MS = SUBMITTED_AT_MS + 60_000;
const UID = 'u_pending_shape';

/**
 * Every state a pending submission can be in, and the body each store must answer for it.
 *
 * `memory` and `postgres` say how to put that store into the state, and null says the store cannot
 * hold it. `live` marks the Postgres row that is written to the database; without it the row is
 * handed to the same function by a stub query, because the column forbids it.
 */
const PENDING_CASES = [
  {
    label: 'a submission on file',
    memory: { status: 'PENDING_REVIEW', submittedAtMs: SUBMITTED_AT_MS },
    postgres: { live: true, row: { status: 'PENDING_REVIEW', submitted_at: new Date(SUBMITTED_AT_MS) } },
    expected: SUBMITTED_AT_MS
  },
  {
    label: 'a pending record with no timestamp, which only the memory store can hold',
    memory: { status: 'PENDING_REVIEW' },
    postgres: null,
    expected: null
  },
  {
    label: 'a pending row with no timestamp, the shape the column forbids',
    memory: null,
    postgres: { live: false, row: { status: 'PENDING_REVIEW', submitted_at: null } },
    expected: null
  }
];

/** The body the route sends: server.js answers a CallEngineError with exactly these three fields. */
const body = (err) => ({ error: err.code, message: err.message, details: err.details });

// One store, and so one pool, for the whole file. A PGlite socket server serves a single connection:
// a second pool beside the first is reset mid-query ("Connection terminated unexpectedly"), which
// is how the schema case below first failed while the parity case passed.
let sharedStore = null;
async function pgStore() {
  if (!sharedStore) {
    const store = await createLedgerStore({ ...process.env, DATABASE_URL: URL_DB, NODE_ENV: 'test' });
    assert.ok(store.pool, 'this case is worthless against the memory store');
    await runMigrations(store.pool);
    await store.pool.query(
      `INSERT INTO users (uid, display_name) VALUES ($1, 'pending') ON CONFLICT (uid) DO NOTHING`,
      [UID]
    );
    sharedStore = store;
  }
  return sharedStore;
}
test.after(async () => {
  if (sharedStore?.pool) await sharedStore.pool.end().catch(() => {});
});

/** The memory store's refusal for one record, through the method submitAgeVerification calls. */
function memoryRefusal(record) {
  const store = new MemoryLedgerStore({ nowProvider: () => NOW_MS });
  store.ageVerifications.set(UID, { uid: UID, ...record });
  try {
    store._assertAgeSubmissionAllowed(UID, NOW_MS);
  } catch (err) {
    if (!err || !err.code) throw err; // a crash is not a refusal
    return err;
  }
  throw new Error(`the memory store refused nothing for ${JSON.stringify(record)}`);
}

/** The Postgres store's refusal for one row, either written to the database or handed over by a stub. */
async function postgresRefusal(store, { live, row }) {
  let query;
  if (live) {
    await store.pool.query(
      `INSERT INTO age_verifications (uid, dob, age_years, status, submitted_at, accepted_terms_at, accepted_privacy_at)
       VALUES ($1, '1990-01-01', 30, $2, $3, 0, 0)
       ON CONFLICT (uid) DO UPDATE SET status = $2, submitted_at = $3`,
      [UID, row.status, row.submitted_at]
    );
    query = (sql, params) => store.pool.query(sql, params);
  } else {
    // The column refuses this row, so it is handed to the same function instead of written.
    query = async () => ({ rowCount: 1, rows: [row] });
  }
  try {
    await store._assertAgeSubmissionAllowedVia(query, UID, NOW_MS);
  } catch (err) {
    if (!err || !err.code) throw err;
    return err;
  }
  throw new Error(`the Postgres store refused nothing for ${JSON.stringify(row)}`);
}

test('the memory store answers null, not 0, when a pending record carries no timestamp', () => {
  for (const pendingCase of PENDING_CASES.filter((c) => c.memory)) {
    const err = memoryRefusal(pendingCase.memory);
    assert.equal(err.code, 'AGE_VERIFICATION_PENDING', pendingCase.label);
    assert.equal(err.statusCode, 409, pendingCase.label);
    assert.equal(err.details.submittedAtMs, pendingCase.expected, `memory submittedAtMs, ${pendingCase.label}`);
  }
});

test('both stores answer the same body for the same pending state', { skip, timeout: 120_000 }, async () => {
  const store = await pgStore();
  for (const pendingCase of PENDING_CASES) {
    const pgErr = pendingCase.postgres ? await postgresRefusal(store, pendingCase.postgres) : null;
    const memErr = pendingCase.memory ? memoryRefusal(pendingCase.memory) : null;
    for (const [side, err] of [['Postgres', pgErr], ['memory', memErr]]) {
      if (!err) continue;
      assert.equal(err.code, 'AGE_VERIFICATION_PENDING', `${side} code, ${pendingCase.label}`);
      assert.equal(err.statusCode, 409, `${side} status, ${pendingCase.label}`);
      assert.equal(err.details.submittedAtMs, pendingCase.expected, `${side} submittedAtMs, ${pendingCase.label}`);
    }
    if (pgErr && memErr) {
      assert.deepEqual(body(pgErr), body(memErr), `the two stores disagree, ${pendingCase.label}`);
    }
  }
});

test('submitted_at is still NOT NULL, so the absent Postgres row stays an impossible state', { skip, timeout: 60_000 }, async () => {
  const store = await pgStore();
  const res = await store.pool.query(
    `SELECT is_nullable FROM information_schema.columns
      WHERE table_name = 'age_verifications' AND column_name = 'submitted_at'`
  );
  assert.equal(res.rowCount, 1, 'age_verifications.submitted_at is not in the schema this test read');
  assert.equal(
    res.rows[0].is_nullable,
    'NO',
    'the column is nullable now, so a live pending row can carry no timestamp and the stub case in PENDING_CASES is no longer testing an impossible state: add a real Postgres row to that case and delete the stub'
  );
});
