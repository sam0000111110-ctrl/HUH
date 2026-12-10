// The provider call is the one part of the age path that costs money per attempt. Nothing bounded it:
// the correction limit counts UNDERAGE_ATTEMPT_LOCKED rows, and a corrected date that gets past the
// pre-check writes none of those, so a provider that throws plus a client that retries was an
// unbounded number of paid calls. The attempt is now counted on its own short window, written before
// the call so a throw still counts, and checked before phase 1 clears anything - so the refusal
// itself cannot leave the account in the half-state this row was opened for.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {
  MemoryLedgerStore,
  PostgresLedgerStore,
  AGE_PROVIDER_MAX_ATTEMPTS_PER_WINDOW,
  AGE_PROVIDER_MAX_ATTEMPTS_PER_DAY
} from '../src/ledgerStore.js';
import { runMigrations } from '../src/migrator.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';
import { closePoolAndDropDatabase } from './helpers/pgTeardown.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

const submission = (uid, dob = '1995-05-12') => ({
  uid,
  displayName: uid,
  email: `${uid}@example.com`,
  dob,
  acceptedTermsAt: 1000,
  acceptedPrivacyAt: 1000
});

const throwingProvider = (counter) => ({
  async verify() {
    counter.calls += 1;
    throw new Error('idv upstream 502');
  }
});

test('a provider that throws answers 503 with its own code, and the clear is kept', async () => {
  const counter = { calls: 0 };
  const store = new MemoryLedgerStore({ env: { NODE_ENV: 'test' }, ageVerificationProvider: throwingProvider(counter) });

  await assert.rejects(
    () => store.submitAgeVerification(submission('u_throw', '2012-01-01')),
    (err) => err.code === 'UNDERAGE_FORBIDDEN'
  );
  assert.equal(store.users.get('u_throw').underageLocked, true, 'the underage submission set the lock');

  const thrown = await store.submitAgeVerification(submission('u_throw')).then(() => null, (err) => err);
  assert.equal(thrown?.code, 'AGE_VERIFICATION_UNAVAILABLE', 'not INTERNAL_ERROR, and not UNDERAGE_FORBIDDEN');
  assert.equal(thrown?.statusCode, 503);
  assert.equal(counter.calls, 1, 'the provider was called once');
  const gate = await store.getUserGateState('u_throw');
  assert.equal(gate.user.underageLocked, false, 'the clear stays, so the person can retry');
  assert.equal(store.ageVerifications.get('u_throw').status, 'REJECTED_UNDERAGE', 'and nothing replaced the refused row');
});

test('a rate-limited attempt is refused before the clear, so the lock is untouched', async () => {
  const counter = { calls: 0 };
  const store = new MemoryLedgerStore({ env: { NODE_ENV: 'test' }, ageVerificationProvider: throwingProvider(counter) });
  await assert.rejects(
    () => store.submitAgeVerification(submission('u_bound', '2012-01-01')),
    (err) => err.code === 'UNDERAGE_FORBIDDEN'
  );
  // The window is filled directly, because the only way to reach the bound by hand would be ten
  // provider calls, and this test is about where the guard sits, not about counting to ten.
  for (let i = 0; i < AGE_PROVIDER_MAX_ATTEMPTS_PER_WINDOW; i += 1) {
    store._auditSync({ actorUid: 'u_bound', action: 'AGE_PROVIDER_ATTEMPT', targetId: 'u_bound', details: {} });
  }

  const refused = await store.submitAgeVerification(submission('u_bound')).then(() => null, (err) => err);
  assert.equal(refused?.code, 'AGE_VERIFICATION_RATE_LIMITED');
  assert.equal(refused?.statusCode, 429);
  assert.ok(refused?.details?.nextAvailableAtMs > 0, 'and it says when to come back');
  assert.equal(counter.calls, 0, 'the provider was never called');
  const gate = await store.getUserGateState('u_bound');
  assert.equal(gate.user.underageLocked, true, 'the refusal came before the clear');
});

test('a provider that always throws is called exactly to the bound, then refused without a call', async () => {
  const counter = { calls: 0 };
  const store = new MemoryLedgerStore({ env: { NODE_ENV: 'test' }, ageVerificationProvider: throwingProvider(counter) });
  const codes = [];
  for (let i = 0; i < AGE_PROVIDER_MAX_ATTEMPTS_PER_WINDOW + 3; i += 1) {
    const err = await store.submitAgeVerification(submission('u_loop')).then(() => null, (e) => e);
    codes.push(err?.code);
  }
  assert.equal(counter.calls, AGE_PROVIDER_MAX_ATTEMPTS_PER_WINDOW, 'the paid call stops at the bound');
  assert.deepEqual(
    codes.slice(0, AGE_PROVIDER_MAX_ATTEMPTS_PER_WINDOW),
    Array(AGE_PROVIDER_MAX_ATTEMPTS_PER_WINDOW).fill('AGE_VERIFICATION_UNAVAILABLE')
  );
  assert.deepEqual(codes.slice(AGE_PROVIDER_MAX_ATTEMPTS_PER_WINDOW), Array(3).fill('AGE_VERIFICATION_RATE_LIMITED'));
});

