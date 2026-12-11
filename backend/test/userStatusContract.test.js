// The contract that makes six `|| 'ACTIVE'` fallbacks in ledgerStore.js unreachable, and the only
// guard in the suite that can fail on it.
//
// The fallbacks are real code, not dead: read a user row with no status and getAdminAccountSummary
// answers ACTIVE, listUserStatuses answers ACTIVE, and the claims backfill writes that ACTIVE onto
// the user's document. What keeps them from ever firing is not the fallback and not a test - it is
// the column. Migration 004:4 added `status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN
// ('ACTIVE','SUSPENDED','BANNED'))`, so a row cannot carry nothing, and cannot carry a fourth word
// that no reader knows about. The memory store is the other half: it builds a user object in
// exactly one place and that literal sets the status.
//
// Both are contracts nobody tested. A migration that drops NOT NULL, or a second memory writer that
// omits the field, makes the fallbacks live and nothing in the suite goes red. These two cases are
// what goes red instead. Neither asserts how a reader behaves; they assert the shape the readers
// depend on, which is why they can fail for a reason worth reading.
//
// The Postgres half gates itself on AUDIT_PG_URL like every other database-backed test, and the
// postgres-money job fails if it skips there. Everything it writes - including the two mutations
// that prove the assertions can fail - runs in one transaction that is rolled back, so the shared
// test database is left exactly as it was found.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { runMigrations } from '../src/migrator.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

/** The three words the column accepts, and the only three any reader understands. */
const STATUS_WORDS = ['ACTIVE', 'BANNED', 'SUSPENDED'];

/**
 * What the database says about users.status: whether it can hold nothing, what it defaults to, and
 * which words its CHECK enumerates. Takes anything with `.query`, so the same reader runs on a
 * pool, a client and inside the transaction the mutation cases use.
 */
async function readStatusContract(db) {
  const col = await db.query(
    `SELECT is_nullable, column_default FROM information_schema.columns
      WHERE table_name = 'users' AND column_name = 'status'`
  );
  const check = await db.query(
    `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid = 'users'::regclass AND contype = 'c'
        AND pg_get_constraintdef(oid) LIKE '%SUSPENDED%'`
  );
  const definition = String(check.rows[0]?.def || '');
  return {
    exists: col.rowCount === 1,
    isNullable: col.rows[0]?.is_nullable ?? null,
    columnDefault: String(col.rows[0]?.column_default || ''),
    // `CHECK (status = ANY (ARRAY['ACTIVE'::text, 'SUSPENDED'::text, 'BANNED'::text]))`
    words: [...definition.matchAll(/'([A-Z_]+)'::text/g)].map((match) => match[1]).sort()
  };
}

function assertStatusContract(contract) {
  assert.ok(contract.exists, 'users.status exists on a migrated database');
  assert.equal(
    contract.isNullable,
    'NO',
    'users.status must be NOT NULL. Six readers in ledgerStore.js answer "ACTIVE" for a user row ' +
      'with no status - the admin identity line, the claims backfill, the public profile and the ' +
      'Postgres twins - and a nullable column turns every one of them into a fail-open. Restore it ' +
      'with a new migration; do not relax this case.'
  );
  assert.deepEqual(
    contract.words,
    STATUS_WORDS,
    'users.status must accept exactly ACTIVE, SUSPENDED and BANNED. A fourth word is a status no ' +
      'reader knows: assertAccountActive refuses only BANNED and SUSPENDED, the client gate walls ' +
      'on the same two, and everything else reads as usable. Adding a word means updating those ' +
      'readers in the same change.'
  );
  assert.match(
    contract.columnDefault,
    /'ACTIVE'/,
    'users.status still defaults to ACTIVE, which is what fills the row of a writer that omits it'
  );
}

