// The treasury credit's position in the gift transaction, held to two promises.
//
// 1. With TREASURY_CREDIT_LAST off (the default), the credit is taken where it has always been:
//    before the activity counters and the gift event. A run without the flag is the run it was.
// 2. With it on, the credit is the last statement before COMMIT, so the one treasury row is not
//    locked while the activity counters and the gift event are written. This test fails if that
//    call site is ever moved back above them, which is the whole point of the change.
//
// It reads the source rather than driving a database, because the promise is about the order of
// statements inside one function and a fake client cannot fail on the order a real one would use.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PostgresLedgerStore } from '../src/ledger/postgresLedgerStore.js';

const source = readFileSync(fileURLToPath(new URL('../src/ledger/postgresLedgerStore.js', import.meta.url)), 'utf8');

function sendGiftBody() {
  const start = source.indexOf('async sendGiftAtomic(');
  assert.ok(start > 0, 'sendGiftAtomic is not in the store');
  const nextMethod = source.indexOf('\n  async ', start + 1);
  assert.ok(nextMethod > start, 'could not find the end of sendGiftAtomic');
  return source.slice(start, nextMethod);
}

test('with the flag off the credit is taken before the activity counters', () => {
  const body = sendGiftBody();
  const offSite = body.indexOf('if (!treasuryCreditLast) await creditTreasury();');
  const firstActivity = body.indexOf('_recordActivityTx');
  assert.ok(offSite > 0, 'the flag-off call site is gone');
  assert.ok(firstActivity > offSite, 'the flag-off credit must run before the activity counters');
});

test('with the flag on the credit is the last statement before the return', () => {
  const body = sendGiftBody();
  const onSite = body.indexOf('if (treasuryCreditLast) await creditTreasury();');
  assert.ok(onSite > 0, 'the flag-on call site is gone');
  const lastActivity = body.lastIndexOf('_recordActivityTx');
  const giftEvent = body.lastIndexOf('INSERT INTO gift_events');
  assert.ok(lastActivity > 0 && giftEvent > 0, 'the statements the lock used to cover are gone');
  assert.ok(onSite > lastActivity, 'the flag-on credit must run after the activity counters');
  assert.ok(onSite > giftEvent, 'the flag-on credit must run after the gift event');
  const tail = body.slice(onSite, body.indexOf('return {', onSite));
  assert.ok(!/INSERT INTO|UPDATE |_recordActivityTx|_moneyEnsure/.test(tail),
    'nothing may write after the flag-on credit, or the lock is held across it again');
});

test('the credit is defined once and called from the two call sites only', () => {
  const body = sendGiftBody();
  assert.equal((body.match(/_creditPlatformRevenueTx/g) || []).length, 1,
    'the treasury credit must have one definition site inside sendGiftAtomic');
  assert.equal((body.match(/await creditTreasury\(\)/g) || []).length, 2,
    'the treasury credit must be awaited from the flag-off and the flag-on site only');
});

test('TREASURY_CREDIT_LAST is off unless it is explicitly on', () => {
  const enabled = (env) => PostgresLedgerStore.prototype._treasuryCreditLastEnabled.call({ env });
  assert.equal(enabled({}), false, 'unset must be off');
  assert.equal(enabled({ TREASURY_CREDIT_LAST: '' }), false);
  assert.equal(enabled({ TREASURY_CREDIT_LAST: 'false' }), false);
  assert.equal(enabled({ TREASURY_CREDIT_LAST: '0' }), false);
  assert.equal(enabled({ TREASURY_CREDIT_LAST: 'true' }), true);
  assert.equal(enabled({ TREASURY_CREDIT_LAST: '1' }), true);
  assert.equal(enabled({ TREASURY_CREDIT_LAST: ' TRUE ' }), true);
});
