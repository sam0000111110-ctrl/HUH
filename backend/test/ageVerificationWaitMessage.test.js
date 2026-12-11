// The wait, said out loud.
//
// Three refusals on the age path are a 429 that carries nextAvailableAtMs: the resubmit cooldown
// after a rejection (up to AGE_VERIFICATION_RESUBMIT_COOLDOWN_MS), the paid-attempt bound (up to
// AGE_PROVIDER_ATTEMPT_DAY_MS) and the birth-date correction limit (up to AGE_CORRECTION_WINDOW_MS).
// All three used to end with a sentence that named no time - "بعد قليل" for one, "بعد انتهاء فترة
// الانتظار" for the other two - so a person told to come back shortly walked into the same refusal.
// The client never read nextAvailableAtMs (BackendPlatformApi.extractErrorInfo reads only `error` and
// `message`, and noticeFor shows `message` verbatim), so the sentence was the whole of what the
// person got, and the sentence is where the wait has to be.
//
// Every case here drives a refusal path, on both stores, from one table. The table is the coverage:
// a pair that is added to the code and not to the table is not covered, and the loop below cannot
// half-cover a pair by construction the way two separate loops did - the first version of this file
// compared only the cooldown across the stores, and the Postgres paid-attempt path it never touched
// was throwing a ReferenceError instead of a 429.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MemoryLedgerStore,
  createLedgerStore,
  AGE_VERIFICATION_RESUBMIT_COOLDOWN_MS,
  AGE_PROVIDER_ATTEMPT_DAY_MS,
  AGE_PROVIDER_MAX_ATTEMPTS_PER_DAY,
  AGE_CORRECTION_WINDOW_MS,
  AGE_CORRECTION_MAX_ATTEMPTS_PER_WINDOW
} from '../src/ledgerStore.js';
import { runMigrations } from '../src/migrator.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = AGE_PROVIDER_ATTEMPT_DAY_MS;

const cooldown = (phrase) => `يمكن إعادة تقديم طلب التحقق بعد ${phrase}.`;
const rateLimited = (phrase) => `تم تكرار محاولات التحقق من العمر. يمكنك المحاولة مرة أخرى بعد ${phrase}.`;
const correction = (phrase) => `تم تكرار محاولات تصحيح تاريخ الميلاد. يمكنك المحاولة مرة أخرى بعد ${phrase}.`;

/**
 * Every remaining time worth pinning, for all three refusals, with the sentence written out.
 *
 * The Arabic is the part a green suite can still get wrong, so the forms are here rather than
 * derived: under a minute, the two duals, the plural from three to ten, the singular from eleven up,
 * the minute/hour boundary in both directions, and the day ceiling. A reviewer can read this table
 * without reading the formatter.
 */
const WAIT_CASES = [
  { kind: 'cooldown', remainingMs: 30_000, expected: cooldown('أقل من دقيقة') },
  { kind: 'cooldown', remainingMs: MINUTE, expected: cooldown('دقيقة واحدة') },
  { kind: 'cooldown', remainingMs: 2 * MINUTE, expected: cooldown('دقيقتين') },
  { kind: 'cooldown', remainingMs: 3 * MINUTE, expected: cooldown('3 دقائق') },
  { kind: 'cooldown', remainingMs: 10 * MINUTE, expected: cooldown('10 دقائق') },
  { kind: 'cooldown', remainingMs: 11 * MINUTE, expected: cooldown('11 دقيقة') },
  { kind: 'cooldown', remainingMs: 59 * MINUTE, expected: cooldown('59 دقيقة') },
  { kind: 'cooldown', remainingMs: 60 * MINUTE, expected: cooldown('ساعة واحدة') },
  { kind: 'cooldown', remainingMs: 90 * MINUTE, expected: cooldown('ساعتين') },
  { kind: 'cooldown', remainingMs: 3 * HOUR, expected: cooldown('3 ساعات') },
  { kind: 'cooldown', remainingMs: 10 * HOUR, expected: cooldown('10 ساعات') },
  { kind: 'cooldown', remainingMs: 11 * HOUR, expected: cooldown('11 ساعة') },
  { kind: 'cooldown', remainingMs: 23 * HOUR + 30 * MINUTE, expected: cooldown('يوم واحد') },
  { kind: 'cooldown', remainingMs: AGE_VERIFICATION_RESUBMIT_COOLDOWN_MS, expected: cooldown('يوم واحد') },
  { kind: 'rateLimited', remainingMs: 45 * MINUTE, expected: rateLimited('45 دقيقة') },
  { kind: 'rateLimited', remainingMs: 3 * HOUR, expected: rateLimited('3 ساعات') },
  { kind: 'rateLimited', remainingMs: DAY, expected: rateLimited('يوم واحد') },
  { kind: 'correction', remainingMs: 45 * MINUTE, expected: correction('45 دقيقة') },
  { kind: 'correction', remainingMs: 3 * HOUR, expected: correction('3 ساعات') },
  { kind: 'correction', remainingMs: AGE_CORRECTION_WINDOW_MS, expected: correction('يوم واحد') }
];

