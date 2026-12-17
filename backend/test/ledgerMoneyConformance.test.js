// One sequence of money operations, run against both ledger implementations, compared step by step.
//
// The backend has two stores that are supposed to be the same ledger: MemoryLedgerStore (maps, the
// default in tests) and PostgresLedgerStore (SQL, what `createLedgerStore` builds whenever
// DATABASE_URL is set, which is production). Every money rule is written twice, once in each. This
// file is the check that the two agree today, on the operations where a disagreement costs coins.
//
// What is compared, per step:
//
//   1. the outcome: both succeeded, or both refused with the same error code, status and message;
//   2. every field of the return value that both stores return (identity and clock fields are
//      generated per run and cannot match: see IDENTITY_KEYS / CLOCK_KEYS);
//   3. the balances of every account, read through getWalletSummary, after the step;
//   4. the whole ledger afterwards: one row per entry, in insertion order, with uid, entry type,
//      bucket, delta, balance after, idempotency key, reference and metadata.
//
// A repeat of the same call with the same idempotency key is a step of its own, and each store is
// also checked locally that the repeat added no ledger row at all.
//
// What this proves: the covered operations agree on the day it runs. What it does not prove: that
// they cannot drift tomorrow, that operations not listed here agree, or that either store is
// correct - two stores can agree and both be wrong. The reference is the Postgres store, because
// that is the one production builds (see createLedgerStore in src/ledgerStore.js); a disagreement
// is a bug in at least one of them, not automatically in the memory one.
//
// Response-shape differences that exist today (a field one store returns and the other does not)
// are pinned in KNOWN_SHAPE_DIVERGENCES rather than dropped: they are not money, but a new one has
// to be looked at, so the list is compared exactly and any change fails the test.
//
// Three cases, all strict. The money sequence is the broad one; the subscription grant and the
// economy configuration are the two operations that diverged on the harness's first run, kept apart
// so a regression there names itself instead of appearing as one line in a long list. Nothing here
// is marked `todo`: a divergence fails the run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, PostgresLedgerStore } from '../src/ledgerStore.js';
import { runMigrations } from '../src/migrator.js';
import { DEFAULT_GIFT_CATALOG } from '../src/gifts.js';
import { pgSkipReason, pgTestUrl } from './helpers/pgTestConfig.js';

const CLOCK_START = 1_760_000_000_000;
const CLOCK_STEP_MS = 1_000;

// Pinned so both stores compute the same splits: no first-purchase bonus, no rank gift discount.
// The payout settlement hold is set to zero through updateEconomyConfig, the supported override,
// rather than through the environment, so the two stores read the same configuration object.
const ENV = {
  NODE_ENV: 'test',
  BANK_ENCRYPTION_KEY: 'ledger-conformance-key',
  FIRST_PURCHASE_BONUS_PERCENT: '0',
  RANK_GIFT_DISCOUNT_ENABLED: 'false'
};

const TRANSFER_RATE = 100;

// Values generated per run that cannot match: entry uuids, database ids, request ids.
const IDENTITY_KEYS = new Set(['entryUuid', 'id', 'requestId', 'holdId', 'transferId', 'inviteId', 'sampleId', 'reportId']);
// Values stamped from a clock. The Postgres store stamps several rows with the database clock
// (NOW()) rather than the injected nowProvider, so these can never be equal across the two stores.
// That difference is itself a finding of this harness and is written up with the audit; it is not
// money, so it is not compared here.
const CLOCK_KEYS = new Set([
  'createdAtMs', 'updatedAtMs', 'timestamp', 'submittedAtMs', 'reviewedAtMs',
  'acceptedTermsAt', 'acceptedPrivacyAt', 'paidAtMs', 'decidedAtMs', 'expiresAtMs', 'updatedAt'
]);

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

function project(value) {
  if (Array.isArray(value)) return value.map(project);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (IDENTITY_KEYS.has(k) || CLOCK_KEYS.has(k)) continue;
      out[k] = project(v);
    }
    return out;
  }
  // A generated id also shows up inside a reference (a coin transfer's `cointx_<uuid>`); the role
  // of the id is what matters, not its value, which is new on every run and in every store.
  if (typeof value === 'string') return value.replace(UUID_RE, '<uuid>');
  return value;
}

