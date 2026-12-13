// The Postgres invite surface that needs no database: the row mapping and the expiry transition.
//
// The rest of the Postgres twin is exercised against a real PostgreSQL in the postgres-money job, and
// nowhere else - which is exactly how the first CI run on this branch found that the EXPIRED write was
// being rolled back with the refusal that noticed it. These two pieces are pure enough to pin here,
// with a stub that records what they send, so the guard they rely on is asserted rather than assumed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PostgresLedgerStore } from '../src/ledgerStore.js';

const BANK_KEY = 'k'.repeat(32);
const NOW = 1_750_000_000_000;

function storeWithStub({ expireRowCount = 1 } = {}) {
  const calls = [];
  const pool = {
    query: async (sql, params) => {
      calls.push({ sql, params });
      if (sql.includes("SET state = 'EXPIRED'")) {
        return expireRowCount > 0
          ? { rowCount: 1, rows: [{ inviter_uid: 'primary', expires_at: new Date(NOW - 1000) }] }
          : { rowCount: 0, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    }
  };
  const store = new PostgresLedgerStore({
    pool,
    nowProvider: () => NOW,
    env: { BANK_ENCRYPTION_KEY: BANK_KEY, AGENCIES_ENABLED: 'true' }
  });
  return { store, calls };
}

test('a Postgres invite row maps to the shape the app reads, with no field invented', () => {
  const { store } = storeWithStub();
  const mapped = store._mapAgencyInviteRow({
    id: 'agin_1',
    agency_id: 'ag_primary',
    inviter_uid: 'primary',
    invitee_phone: '+201000000123',
    invitee_email: null,
    commission_percent: '20',
    state: 'PENDING',
    created_at: new Date(NOW - 5000),
    expires_at: new Date(NOW + 5000),
    decided_at: null,
    accepted_uid: null
  });
  assert.equal(mapped.id, 'agin_1');
  assert.equal(mapped.agencyId, 'ag_primary');
  assert.equal(mapped.inviterUid, 'primary');
  assert.equal(mapped.inviteeEmail, '', 'a null address is empty, not the string "null"');
  assert.equal(mapped.commissionPercent, 20, 'the rate is a number, not the string the column returns');
  assert.equal(mapped.createdAtMs, NOW - 5000);
  assert.equal(mapped.decidedAtMs, null, 'an undecided offer has no decision time');
  assert.equal(mapped.acceptedUid, null);
});

test('the stale-offer transition is guarded on PENDING and on the clock, and it is audited', async () => {
  const { store, calls } = storeWithStub({ expireRowCount: 1 });

  await store._expireStaleInviteBeforeTx('agin_1');

  assert.equal(calls.length, 2, 'the transition and its audit row, nothing else');
  const update = calls[0];
  assert.match(update.sql, /UPDATE agency_invites SET state = 'EXPIRED'/);
  // The guard is the whole point: a second transition of the same offer must not overwrite a
  // decision somebody already made, and a row that is not past its date must not be expired early.
  assert.match(update.sql, /WHERE id = \$1 AND state = 'PENDING'/);
  assert.match(update.sql, /expires_at <= to_timestamp/);
  assert.equal(update.params[0], 'agin_1');
  assert.equal(update.params[1], NOW, 'the clock is the store s, so a test can move it');
  assert.match(calls[1].sql, /INSERT INTO audit_logs .*AGENCY_INVITE_EXPIRED/);
  assert.equal(calls[1].params[0], 'agin_1');
});

test('an offer that is not stale writes nothing at all', async () => {
  const { store, calls } = storeWithStub({ expireRowCount: 0 });

  await store._expireStaleInviteBeforeTx('agin_2');
  await store._expireStaleInviteBeforeTx('');

  assert.equal(calls.length, 1, 'one guarded UPDATE that matched nothing, and no audit row');
  assert.match(calls[0].sql, /WHERE id = \$1 AND state = 'PENDING'/);
});

test('an invite already past its date is expired on the read that notices it', async () => {
  const { store, calls } = storeWithStub({ expireRowCount: 1 });
  const invite = { id: 'agin_3', state: 'PENDING', expiresAtMs: NOW - 1, inviterUid: 'primary' };

  const after = await store._expireInviteIfStaleTx({ query: poolQuery(calls, 1) }, invite);

  assert.equal(after.state, 'EXPIRED', 'the caller sees the state the row now has');
  assert.ok(after.decidedAtMs, 'and when it was decided');
  assert.equal(calls.length, 2);
});

test('an invite still inside its window is left exactly as it was', async () => {
  const { store, calls } = storeWithStub();
  const invite = { id: 'agin_4', state: 'PENDING', expiresAtMs: NOW + 1, inviterUid: 'primary' };

  const after = await store._expireInviteIfStaleTx({ query: poolQuery(calls, 1) }, invite);

  assert.equal(after.state, 'PENDING');
  assert.equal(after.decidedAtMs, undefined);
  assert.equal(calls.length, 0, 'no statement is sent for a row that needs nothing');
});

/** A client that answers the transition the way the pool stub does, and records the call. */
function poolQuery(calls, rowCount) {
  return async (sql, params) => {
    calls.push({ sql, params });
    return rowCount > 0
      ? { rowCount: 1, rows: [{ decided_at: new Date(NOW) }] }
      : { rowCount: 0, rows: [] };
  };
}