const CODES = {
  cooldown: 'AGE_VERIFICATION_COOLDOWN',
  rateLimited: 'AGE_VERIFICATION_RATE_LIMITED',
  correction: 'AGE_CORRECTION_RATE_LIMITED'
};

/** The paid-attempt rows the memory store counts: both windows full, the oldest `remainingMs` short of a day. */
function seedMemoryAttempts(store, remainingMs, nowMs) {
  store.auditLogs.length = 0;
  const oldest = nowMs - (DAY - remainingMs);
  for (let i = 0; i < AGE_PROVIDER_MAX_ATTEMPTS_PER_DAY; i += 1) {
    store.auditLogs.push({ action: 'AGE_PROVIDER_ATTEMPT', targetId: 'u_wait', createdAtMs: oldest + (i % 2) });
  }
}

/** The correction rows the memory store counts: five under-18 submissions, the oldest `remainingMs` short of a day. */
function seedMemoryCorrections(store, remainingMs, nowMs) {
  store.auditLogs.length = 0;
  const oldest = nowMs - (AGE_CORRECTION_WINDOW_MS - remainingMs);
  for (let i = 0; i < AGE_CORRECTION_MAX_ATTEMPTS_PER_WINDOW; i += 1) {
    store.auditLogs.push({ action: 'UNDERAGE_ATTEMPT_LOCKED', targetId: 'u_wait', createdAtMs: oldest + (i % 2) });
  }
}

/** Drives the memory store's refusal for one case and returns the error it threw. */
function memoryRefusal(store, { kind, remainingMs }, nowMs) {
  let refusal;
  if (kind === 'cooldown') {
    store.ageVerifications.set('u_wait', {
      status: 'REJECTED',
      reviewedAtMs: nowMs - (AGE_VERIFICATION_RESUBMIT_COOLDOWN_MS - remainingMs)
    });
    refusal = () => store._assertAgeSubmissionAllowed('u_wait', nowMs);
  } else if (kind === 'correction') {
    seedMemoryCorrections(store, remainingMs, nowMs);
    refusal = () => store._assertUnderageCorrectionAllowed('u_wait', nowMs);
  } else {
    seedMemoryAttempts(store, remainingMs, nowMs);
    refusal = () => store._assertAgeProviderAttemptAllowed('u_wait', nowMs);
  }
  try {
    refusal();
  } catch (err) {
    if (!err || !err.code) throw err; // a crash is not a refusal
    return err;
  }
  throw new Error(`the memory store refused nothing for ${kind} at ${remainingMs}ms remaining`);
}