function walletOf(summary) {
  const wallet = { ...(summary?.wallet || {}) };
  delete wallet.updatedAtMs;
  return wallet;
}

// Walks both documents once. Value differences (both sides have the field, different content) are
// failures. Presence differences (one side has a field the other does not) are shape findings: they
// are pinned in KNOWN_SHAPE_DIVERGENCES so a new one fails and a reviewed one does not.
function diff(a, b, path, valueDiffs, shapeDiffs) {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) valueDiffs.push(`${path}.length ${a.length} (memory) vs ${b.length} (postgres)`);
    for (let i = 0; i < Math.min(a.length, b.length); i += 1) diff(a[i], b[i], `${path}[${i}]`, valueDiffs, shapeDiffs);
    return;
  }
  const aObj = a && typeof a === 'object';
  const bObj = b && typeof b === 'object';
  if (aObj && bObj) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!(k in a)) shapeDiffs.push(`${path}.${k} postgres-only`);
      else if (!(k in b)) shapeDiffs.push(`${path}.${k} memory-only`);
      else diff(a[k], b[k], `${path}.${k}`, valueDiffs, shapeDiffs);
    }
    return;
  }
  if (a !== b) {
    const show = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
    valueDiffs.push(`${path}: memory ${show(a)} vs postgres ${show(b)}`);
  }
}

// The shape list pins the kinds of difference, not every occurrence of them: `steps[7].value.entry`
// and `steps[9].value.entry` are one finding, not two.
function shapeKind(path) {
  return path.replace(/steps\[\d+\]/g, 'steps[*]').replace(/\[\d+\]/g, '[]');
}

