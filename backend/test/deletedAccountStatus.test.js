// A deleted account is not an active one, and the ledger had no way to say so.
//
// `users.status` is CHECK (ACTIVE, SUSPENDED, BANNED) (backend/sql/schema.sql:30) and deletion only
// sets `deleted_at`, so both stores answered `status: 'ACTIVE'` for an account that had been deleted
// and scrubbed - while the Firestore document the client reads said DELETED. Every consumer of the
// ledger's status was told the account was fine.
//
// The deleted flag is the record and the status is derived from it, in one place per store. These
// cases hold the derivation in both stores, and hold it to being a read: the Postgres column still
// says ACTIVE after the account reads DELETED, so nothing is rewritten and no row has to agree with
// a second field.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { MemoryLedgerStore, PostgresLedgerStore } from '../src/ledgerStore.js';
import { runMigrations } from '../src/migrator.js';
import { closePoolAndDropDatabase } from './helpers/pgTeardown.js';
import { grantLedgerAdminRole } from './helpers/ledgerAdminRoles.js';
import { createCallServer } from '../src/server.js';

const ENV = {
  BANK_ENCRYPTION_KEY: 'k'.repeat(32),
  FIRST_PURCHASE_BONUS_PERCENT: '0',
  RANK_GIFT_DISCOUNT_ENABLED: 'false'
};

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

const memoryStore = () => new MemoryLedgerStore({ env: ENV, nowProvider: () => 1_750_000_000_000 });

test('a deleted account answers DELETED, not the status its row still holds', async () => {
  const store = memoryStore();
  await store.ensureUser({ uid: 'gone', displayName: 'gone' });
  assert.equal((await store.ensureUser({ uid: 'gone' })).user.status, 'ACTIVE', 'before deletion');

  await store.deleteUserAccount({ uid: 'gone' });

  assert.equal((await store.ensureUser({ uid: 'gone' })).user.status, 'DELETED');
  // The gate state is the read the client's gate and the revocation retry both go through, and it
  // is a different method: it has to answer the same thing.
  assert.equal((await store.getUserGateState('gone')).user.status, 'DELETED');
});

test('the derivation does not flatten the statuses a live account can hold', async () => {
  const store = memoryStore();
  await store.ensureUser({ uid: 'reviewer', displayName: 'admin' });
  await store.ensureUser({ uid: 'suspended', displayName: 'suspended' });
  // setUserStatus refuses a reviewer who cannot change status, so the reviewer is made an admin
  // through the repository's own helper. What is asserted is the read, not the permission.
  await grantLedgerAdminRole(store, 'reviewer');
  await store.setUserStatus({ reviewerUid: 'reviewer', targetUid: 'suspended', status: 'SUSPENDED', reason: 'test' });

  assert.equal((await store.ensureUser({ uid: 'suspended' })).user.status, 'SUSPENDED');
  await store.deleteUserAccount({ uid: 'suspended' });
  assert.equal(
    (await store.ensureUser({ uid: 'suspended' })).user.status,
    'DELETED',
    'deletion is terminal: it outranks the status the row holds'
  );
});

/**
 * The same three answers against a real Postgres, plus the one the memory store cannot show: the
 * column itself is untouched, so the DELETED the caller sees is derived rather than stored.
 */
export async function deletedStatusScenario(pool) {
  const store = new PostgresLedgerStore({ pool, env: ENV });
  await store.ensureUser({ uid: 'pg_gone', displayName: 'pg_gone' });
  await store.ensureUser({ uid: 'pg_live', displayName: 'pg_live' });

  assert.equal((await store.ensureUser({ uid: 'pg_gone' })).user.status, 'ACTIVE', 'before deletion');

  await store.deleteUserAccount({ uid: 'pg_gone' });

  assert.equal((await store.ensureUser({ uid: 'pg_gone' })).user.status, 'DELETED');
  assert.equal((await store.getUserGateState('pg_gone')).user.status, 'DELETED');
  assert.equal((await store.ensureUser({ uid: 'pg_live' })).user.status, 'ACTIVE', 'a live account is untouched');

  const row = await pool.query('SELECT status, deleted_at FROM users WHERE uid = $1', ['pg_gone']);
  assert.equal(row.rowCount, 1);
  assert.equal(row.rows[0].status, 'ACTIVE', 'the column still holds what the CHECK constraint allows');
  assert.ok(row.rows[0].deleted_at, 'and the deletion is recorded where it always was');
}