/** The same case through the Postgres store, on the path the request actually takes. */
async function postgresRefusal(store, { kind, remainingMs }, nowMs) {
  if (kind === 'cooldown') {
    await store.pool.query(
      `INSERT INTO age_verifications (uid, dob, age_years, status, accepted_terms_at, accepted_privacy_at, reviewed_at)
       VALUES ('u_wait', '1990-01-01', 30, 'REJECTED', 0, 0, $1)
       ON CONFLICT (uid) DO UPDATE SET status = 'REJECTED', reviewed_at = $1`,
      [new Date(nowMs - (AGE_VERIFICATION_RESUBMIT_COOLDOWN_MS - remainingMs))]
    );
    try {
      await store._assertAgeSubmissionAllowedVia((sql, params) => store.pool.query(sql, params), 'u_wait', nowMs);
    } catch (err) {
      if (!err || !err.code) throw err; // a ReferenceError here is the bug this case exists for
      return err;
    }
  } else if (kind === 'correction') {
    // The correction limit is read inside submitAgeVerification's transaction, so the case goes
    // through the route's own call rather than a private method: there is no separate one to call.
    await store.pool.query(`DELETE FROM age_verifications WHERE uid = 'u_wait'`);
    await store.pool.query(
      `UPDATE users SET underage_locked = TRUE, underage_locked_reason = 'UNDERAGE_SUBMISSION' WHERE uid = 'u_wait'`
    );
    await store.pool.query(
      `DELETE FROM audit_logs WHERE target_id = 'u_wait' AND action = 'UNDERAGE_ATTEMPT_LOCKED'`
    );
    const oldest = nowMs - (AGE_CORRECTION_WINDOW_MS - remainingMs);
    const stamps = [];
    for (let i = 0; i < AGE_CORRECTION_MAX_ATTEMPTS_PER_WINDOW; i += 1) stamps.push(new Date(oldest + (i % 2)));
    await store.pool.query(
      `INSERT INTO audit_logs (actor_uid, action, target_id, created_at)
       SELECT 'u_wait', 'UNDERAGE_ATTEMPT_LOCKED', 'u_wait', unnest($1::timestamptz[])`,
      [stamps]
    );
    try {
      await store.submitAgeVerification({ uid: 'u_wait', dob: '1990-01-01', acceptedTermsAt: 0, acceptedPrivacyAt: 0 });
    } catch (err) {
      if (!err || !err.code) throw err;
      return err;
    }
  } else {
    await store.pool.query(
      `DELETE FROM audit_logs WHERE target_id = 'u_wait' AND action = 'AGE_PROVIDER_ATTEMPT'`
    );
    const oldest = nowMs - (DAY - remainingMs);
    const stamps = [];
    for (let i = 0; i < AGE_PROVIDER_MAX_ATTEMPTS_PER_DAY; i += 1) stamps.push(new Date(oldest + (i % 2)));
    await store.pool.query(
      `INSERT INTO audit_logs (actor_uid, action, target_id, created_at)
       SELECT 'u_wait', 'AGE_PROVIDER_ATTEMPT', 'u_wait', unnest($1::timestamptz[])`,
      [stamps]
    );
    try {
      // Called the way submitAgeVerification calls it: uid and the clock the request already has.
      await store._assertAgeProviderAttemptAllowed('u_wait', nowMs);
    } catch (err) {
      if (!err || !err.code) throw err;
      return err;
    }
  }
  throw new Error(`the Postgres store refused nothing for ${kind} at ${remainingMs}ms remaining`);
}

test('every refusal carries the wait, on the memory store, in the right Arabic', () => {
  const nowMs = 1_760_000_000_000;
  const store = new MemoryLedgerStore({ nowProvider: () => nowMs });
  for (const waitCase of WAIT_CASES) {
    const err = memoryRefusal(store, waitCase, nowMs);
    assert.equal(err.code, CODES[waitCase.kind], `${waitCase.kind} at ${waitCase.remainingMs}ms`);
    assert.equal(err.statusCode, 429);
    assert.equal(
      err.details.nextAvailableAtMs,
      nowMs + waitCase.remainingMs,
      'the refusal still says when, to the millisecond; only the sentence changed'
    );
    assert.equal(err.message, waitCase.expected, `${waitCase.kind} at ${waitCase.remainingMs}ms`);
  }
});