async function runScenario(store, clock, scenario) {
  const steps = [];
  const ledgerSizes = [];

  const step = async (id, fn) => {
    clock.tick();
    let outcome;
    try {
      outcome = { ok: true, value: await fn() };
    } catch (error) {
      outcome = {
        ok: false,
        error: { name: error?.name, code: error?.code, status: error?.status, message: error?.message }
      };
    }
    const wallets = {};
    for (const uid of scenario.accounts) wallets[uid] = walletOf(await store.getWalletSummary(uid));
    steps.push({ id, outcome, wallets });
    const snap = await store.exportReconciliationSnapshot();
    ledgerSizes.push(snap.ledgerEntries.length);
    return outcome;
  };

  const users = scenario.accounts;
  for (const uid of users) {
    await step(`ensureUser:${uid}`, () => store.ensureUser({ uid, displayName: uid, email: `${uid}@conformance.test` }));
  }

  if (scenario.subscriptionOnly) {
    // A subscription credits coins on its own; nothing else is needed to exercise the grant.
    await step('subscription:grant', () => store.grantSubscriptionPeriod({
      uid: scenario.accounts[0],
      displayName: scenario.accounts[0],
      email: `${scenario.accounts[0]}@conformance.test`,
      planId: 'sub_vip_monthly',
      productId: 'sub_vip_monthly',
      purchaseToken: 'conf_sub_token_1',
      orderId: 'GPA.conf.sub.1',
      activeUntilMs: CLOCK_START + 30 * 24 * 60 * 60 * 1000
    }));
    await step('subscription:replay', () => store.grantSubscriptionPeriod({
      uid: scenario.accounts[0],
      displayName: scenario.accounts[0],
      email: `${scenario.accounts[0]}@conformance.test`,
      planId: 'sub_vip_monthly',
      productId: 'sub_vip_monthly',
      purchaseToken: 'conf_sub_token_1',
      orderId: 'GPA.conf.sub.1',
      activeUntilMs: CLOCK_START + 30 * 24 * 60 * 60 * 1000
    }));
    for (const uid of users) {
      await step(`wallet:${uid}`, () => store.getWalletSummary(uid));
    }
    const snapshot = await store.exportReconciliationSnapshot();
    return { steps, ledgerSizes, snapshot };
  }

  // --- accounts and the roles the money paths need
  for (const uid of ['buyer', 'seller']) {
    await step(`ageSubmit:${uid}`, () => store.submitAgeVerification({
      uid,
      displayName: uid,
      email: `${uid}@conformance.test`,
      dob: '1994-05-10',
      acceptedTermsAt: clock.now(),
      acceptedPrivacyAt: clock.now()
    }));
    await step(`ageReview:${uid}`, () => store.reviewAgeVerification({
      reviewerUid: 'admin',
      reviewerAdminRole: 'SUPER_ADMIN',
      targetUid: uid,
      decision: 'APPROVED'
    }));
  }
  await step('roles:sellerHost', () => store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin',
    reviewerAdminRole: 'SUPER_ADMIN',
    targetUid: 'seller',
    isHost: true,
    hostCommissionPercent: 50,
    agentCommissionPercent: 20
  }));
  // The configuration save is money-adjacent: the rate it sets is what the next transfer is priced
  // at, and both stores now return what they wrote, so its response is compared like any other.
  await step('economy:transferRate', () => store.updateEconomyConfig({
    reviewerUid: 'admin',
    hostCommissionPercent: 50,
    agentCommissionPercent: 20,
    payoutHoldHours: 0,
    coinTransferCoinsPerUsd: TRANSFER_RATE
  }));
  await step('transfer:enableSeller', () => store.setCoinTransferSwitch({
    actorUid: 'admin',
    uid: 'seller',
    enabled: true,
    reason: 'conformance'
  }));
  // The catalog is admin-edited data and the Postgres copy is seeded by a migration; pinning both
  // to the shipped list is what makes a gift price mean the same thing on both sides.
  await step('catalog:shipped', () => store.replaceGiftCatalog(DEFAULT_GIFT_CATALOG, { actorUid: 'admin' }));

  // --- 1. buy coins
  await step('purchase:buyer', () => store.creditPlayPurchase({
    uid: 'buyer',
    packageId: 'coins_3000',
    productId: 'ayer_coins_3000',
    coinsCredited: 3000,
    priceUsd: 29.99,
    purchaseToken: 'conformance_pt_1',
    orderId: 'GPA.conformance.1'
  }));
  await step('purchase:replay', () => store.creditPlayPurchase({
    uid: 'buyer',
    packageId: 'coins_3000',
    productId: 'ayer_coins_3000',
    coinsCredited: 3000,
    priceUsd: 29.99,
    purchaseToken: 'conformance_pt_1',
    orderId: 'GPA.conformance.1'
  }));

  // --- 2. spend points
  await step('spend:buyer', () => store.spendCoins({
    uid: 'buyer',
    amount: 100,
    entryType: 'MATCH_SPEND',
    description: 'conformance spend',
    idempotencyKey: 'conf_spend_1'
  }));
  await step('spend:replay', () => store.spendCoins({
    uid: 'buyer',
    amount: 100,
    entryType: 'MATCH_SPEND',
    description: 'conformance spend',
    idempotencyKey: 'conf_spend_1'
  }));
  await step('spend:tooMuch', () => store.spendCoins({
    uid: 'buyer',
    amount: 10_000_000,
    entryType: 'MATCH_SPEND',
    description: 'conformance spend',
    idempotencyKey: 'conf_spend_2'
  }));

  // --- 3. gift send, which is where the host and platform split happens
  await step('gift:rocket1', () => store.sendGiftAtomic({
    senderUid: 'buyer',
    recipientUid: 'seller',
    giftId: 'gift_rocket',
    idempotencyKey: 'conf_gift_1',
    streamId: 'conf_stream_1'
  }));
  await step('gift:replay', () => store.sendGiftAtomic({
    senderUid: 'buyer',
    recipientUid: 'seller',
    giftId: 'gift_rocket',
    idempotencyKey: 'conf_gift_1',
    streamId: 'conf_stream_1'
  }));
  await step('gift:rocket2', () => store.sendGiftAtomic({
    senderUid: 'buyer',
    recipientUid: 'seller',
    giftId: 'gift_rocket',
    idempotencyKey: 'conf_gift_2',
    streamId: 'conf_stream_1'
  }));

  // --- 4. paid media unlock: a purchase, not a gift, so the whole price is the seller's
  await step('unlock:media', () => store.sendGiftAtomic({
    senderUid: 'buyer',
    recipientUid: 'seller',
    giftId: 'media_conf_msg_1',
    coinsCost: 50,
    allowMediaUnlock: true,
    idempotencyKey: 'conf_unlock_1'
  }));
  await step('unlock:replay', () => store.sendGiftAtomic({
    senderUid: 'buyer',
    recipientUid: 'seller',
    giftId: 'media_conf_msg_1',
    coinsCost: 50,
    allowMediaUnlock: true,
    idempotencyKey: 'conf_unlock_1'
  }));

  // --- 5. paid media refund: the buyer asks, an admin decides
  const refund = await step('refund:request', () => store.requestPaidMediaRefund({
    buyerUid: 'buyer',
    messageId: 'conf_msg_1'
  }));
  const requestId = refund.ok ? (refund.value.requestId || refund.value.request?.requestId) : null;
  await step('refund:decide', () => store.decidePaidMediaRefund({
    requestId,
    reviewerUid: 'admin',
    approve: true,
    note: 'conformance'
  }));

  // --- 6. send coins out of the app
  await step('coinTransfer:seller', () => store.createCoinTransfer({
    uid: 'seller',
    coins: 100,
    clientRateCoinsPerUsd: TRANSFER_RATE,
    idempotencyKey: 'conf_transfer_1'
  }));
  await step('coinTransfer:replay', () => store.createCoinTransfer({
    uid: 'seller',
    coins: 100,
    clientRateCoinsPerUsd: TRANSFER_RATE,
    idempotencyKey: 'conf_transfer_1'
  }));

  // --- 7. payout: reserve, cancel, request again
  const payout = await step('payout:request', () => store.createPayoutRequest({
    uid: 'seller',
    amountCoins: 500,
    idempotencyKey: 'conf_payout_1'
  }));
  const payoutId = payout.ok ? (payout.value.requestId || payout.value.request?.requestId) : null;
  await step('payout:replay', () => store.createPayoutRequest({
    uid: 'seller',
    amountCoins: 500,
    idempotencyKey: 'conf_payout_1'
  }));
  await step('payout:cancel', () => store.cancelPayoutRequest({ uid: 'seller', requestId: payoutId }));
  await step('payout:requestAgain', () => store.createPayoutRequest({
    uid: 'seller',
    amountCoins: 500,
    idempotencyKey: 'conf_payout_2'
  }));

  // --- 8. the balance reads that follow
  for (const uid of users) {
    await step(`wallet:${uid}`, () => store.getWalletSummary(uid));
  }

  const snapshot = await store.exportReconciliationSnapshot();
  return { steps, ledgerSizes, snapshot };
}