test('the day window caps an account whatever the short window would allow', async () => {
  let clock = Date.UTC(2026, 4, 10);
  const counter = { calls: 0 };
  const store = new MemoryLedgerStore({
    env: { NODE_ENV: 'test' },
    nowProvider: () => clock,
    ageVerificationProvider: throwingProvider(counter)
  });
  // One attempt every twenty minutes: the newest is twenty minutes old, so the ten-minute window is
  // empty and only the day window can bind.
  for (let i = 0; i < AGE_PROVIDER_MAX_ATTEMPTS_PER_DAY; i += 1) {
    store._auditSync({ actorUid: 'u_day', action: 'AGE_PROVIDER_ATTEMPT', targetId: 'u_day', details: {} });
    clock += 20 * 60 * 1000;
  }
  const refused = await store.submitAgeVerification(submission('u_day')).then(() => null, (err) => err);
  assert.equal(refused?.code, 'AGE_VERIFICATION_RATE_LIMITED');
  assert.equal(counter.calls, 0, 'the provider was never called');
  assert.ok(refused?.details?.nextAvailableAtMs > clock, 'the wait is the day window, not the ten-minute one');
});

test('a user inside the resubmit cooldown hears the cooldown, not the provider bound', async () => {
  const T = Date.UTC(2026, 4, 10, 12, 0, 0);
  let clock = T;
  const counter = { calls: 0 };
  const store = new MemoryLedgerStore({
    env: { NODE_ENV: 'test' },
    nowProvider: () => clock,
    ageVerificationProvider: throwingProvider(counter)
  });
  // A rejection an hour ago, which is the state the cooldown rule reads, and a full provider window.
  // Seeded directly because the review flow would move the clock; the rule reads only these fields.
  store.ageVerifications.set('u_cool', { uid: 'u_cool', status: 'REJECTED', reviewedAtMs: T - 60 * 60 * 1000 });
  for (let i = 0; i < AGE_PROVIDER_MAX_ATTEMPTS_PER_WINDOW; i += 1) {
    store._auditSync({ actorUid: 'u_cool', action: 'AGE_PROVIDER_ATTEMPT', targetId: 'u_cool', details: {} });
  }
  const refused = await store.submitAgeVerification(submission('u_cool')).then(() => null, (err) => err);
  assert.equal(refused?.code, 'AGE_VERIFICATION_COOLDOWN', 'the cooldown is the answer, not a ten-minute provider wait');
  assert.equal(refused?.details?.nextAvailableAtMs, T - 60 * 60 * 1000 + 24 * 60 * 60 * 1000);
  assert.equal(counter.calls, 0, 'the provider was never called');
});

test('when both windows are full, the refusal waits for the later of the two', async () => {
  const T = Date.UTC(2026, 4, 10, 12, 0, 0);
  let clock = T - 20 * 60 * 60 * 1000;
  const counter = { calls: 0 };
  const store = new MemoryLedgerStore({
    env: { NODE_ENV: 'test' },
    nowProvider: () => clock,
    ageVerificationProvider: throwingProvider(counter)
  });
  // Twenty attempts an hour apart, so the day window's oldest is twenty hours back.
  for (let i = 0; i < AGE_PROVIDER_MAX_ATTEMPTS_PER_DAY - AGE_PROVIDER_MAX_ATTEMPTS_PER_WINDOW; i += 1) {
    store._auditSync({ actorUid: 'u_both', action: 'AGE_PROVIDER_ATTEMPT', targetId: 'u_both', details: {} });
    clock += 60 * 60 * 1000;
  }
  // Ten more inside the last ten minutes, so the short window's oldest is nine minutes back. Both
  // windows are full and the two answers differ: nine minutes plus ten is one minute away, twenty
  // hours plus a day is four hours away. The refusal has to carry the later one.
  clock = T - 9 * 60 * 1000;
  for (let i = 0; i < AGE_PROVIDER_MAX_ATTEMPTS_PER_WINDOW; i += 1) {
    store._auditSync({ actorUid: 'u_both', action: 'AGE_PROVIDER_ATTEMPT', targetId: 'u_both', details: {} });
    clock += 60 * 1000;
  }
  clock = T;
  const refused = await store.submitAgeVerification(submission('u_both')).then(() => null, (err) => err);
  assert.equal(refused?.code, 'AGE_VERIFICATION_RATE_LIMITED');
  assert.equal(counter.calls, 0, 'the provider was never called');
  assert.equal(refused?.details?.nextAvailableAtMs, T + 4 * 60 * 60 * 1000, 'the day window governs, not the short one');
});