test('a migrated database cannot hold a user row with no status, or a status nobody reads', { skip, timeout: 180_000 }, async () => {
  const pool = new pg.Pool({ connectionString: URL_DB, max: 1 });
  try {
    // The deploy path, applied to whatever this database is at: a migration set that has drifted is
    // what this case is for, and runMigrations refuses an edited migration by checksum before any
    // of it runs.
    await runMigrations(pool);
    const client = await pool.connect();
    try {
      assertStatusContract(await readStatusContract(client));

      // One transaction for everything that writes, rolled back at the end. A savepoint per statement
      // that is meant to fail, because a failed statement aborts the transaction it runs in.
      await client.query('BEGIN');
      await client.query('SAVEPOINT null_status');
      await assert.rejects(
        () => client.query(`INSERT INTO users (uid, status) VALUES ('status_contract_null', NULL)`),
        (err) => err.code === '23502',
        'the column refuses NULL, which is what makes the ACTIVE fallbacks unreachable'
      );
      await client.query('ROLLBACK TO SAVEPOINT null_status');

      await client.query('SAVEPOINT unknown_status');
      await assert.rejects(
        () => client.query(`INSERT INTO users (uid, status) VALUES ('status_contract_junk', 'PENDING')`),
        (err) => err.code === '23514',
        'the CHECK refuses a status word no reader knows'
      );
      await client.query('ROLLBACK TO SAVEPOINT unknown_status');

      const stored = await client.query(`INSERT INTO users (uid) VALUES ('status_contract_omitted') RETURNING status`);
      assert.equal(
        stored.rows[0].status,
        'ACTIVE',
        'a writer that omits the column stores ACTIVE, which is the real default the readers lean on'
      );

      // The two mutations that prove this case can fail, run against the same transaction and rolled
      // back with it. If either of these stopped throwing, the assertions above would be pinning
      // nothing.
      await client.query('ALTER TABLE users ALTER COLUMN status DROP NOT NULL');
      const nullable = await readStatusContract(client);
      assert.equal(nullable.isNullable, 'YES', 'the mutation took effect');
      assert.throws(
        () => assertStatusContract(nullable),
        /must be NOT NULL/,
        'dropping NOT NULL has to fail this case, or it is not guarding the contract'
      );

      // Put NOT NULL back before the second mutation, or this one would fail on the first assertion
      // again and never reach the words check it is meant to prove.
      await client.query('ALTER TABLE users ALTER COLUMN status SET NOT NULL');
      assertStatusContract(await readStatusContract(client));

      const constraint = await client.query(
        `SELECT conname FROM pg_constraint
          WHERE conrelid = 'users'::regclass AND contype = 'c'
            AND pg_get_constraintdef(oid) LIKE '%SUSPENDED%'`
      );
      await client.query(`ALTER TABLE users DROP CONSTRAINT ${constraint.rows[0].conname}`);
      const unchecked = await readStatusContract(client);
      assert.deepEqual(unchecked.words, [], 'the mutation took effect');
      assert.throws(
        () => assertStatusContract(unchecked),
        /exactly ACTIVE, SUSPENDED and BANNED/,
        'dropping the CHECK has to fail this case too'
      );
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
  } finally {
    await pool.end().catch(() => {});
  }
});

const LEDGER_SOURCE = readFileSync(new URL('../src/ledgerStore.js', import.meta.url), 'utf8');

/**
 * The memory half of the same contract: the store writes its users map in one place, and the object
 * it writes there carries a status. Returns the number of writers so the case can pin it at one.
 *
 * A scan rather than a behaviour check, because the question is not what the store does today - it
 * is whether a second construction path exists that could build a user without the field. A test
 * that only called ensureUser and looked at the answer would pass with three such paths beside it.
 */
function scanMemoryUserConstruction(source) {
  const writers = [...source.matchAll(/this\.users\.set\(/g)].length;
  assert.equal(
    writers,
    1,
    'the memory store must build a user in exactly one place. A second this.users.set() is a ' +
      'construction path nothing here covers, and if it omits status every reader that answers ' +
      'ACTIVE for a missing one starts answering it for real.'
  );
  const at = source.indexOf('this.users.set(');
  const literalStart = source.lastIndexOf('_ensureUserSync', at);
  const literal = source.slice(literalStart, at);
  assert.match(
    literal,
    /status:\s*'ACTIVE'/,
    'the one user literal no longer sets status, so every memory user is built without one and ' +
      'the ACTIVE fallbacks become the value rather than a guard'
  );
  assert.doesNotMatch(
    source,
    /this\.users\[[^\]]+\]\s*=/,
    'a second writer assigns into the users map by key, which bypasses the literal above'
  );
  return writers;
}

test('the memory store builds every user with a status, in one place', () => {
  assert.equal(scanMemoryUserConstruction(LEDGER_SOURCE), 1);

  // The scan can fail, proved here rather than claimed: a second writer, and the same literal with
  // its status line removed. Both are built from the real source, so a change to the scan that
  // stops catching them shows up as this test failing rather than as silence.
  assert.throws(
    () => scanMemoryUserConstruction(`${LEDGER_SOURCE}\n      this.users.set(safeUid, {});\n`),
    /exactly one place/,
    'a second writer has to fail the scan'
  );
  const at = LEDGER_SOURCE.indexOf('this.users.set(');
  const literalStart = LEDGER_SOURCE.lastIndexOf('_ensureUserSync', at);
  const withoutStatus =
    LEDGER_SOURCE.slice(0, literalStart) +
    LEDGER_SOURCE.slice(literalStart, at).replace(/[ \t]*status:\s*'ACTIVE',\n/, '') +
    LEDGER_SOURCE.slice(at);
  assert.notEqual(withoutStatus, LEDGER_SOURCE, 'the mutation removed the status line');
  assert.throws(
    () => scanMemoryUserConstruction(withoutStatus),
    /no longer sets status/,
    'a literal without status has to fail the scan'
  );

  // And the behaviour the scan stands for: every user the store can hold carries one of the three
  // words, through the paths that create and change an account.
  const store = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000 });
  return (async () => {
    await store.ensureUser({ uid: 'status_contract_plain', displayName: 'plain', email: 'p@huh.app' });
    await store.ensureUser({ uid: 'status_contract_treasury' });
    await store.ensureUser({ uid: 'status_contract_deleted', displayName: 'gone', email: 'g@huh.app' });
    await store.deleteUserAccount({ uid: 'status_contract_deleted' });
    assert.ok(store.users.size >= 3, 'the store holds the users this case created');
    for (const [uid, user] of store.users) {
      assert.ok(
        STATUS_WORDS.includes(user.status),
        `${uid} carries status ${JSON.stringify(user.status)}; every memory user must carry one of ${STATUS_WORDS.join(', ')}`
      );
    }
  })();
});