function ledgerRows(scenario, rawPostgresRows) {
  if (rawPostgresRows) {
    return rawPostgresRows.map((r) => ({
      uid: r.uid,
      entryType: r.entry_type,
      bucket: r.bucket,
      delta: Number(r.delta),
      balanceAfter: Number(r.balance_after),
      idempotencyKey: r.idempotency_key,
      referenceId: r.reference_id || null,
      description: r.description,
      metadata: typeof r.metadata === 'string' ? JSON.parse(r.metadata) : (r.metadata || {})
    }));
  }
  // The memory store keeps its ledger newest-first (unshift); insertion order is the reverse.
  return [...scenario.snapshot.ledgerEntries].reverse().map((e) => ({
    uid: e.uid,
    entryType: e.entryType,
    bucket: e.bucket,
    delta: Number(e.delta),
    balanceAfter: Number(e.balanceAfter),
    idempotencyKey: e.idempotencyKey,
    referenceId: e.referenceId || null,
    description: e.description,
    metadata: e.metadata || {}
  }));
}

const REPLAY_PAIRS = [
  ['purchase:buyer', 'purchase:replay'],
  ['spend:buyer', 'spend:replay'],
  ['gift:rocket1', 'gift:replay'],
  ['unlock:media', 'unlock:replay'],
  ['coinTransfer:seller', 'coinTransfer:replay'],
  ['payout:request', 'payout:replay']
];