test('a banned account hears the ban, not the rate limit, even with both windows full', async () => {
  const counter = { calls: 0 };
  const store = new MemoryLedgerStore({ env: { NODE_ENV: 'test' }, ageVerificationProvider: throwingProvider(counter) });
  await store.ensureUser({ uid: 'u_banned', displayName: 'Banned', email: 'b@example.com' });
  seedLedgerAdminRolesSync(store, { admin_1: 'SUPER_ADMIN' });
  await store.setUserStatus({ reviewerUid: 'admin_1', targetUid: 'u_banned', status: 'BANNED', reason: 'test' });
  for (let i = 0; i < AGE_PROVIDER_MAX_ATTEMPTS_PER_WINDOW; i += 1) {
    store._auditSync({ actorUid: 'u_banned', action: 'AGE_PROVIDER_ATTEMPT', targetId: 'u_banned', details: {} });
  }
  const refused = await store.submitAgeVerification(submission('u_banned')).then(() => null, (err) => err);
  assert.equal(refused?.code, 'ACCOUNT_BANNED', 'the ban is the more important fact, and it is not probeable around');
  assert.equal(counter.calls, 0, 'and no paid call was made for it');
});

// The Postgres store is the other half of the same rule, and its counter is a row in audit_logs
// rather than an array, so it needs its own proof. It runs only when AUDIT_PG_URL is set, which is
// the postgres-money job.
test('the Postgres store bounds the provider attempt the same way', { skip, timeout: 120_000 }, async () => {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const name = `huh_agebound_${process.pid}_${Date.now().toString(36)}`;
  const freshUrl = new URL(URL_DB);
  freshUrl.pathname = `/${name}`;
  let pool = null;
  const counter = { calls: 0 };
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: freshUrl.toString(), max: 8 });
    await runMigrations(pool);
    const store = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test' }, ageVerificationProvider: throwingProvider(counter) });

    // A locked account whose window is already full: the refusal must not clear the lock.
    await assert.rejects(
      () => store.submitAgeVerification(submission('pg_bound', '2012-01-01')),
      (err) => err.code === 'UNDERAGE_FORBIDDEN'
    );
    for (let i = 0; i < AGE_PROVIDER_MAX_ATTEMPTS_PER_WINDOW; i += 1) {
      await pool.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'AGE_PROVIDER_ATTEMPT',$2,$3)`,
        ['pg_bound', 'pg_bound', JSON.stringify({ ageYears: 30 })]
      );
    }
    const refused = await store.submitAgeVerification(submission('pg_bound')).then(() => null, (err) => err);
    assert.equal(refused?.code, 'AGE_VERIFICATION_RATE_LIMITED');
    assert.equal(counter.calls, 0, 'the provider was never called');
    const locked = await pool.query(`SELECT underage_locked FROM users WHERE uid = $1`, ['pg_bound']);
    assert.equal(locked.rows[0].underage_locked, true, 'the refusal came before the clear');

    // And a provider throw on an account whose lock was just cleared: 503, and the clear is kept.
    await assert.rejects(
      () => store.submitAgeVerification(submission('pg_throw', '2012-01-01')),
      (err) => err.code === 'UNDERAGE_FORBIDDEN'
    );
    const thrown = await store.submitAgeVerification(submission('pg_throw')).then(() => null, (err) => err);
    assert.equal(thrown?.code, 'AGE_VERIFICATION_UNAVAILABLE');
    assert.equal(counter.calls, 1, 'one paid call, counted before it threw');
    const cleared = await pool.query(`SELECT underage_locked, underage_locked_reason FROM users WHERE uid = $1`, ['pg_throw']);
    assert.equal(cleared.rows[0].underage_locked, false, 'the clear stays, so the person can retry');
    const attempts = await pool.query(
      `SELECT count(*)::int AS n FROM audit_logs WHERE action = 'AGE_PROVIDER_ATTEMPT' AND target_id = $1`,
      ['pg_throw']
    );
    assert.equal(attempts.rows[0].n, 1, 'and the throwing attempt was written to the trail');

    // The day window is absolute: thirty attempts spread over the day, none of them inside the short
    // window, and the account is still refused.
    for (let i = 0; i < AGE_PROVIDER_MAX_ATTEMPTS_PER_DAY; i += 1) {
      await pool.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details, created_at)
         VALUES ($1,'AGE_PROVIDER_ATTEMPT',$2,$3, NOW() - ($4::bigint * INTERVAL '1 minute'))`,
        ['pg_day', 'pg_day', JSON.stringify({ ageYears: 30 }), 20 * (i + 1)]
      );
    }
    const dayRefused = await store.submitAgeVerification(submission('pg_day')).then(() => null, (err) => err);
    assert.equal(dayRefused?.code, 'AGE_VERIFICATION_RATE_LIMITED');
    assert.equal(counter.calls, 1, 'and the day window never reached the provider either');
  } finally {
    await closePoolAndDropDatabase({ admin, pool, name }).catch((err) => { throw err; });
    await admin.end().catch(() => {});
  }
});
