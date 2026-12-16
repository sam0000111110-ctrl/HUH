import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PostgresLedgerStore } from '../src/ledgerStore.js';

// A payout row's accountDeleted is read by a human deciding whether to release money. Reporting
// false for a row whose query never joined users is worse than reporting nothing: it says "live
// account" about a row nobody looked up.

function mapper() {
  const store = Object.create(PostgresLedgerStore.prototype);
  store.now = () => 1_750_000_000_000;
  store.payoutHoldMs = 0;
  return store;
}

const row = (extra = {}) => ({
  id: 'payout_1',
  uid: 'u_1',
  display_name: 'u_1',
  amount_coins: 500,
  usd_equivalent_cents: 200,
  payout_method: 'BANK_TRANSFER',
  bank_account_holder: 'Sam Adam',
  bank_name: 'CIB',
  iban_or_account: 'EG380019000500000000263180002',
  status: 'PENDING_REVIEW',
  earliest_review_at: new Date(1_750_000_000_000),
  created_at: new Date(1_750_000_000_000),
  ...extra
});

test('the payout mapper distinguishes not-looked-up from known-live', () => {
  const store = mapper();
  assert.equal(store._mapPayoutRequest(row()).accountDeleted, null, 'no deleted_at column means nobody looked');
  assert.equal(store._mapPayoutRequest(row({ deleted_at: null })).accountDeleted, false, 'joined and live');
  assert.equal(store._mapPayoutRequest(row({ deleted_at: new Date(1_750_000_000_000) })).accountDeleted, true, 'joined and deleted');
});

test('the two payout reads that map every row for an admin carry the deleted state', () => {
  const src = fs.readFileSync(new URL('../src/ledger/postgresLedgerStore.js', import.meta.url), 'utf8');
  // A structural check, and it is only that: it pins that the agency dashboard's payouts list and
  // the admin overview both select u.deleted_at, because the mapper now says null when they do not.
  assert.equal(src.includes('SELECT p.*, u.deleted_at FROM payout_requests p LEFT JOIN users u ON u.uid = p.uid\n          WHERE p.uid = $1'), true);
  assert.equal(src.includes('`SELECT p.*, u.deleted_at FROM payout_requests p LEFT JOIN users u ON u.uid = p.uid`'), true);
});