function compare(memoryRun, postgresRun, pgLedgerRows, { checkReplays = true } = {}) {
  const problems = [];
  const shapes = [];

  if (memoryRun.steps.length !== postgresRun.steps.length) {
    problems.push(`step count ${memoryRun.steps.length} (memory) vs ${postgresRun.steps.length} (postgres)`);
  }

  for (let i = 0; i < Math.min(memoryRun.steps.length, postgresRun.steps.length); i += 1) {
    const a = memoryRun.steps[i];
    const b = postgresRun.steps[i];
    if (a.id !== b.id) {
      problems.push(`step ${i}: id ${a.id} vs ${b.id}`);
      continue;
    }
    if (a.outcome.ok !== b.outcome.ok) {
      problems.push(`${a.id}: memory ${a.outcome.ok ? 'succeeded' : `refused ${a.outcome.error.code} ${a.outcome.error.message}`} but postgres ${b.outcome.ok ? 'succeeded' : `refused ${b.outcome.error.code} ${b.outcome.error.message}`}`);
      continue;
    }
    if (!a.outcome.ok) {
      const ea = a.outcome.error;
      const eb = b.outcome.error;
      if (ea.code !== eb.code || ea.status !== eb.status || ea.message !== eb.message) {
        problems.push(`${a.id}: error differs - memory ${ea.code}/${ea.status}/${ea.message} vs postgres ${eb.code}/${eb.status}/${eb.message}`);
      }
    } else {
      const valueDiffs = [];
      diff(project(a.outcome.value), project(b.outcome.value), `${a.id}.return`, valueDiffs, shapes);
      problems.push(...valueDiffs);
    }
    for (const uid of Object.keys(a.wallets)) {
      const valueDiffs = [];
      diff(a.wallets[uid], b.wallets[uid], `${a.id}.wallet:${uid}`, valueDiffs, shapes);
      problems.push(...valueDiffs);
    }
  }

  if (checkReplays) {
    for (const [first, replay] of REPLAY_PAIRS) {
      for (const [label, run] of [['memory', memoryRun], ['postgres', postgresRun]]) {
        const i = run.steps.findIndex((s) => s.id === first);
        const j = run.steps.findIndex((s) => s.id === replay);
        if (i < 0 || j < 0) continue;
        const grew = run.ledgerSizes[j] - run.ledgerSizes[i];
        if (grew !== 0) problems.push(`${label}: ${replay} added ${grew} ledger rows (a repeat must add none)`);
      }
    }
  }

  // The whole ledger, row by row, in insertion order.
  const memoryLedger = ledgerRows(memoryRun);
  const postgresLedger = ledgerRows(postgresRun, pgLedgerRows);
  if (memoryLedger.length !== postgresLedger.length) {
    problems.push(`ledger length ${memoryLedger.length} (memory) vs ${postgresLedger.length} (postgres)`);
  }
  for (let i = 0; i < Math.min(memoryLedger.length, postgresLedger.length); i += 1) {
    const valueDiffs = [];
    diff(project(memoryLedger[i]), project(postgresLedger[i]), `ledger[${i}]`, valueDiffs, shapes);
    problems.push(...valueDiffs);
  }

  const shapeKinds = [...new Set(shapes.map(shapeKind))].sort();
  return { problems, shapeKinds };
}

async function withDatabase(fn) {
  const pg = (await import('pg')).default;
  const { closePoolAndDropDatabase } = await import('./helpers/pgTeardown.js');
  const base = pgTestUrl();
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  const name = `huh_conformance_${process.pid}_${Date.now().toString(36)}`;
  const url = new URL(base);
  url.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: url.toString(), max: 4 });
    await runMigrations(pool);
    return await fn(pool);
  } finally {
    // The repo's teardown helper, not a bare pool.end() + DROP: dropping a database whose backends
    // the server has not reaped yet turns into an uncaughtException on whichever test is running
    // (helpers/pgTeardown.js has the measurement). This file created its own teardown first and hit
    // exactly that, one run in three.
    const closer = new pg.Client({ connectionString: base });
    await closer.connect().catch(() => {});
    await closePoolAndDropDatabase({ admin: closer, pool, name }).catch((err) => console.error(err.message));
    await closer.end().catch(() => {});
    await admin.end().catch(() => {});
  }
}

