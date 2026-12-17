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

// Anything that could reach the database. Word boundaries, so `DELETE` with no trailing space cannot
// slip past, and the helpers the store writes through, so a rename does not hide a statement. This is
// a structural check on the shape of the code, not a scan for one list of spellings.
const STATEMENT = /\b(INSERT|UPDATE|DELETE|SELECT|MERGE|UPSERT|TRUNCATE)\b|\b(c|client)\.query\s*\(|_Tx\s*\(|_moneyEnsure|_recordActivityTx/;

test('with the flag on the credit is the last statement before the return', () => {
  const body = sendGiftBody();
  const onSite = body.indexOf('if (treasuryCreditLast) await creditTreasury();');
  assert.ok(onSite > 0, 'the flag-on call site is gone');
  const lastActivity = body.lastIndexOf('_recordActivityTx');
  const giftEvent = body.lastIndexOf('INSERT INTO gift_events');
  assert.ok(lastActivity > 0 && giftEvent > 0, 'the statements the lock used to cover are gone');
  assert.ok(onSite > lastActivity, 'the flag-on credit must run after the activity counters');
  assert.ok(onSite > giftEvent, 'the flag-on credit must run after the gift event');
  const callLength = 'if (treasuryCreditLast) await creditTreasury();'.length;
  const tail = body.slice(onSite + callLength, body.indexOf('return {', onSite));
  assert.ok(!STATEMENT.test(tail),
    `nothing may reach the database after the flag-on credit, or the lock is held across it again: ${tail.trim()}`);
});

test('the credit it defers to is the credit and nothing else', () => {
  const body = sendGiftBody();
  const arrowStart = body.indexOf('const creditTreasury = async () => {');
  assert.ok(arrowStart > 0, 'the deferred credit is gone');
  const arrowEnd = body.indexOf('\n      };\n', arrowStart);
  assert.ok(arrowEnd > arrowStart, 'could not find the end of the deferred credit');
  const arrow = body.slice(arrowStart, arrowEnd);
  assert.equal((arrow.match(/\bawait\b/g) || []).length, 1,
    'the deferred credit must make exactly one call, so nothing can be hidden inside it');
  assert.ok(arrow.includes('_creditPlatformRevenueTx('), 'and that call must be the platform revenue credit');
  assert.ok(!STATEMENT.test(arrow.slice(arrow.indexOf('_creditPlatformRevenueTx(') + 30)),
    'no second statement may follow the credit inside the deferred call');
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