test('a deleted account answers DELETED on Postgres, derived from the row and not written to it', { skip, timeout: 180_000 }, async () => {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const name = `huh_delstat_${process.pid}_${Date.now().toString(36)}`;
  const freshUrl = new URL(URL_DB);
  freshUrl.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    pool = new pg.Pool({ connectionString: freshUrl.toString(), max: 4 });
    await runMigrations(pool);
    await deletedStatusScenario(pool);
  } finally {
    const closer = new pg.Client({ connectionString: URL_DB });
    await closer.connect().catch(() => {});
    await closePoolAndDropDatabase({ admin: closer, pool, name });
    await closer.end().catch(() => {});
  }
});

/**
 * The consumer this exists for, through the real request path.
 *
 * A revocation mark that failed to land is retried on the account's next authenticated request, with
 * `gateState.user.status` as the argument (`backend/src/server.js:1284`). For a deleted account that
 * argument used to be ACTIVE, and `markAccessRevoked` reads ACTIVE as "re-activate": it takes the
 * clear branch and deletes the revocation mark off a deleted account's document
 * (`backend/src/server.js:404-415`). With the status derived from `deleted_at`, the same retry writes
 * DELETED instead. Nothing in this file changes that code; the ledger's answer is what changed.
 */
test('a deleted account\'s failed revocation mark is retried as DELETED, not as a reactivation', async () => {
  const attempts = [];
  const bridge = {
    setDocument: async (args) => {
      attempts.push({ path: args.path, fields: args.fields });
      return { configured: true, ok: true };
    },
    deleteDocumentFields: async (args) => {
      attempts.push({ path: args.path, cleared: args.fieldPaths });
      return { configured: true, ok: true };
    },
    syncUserClaims: async () => ({ configured: true, ok: true }),
    disableAndRevokeUser: async () => ({ configured: true, ok: true })
  };
  const ledger = new MemoryLedgerStore({});
  const created = createCallServer({
    env: { LIVEKIT_URL: 'wss://test.livekit.local', LIVEKIT_API_KEY: 'lk', LIVEKIT_API_SECRET: 'lk-test' },
    ledger,
    tokenVerifier: async (token) => (token === 'gone_tok' ? { uid: 'gone_retry', name: 'Gone', email: 'g@huh.app' } : null),
    firebaseAdminBridge: bridge
  });
  const srv = await new Promise((resolve) => {
    created.server.listen(0, '127.0.0.1', () => resolve({
      baseUrl: `http://127.0.0.1:${created.server.address().port}`,
      close: () => new Promise((r) => created.server.close(r))
    }));
  });
  try {
    await ledger.ensureUser({ uid: 'gone_retry', displayName: 'gone_retry' });
    await ledger.deleteUserAccount({ uid: 'gone_retry' });
    // The mark a previous write failed to land. Set after the deletion, so this is the retry's own
    // path and not the deletion route's explicit DELETED write.
    await ledger.markAccessRevokePending({ uid: 'gone_retry' });
    attempts.length = 0;

    await fetch(`${srv.baseUrl}/api/auth/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer gone_tok' },
      body: '{}'
    }).catch(() => null);

    const written = attempts.find((a) => a.fields && a.fields.accessRevokedReason);
    const cleared = attempts.find((a) => a.cleared);
    assert.equal(
      cleared,
      undefined,
      `a deleted account must not have its revocation cleared: ${JSON.stringify(cleared)}`
    );
    assert.ok(written, `the retry wrote nothing: ${JSON.stringify(attempts)}`);
    assert.equal(written.fields.accessRevokedReason, 'DELETED');
  } finally {
    await srv.close();
  }
});
