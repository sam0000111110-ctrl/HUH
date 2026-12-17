// A gift under load can lose a two-second race for the rows every charge touches and answer 500 while
// charging nothing. `_withTx` already retries the whole transaction on a deadlock or a serialisation
// failure; this adds the lock timeout, off by default, and these tests pin what it does and what it
// deliberately does not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isRetryablePgError, withPgRetry } from '../src/pgResilience.js';

const err = (code) => Object.assign(new Error(code), { code });

test('a lock timeout is not retryable unless the caller asks', () => {
  assert.equal(isRetryablePgError(err('55P03')), false);
  assert.equal(isRetryablePgError(err('55P03'), { retryLockTimeouts: true }), true);
});

test('a statement timeout is never retryable, with or without the flag', () => {
  // 57014 means the statement was too slow. Retrying it doubles the load to be told the same thing.
  assert.equal(isRetryablePgError(err('57014')), false);
  assert.equal(isRetryablePgError(err('57014'), { retryLockTimeouts: true }), false);
});

test('the codes that were already retryable still are, with the flag off', () => {
  for (const code of ['40P01', '40001', '57P01']) {
    assert.equal(isRetryablePgError(err(code)), true, code);
    assert.equal(isRetryablePgError(err(code), { retryLockTimeouts: false }), true, code);
  }
});

test('a real error is never retryable', () => {
  assert.equal(isRetryablePgError(err('23505')), false);
  assert.equal(isRetryablePgError(err('42P01')), false);
  assert.equal(isRetryablePgError(new Error('boom')), false);
  assert.equal(isRetryablePgError(undefined), false);
});

test('with the flag off a lock timeout is thrown at the caller on the first attempt', async () => {
  let calls = 0;
  await assert.rejects(
    () => withPgRetry(async () => { calls += 1; throw err('55P03'); }, { retries: 2, delayMs: 0 }),
    (e) => e.code === '55P03'
  );
  assert.equal(calls, 1, 'not retried at all');
});

test('with the flag on the whole body runs again, and succeeds if the second attempt can', async () => {
  let calls = 0;
  const result = await withPgRetry(async () => {
    calls += 1;
    if (calls === 1) throw err('55P03');
    return 'charged once';
  }, { retries: 2, delayMs: 0, retryLockTimeouts: true });
  assert.equal(result, 'charged once');
  assert.equal(calls, 2, 'two attempts, not more');
});

test('the retry is bounded: it gives up after the configured attempts', async () => {
  let calls = 0;
  await assert.rejects(
    () => withPgRetry(async () => { calls += 1; throw err('55P03'); }, { retries: 2, delayMs: 0, retryLockTimeouts: true }),
    (e) => e.code === '55P03'
  );
  assert.equal(calls, 3, 'the first attempt plus two retries, then it throws');
});

test('a statement timeout still fails on the first attempt even with the flag on', async () => {
  let calls = 0;
  await assert.rejects(
    () => withPgRetry(async () => { calls += 1; throw err('57014'); }, { retries: 2, delayMs: 0, retryLockTimeouts: true }),
    (e) => e.code === '57014'
  );
  assert.equal(calls, 1);
});

test('the ledger only turns the retry on when LEDGER_RETRY_LOCK_TIMEOUT says so', () => {
  const source = readFileSync(new URL('../src/ledger/postgresLedgerStore.js', import.meta.url), 'utf8');
  assert.match(source, /retryLockTimeouts: String\(this\.env\?\.LEDGER_RETRY_LOCK_TIMEOUT \?\? ''\)/);
  assert.ok(!/retryLockTimeouts: true/.test(source), 'no unconditional retry of a lock timeout');
});

test('the gift key comes from the caller when there is one, so a retry reuses it', () => {
  const source = readFileSync(new URL('../src/ledger/postgresLedgerStore.js', import.meta.url), 'utf8');
  const gift = source.slice(source.indexOf('async sendGiftAtomic('), source.indexOf('\n  async ', source.indexOf('async sendGiftAtomic(')));
  assert.ok(gift.includes('String(idempotencyKey || `gift_${senderUid}_${crypto.randomUUID()}`)'),
    'the key is the caller\'s when supplied; a generated one is the direct-caller case the comment warns about');
  assert.ok(gift.includes('existing.rowCount > 0'), 'and the duplicate branch is still there to answer a retry of a committed charge');
});