function makeClock() {
  let ms = CLOCK_START;
  return {
    now: () => ms,
    tick: () => {
      ms += CLOCK_STEP_MS;
      return ms;
    }
  };
}

async function runBoth(pool, scenario) {
  const memoryClock = makeClock();
  const memory = new MemoryLedgerStore({ nowProvider: memoryClock.now, env: ENV });
  await memory.init();
  const memoryRun = await runScenario(memory, memoryClock, scenario);

  const pgClock = makeClock();
  const postgres = new PostgresLedgerStore({ pool, nowProvider: pgClock.now, env: ENV });
  await postgres.init();
  const postgresRun = await runScenario(postgres, pgClock, scenario);

  const pgRows = (await pool.query(
    `SELECT uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata
       FROM ledger_entries ORDER BY id`
  )).rows;
  return { memoryRun, postgresRun, pgRows };
}

test('the two ledger implementations agree on the money paths', { skip: pgSkipReason(), timeout: 600_000 }, async () => {
  await withDatabase(async (pool) => {
    const { memoryRun, postgresRun, pgRows } = await runBoth(pool, {
      accounts: ['buyer', 'seller', 'agent', 'admin']
    });
    const { problems, shapeKinds } = compare(memoryRun, postgresRun, pgRows);

    assert.deepEqual(
      problems,
      [],
      `${problems.length} divergence(s) between the memory and Postgres ledgers:\n${problems.join('\n')}`
    );
    assert.deepEqual(shapeKinds, KNOWN_SHAPE_DIVERGENCES, 'response-shape differences changed');
  });
});

// The subscription grant, kept in its own case because it is the operation that used to fail
// outright on Postgres: grantSubscriptionPeriod threw SQLSTATE 22003, `value "1762592000000" is out
// of range for type integer`, where the same-period lookup passed activeUntilMs as a query parameter
// beside the integer literal `60000`, so Postgres inferred integer for it and the millisecond
// timestamp overflowed before the division. The memory store granted the period and credited the
// plan's coins, so every memory-store subscription test passed while the operation failed on the
// store production runs. The fix is the `$3::bigint` cast in src/ledger/postgresLedgerStore.js; this
// case is what would catch it coming back.
test('the two ledger implementations agree on the subscription grant', {
  skip: pgSkipReason(),
  timeout: 600_000
}, async () => {
  await withDatabase(async (pool) => {
    const { memoryRun, postgresRun, pgRows } = await runBoth(pool, {
      accounts: ['sub_buyer'],
      subscriptionOnly: true
    });
    const { problems, shapeKinds } = compare(memoryRun, postgresRun, pgRows, { checkReplays: false });

    assert.deepEqual(
      problems,
      [],
      `${problems.length} divergence(s) between the memory and Postgres ledgers:\n${problems.join('\n')}`
    );
    assert.deepEqual(shapeKinds, KNOWN_SHAPE_DIVERGENCES_SUBSCRIPTION, 'response-shape differences changed');
  });
});