test('no phrase asks for more than a day, and none says zero', () => {
  const nowMs = 1_760_000_000_000;
  const store = new MemoryLedgerStore({ nowProvider: () => nowMs });
  // Walk the reachable range a minute at a time on the paid-attempt path, whose ceiling is the day.
  for (let remainingMs = 1; remainingMs <= DAY; remainingMs += MINUTE) {
    const message = memoryRefusal(store, { kind: 'rateLimited', remainingMs }, nowMs).message;
    const hours = /(\d+) ساعة/.exec(message);
    if (hours) assert.ok(Number(hours[1]) <= 24, `over the ceiling at ${remainingMs}ms: ${message}`);
    assert.ok(!/ 0 /.test(message), `zero at ${remainingMs}ms: ${message}`);
    assert.ok(!message.includes('بعد قليل'), `vague sentence still at ${remainingMs}ms`);
    assert.ok(!message.includes('انتهاء فترة الانتظار'), `vague sentence still at ${remainingMs}ms`);
  }
});

test('the day forms, which no window on this path can reach today', () => {
  // Every window the age path counts is 24 hours, so the longest wait a refusal can state is one day.
  // The plural day forms are here so a window that grows cannot put "48 ساعة" in front of a person,
  // and this drives the formatter through the refusal that uses it with the row a longer window would
  // produce. The row is synthetic on purpose: it is the copy being pinned, not a reachable state.
  const nowMs = 1_760_000_000_000;
  const store = new MemoryLedgerStore({ nowProvider: () => nowMs });
  const rows = [
    { remainingMs: 2 * DAY, expected: cooldown('يومين') },
    { remainingMs: 3 * DAY, expected: cooldown('3 أيام') },
    { remainingMs: 10 * DAY, expected: cooldown('10 أيام') },
    { remainingMs: 11 * DAY, expected: cooldown('11 يوم') }
  ];
  for (const row of rows) {
    const err = memoryRefusal(store, { kind: 'cooldown', remainingMs: row.remainingMs }, nowMs);
    assert.equal(err.message, row.expected, `${row.remainingMs}ms remaining`);
  }
});

test('both stores refuse with the same sentence for the same remaining time', { skip, timeout: 120_000 }, async () => {
  const store = await createLedgerStore({ ...process.env, DATABASE_URL: URL_DB, NODE_ENV: 'test' });
  assert.ok(store.pool, 'this case is worthless against the memory store');
  try {
    // One pool, the store's own: a second one beside it is a second connection, and the harness this
    // runs against locally serves one at a time.
    await runMigrations(store.pool);
    // The paid-attempt windows are counted in the database's clock, so the seed and the clock handed
    // to the refusal have to be the same one or the row is outside the window by the time it is read.
    const dbNowMs = Number((await store.pool.query(`SELECT (extract(epoch from now()) * 1000)::bigint AS ms`)).rows[0].ms);
    const memory = new MemoryLedgerStore({ nowProvider: () => dbNowMs });
    await store.pool.query(`INSERT INTO users (uid, display_name) VALUES ('u_wait', 'wait') ON CONFLICT (uid) DO NOTHING`);

    for (const waitCase of WAIT_CASES) {
      const pgErr = await postgresRefusal(store, waitCase, dbNowMs);
      const memErr = memoryRefusal(memory, waitCase, dbNowMs);
      const label = `${waitCase.kind} at ${waitCase.remainingMs}ms remaining`;
      assert.equal(pgErr.code, CODES[waitCase.kind], `Postgres code, ${label}`);
      assert.equal(pgErr.statusCode, 429, `Postgres status, ${label}`);
      assert.equal(pgErr.details.nextAvailableAtMs, dbNowMs + waitCase.remainingMs, `Postgres nextAvailableAtMs, ${label}`);
      assert.equal(pgErr.message, waitCase.expected, `Postgres sentence, ${label}`);
      assert.equal(memErr.message, waitCase.expected, `memory sentence, ${label}`);
      assert.equal(pgErr.message, memErr.message, `the two stores disagree, ${label}`);
    }
  } finally {
    await store.pool.end().catch(() => {});
  }
});