// Ties in the transaction list.
//
// The list a user reads is newest first. One call can write two entries with the same created_at (a
// subscription writes its grant and its boost from one clock reading), so "newest first" needs a
// tiebreak or the two stores answer differently, and Postgres with no tiebreak is free to answer
// either way.
//
// This asserts the invariant directly: across the list, (timestamp, id) descends, and both stores
// produce the same entries in the same order. It does not prove the old query would fail here -
// without the tiebreak the order depends on the plan and the physical order of the rows, so a
// pre-fix run can return the right order by luck. The missing tiebreak was found by reading the
// query in src/ledger/postgresLedgerStore.js, not by this case; what this case does is keep it fixed.
test('the transaction list orders entries that share a timestamp newest first', { skip: pgSkipReason(), timeout: 600_000 }, async () => {
  await withDatabase(async (pool) => {
    const clock = makeClock();
    const memory = new MemoryLedgerStore({ nowProvider: clock.now, env: ENV });
    await memory.init();
    const postgres = new PostgresLedgerStore({ pool, nowProvider: clock.now, env: ENV });
    await postgres.init();

    const run = async (store, uid) => {
      await store.ensureUser({ uid, displayName: uid, email: `${uid}@conformance.test` });
      // Three grants, each writing its grant row and its boost row from one clock reading.
      for (let i = 1; i <= 3; i += 1) {
        clock.tick();
        await store.grantSubscriptionPeriod({
          uid,
          displayName: uid,
          email: `${uid}@conformance.test`,
          planId: 'sub_vip_monthly',
          productId: 'sub_vip_monthly',
          purchaseToken: `tie_token_${i}`,
          orderId: `GPA.tie.${i}`,
          activeUntilMs: CLOCK_START + i * 30 * 24 * 60 * 60 * 1000
        });
      }
      return (await store.getWalletSummary(uid)).transactions;
    };

    const memoryList = await run(memory, 'tie_memory');
    const postgresList = await run(postgres, 'tie_postgres');

    for (const [label, list] of [['memory', memoryList], ['postgres', postgresList]]) {
      for (let i = 1; i < list.length; i += 1) {
        const a = list[i - 1];
        const b = list[i];
        const ordered = a.timestamp > b.timestamp || (a.timestamp === b.timestamp && a.id > b.id);
        assert.ok(
          ordered,
          `${label}: ${a.entryType} (${a.timestamp}/${a.id}) must not come before ${b.entryType} (${b.timestamp}/${b.id})`
        );
      }
    }

    const shape = (list) => list.map((e) => `${e.entryType}:${e.idempotencyKey}`);
    assert.deepEqual(shape(memoryList), shape(postgresList), 'the two stores must list the same entries in the same order');

    // The case only means anything if it produced ties: one entry whose predecessor shares its
    // timestamp is the situation the tiebreak exists for.
    const ties = postgresList.filter((e, i, l) => i > 0 && l[i - 1].timestamp === e.timestamp);
    assert.ok(ties.length > 0, 'the scenario must write at least one pair of entries with the same timestamp');
  });
});

// The economy configuration, kept in its own case because both stores used to answer it differently.
// On Postgres `updateEconomyConfig` returned `{ ...current, ...split }` where `current` was read before
// the write, so the rate the call had just been given came back null. And `payoutHoldHours` carried two
// meanings: the memory store's save returned the static 24h constant while its own getEconomyConfig
// returned the effective hold, and Postgres returned the effective hold in both places. The effective
// hold is the right one - the field is read by the payout path, so the number an operator sees has to
// be the number the money path applies - and the memory store now builds both answers from one
// function. This case pins that the save response and the read after it agree across the two stores.
test('the two ledger implementations agree on the economy configuration they report', {
  skip: pgSkipReason(),
  timeout: 600_000
}, async () => {
  await withDatabase(async (pool) => {
    const clock = makeClock();
    const memory = new MemoryLedgerStore({ nowProvider: clock.now, env: ENV });
    await memory.init();
    const postgres = new PostgresLedgerStore({ pool, nowProvider: clock.now, env: ENV });
    await postgres.init();

    const args = {
      reviewerUid: 'admin',
      hostCommissionPercent: 50,
      agentCommissionPercent: 20,
      payoutHoldHours: 0,
      coinTransferCoinsPerUsd: TRANSFER_RATE
    };
    const memoryUpdate = await memory.updateEconomyConfig(args);
    const postgresUpdate = await postgres.updateEconomyConfig(args);
    const memoryRead = await memory.getEconomyConfig();
    const postgresRead = await postgres.getEconomyConfig();

    const problems = [];
    const shapes = [];
    diff(project(memoryUpdate), project(postgresUpdate), 'updateEconomyConfig.return', problems, shapes);
    diff(project(memoryRead), project(postgresRead), 'getEconomyConfig.return', problems, shapes);
    assert.deepEqual(problems, [], `${problems.length} divergence(s) in the economy configuration:\n${problems.join('\n')}`);
  });
});

// Filled in from a real run against PostgreSQL 14. Every line is a field one store returns and the
// other does not, on a step that moves money; none of them changes a balance or an entry, which is
// what the assertions above compare. The groups:
//
//   * `.entry` on purchase, spend, gift and unlock - the memory store returns the ledger row it
//     wrote, the Postgres store returns the result without it. The row itself is compared in full
//     by the ledger comparison, so nothing is lost by pinning this.
//   * `.user.adminPermissions` / `.user.coinTransferEnabled` / `.user.coinTransferEnabledAtMs` -
//     the two stores project the user document differently in their responses.
//   * `.submission.provider` / `.approvedByUid` - same, for the age-verification document.
//   * `.transfer.clientKey` - the memory store echoes the caller's idempotency key on the transfer
//     it returns, the Postgres store does not.
//   * `metadata.payoutRequestStatusAfter` - the memory store records one extra key on the paid-media
//     clawback entry.
const KNOWN_SHAPE_DIVERGENCES = [
  'ageReview:buyer.return.submission.approvedByUid postgres-only',
  'ageReview:buyer.return.submission.provider memory-only',
  'ageReview:buyer.return.user.adminPermissions postgres-only',
  'ageReview:buyer.return.user.coinTransferEnabled postgres-only',
  'ageReview:seller.return.submission.approvedByUid postgres-only',
  'ageReview:seller.return.submission.provider memory-only',
  'ageReview:seller.return.user.adminPermissions postgres-only',
  'ageReview:seller.return.user.coinTransferEnabled postgres-only',
  'ageSubmit:buyer.return.approvedByUid postgres-only',
  'ageSubmit:seller.return.approvedByUid postgres-only',
  'coinTransfer:replay.return.transfer.clientKey memory-only',
  'coinTransfer:seller.return.transfer.clientKey memory-only',
  'ensureUser:admin.return.user.adminPermissions postgres-only',
  'ensureUser:admin.return.user.coinTransferEnabled postgres-only',
  'ensureUser:agent.return.user.adminPermissions postgres-only',
  'ensureUser:agent.return.user.coinTransferEnabled postgres-only',
  'ensureUser:buyer.return.user.adminPermissions postgres-only',
  'ensureUser:buyer.return.user.coinTransferEnabled postgres-only',
  'ensureUser:seller.return.user.adminPermissions postgres-only',
  'ensureUser:seller.return.user.coinTransferEnabled postgres-only',
  'gift:rocket1.return.entry memory-only',
  'gift:rocket2.return.entry memory-only',
  'ledger[].metadata.payoutRequestStatusAfter memory-only',
  'purchase:buyer.return.entry memory-only',
  'roles:sellerHost.return.adminPermissions postgres-only',
  'roles:sellerHost.return.coinTransferEnabled postgres-only',
  'spend:buyer.return.entry memory-only',
  'spend:replay.return.entry memory-only',
  'unlock:media.return.entry memory-only',
  'wallet:admin.return.user.adminPermissions postgres-only',
  'wallet:admin.return.user.coinTransferEnabled postgres-only',
  'wallet:agent.return.user.adminPermissions postgres-only',
  'wallet:agent.return.user.coinTransferEnabled postgres-only',
  'wallet:buyer.return.transactions[].metadata.payoutRequestStatusAfter memory-only',
  'wallet:buyer.return.user.adminPermissions postgres-only',
  'wallet:buyer.return.user.coinTransferEnabled postgres-only',
  'wallet:seller.return.user.adminPermissions postgres-only',
  'wallet:seller.return.user.coinTransferEnabledAtMs memory-only',
  'wallet:seller.return.user.coinTransferEnabledBy memory-only',
];

const KNOWN_SHAPE_DIVERGENCES_SUBSCRIPTION = [
  'ensureUser:sub_buyer.return.user.adminPermissions postgres-only',
  'ensureUser:sub_buyer.return.user.coinTransferEnabled postgres-only',
  'ledger[].metadata.paidCoins postgres-only',
  'wallet:sub_buyer.return.transactions[].metadata.paidCoins postgres-only',
  'wallet:sub_buyer.return.user.adminPermissions postgres-only',
  'wallet:sub_buyer.return.user.coinTransferEnabled postgres-only',
];
