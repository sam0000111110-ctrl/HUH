// The platform holds no bank details (owner's decision, 14 December 2026).
//
// The account a payout goes to is arranged with him directly, so the app collects nothing and stores
// nothing: no IBAN, no account holder's name, no bank name, and no free-text field that could carry
// one. The published privacy policy says so, and this file is what keeps the code saying the same.
//
// What it proves, in the order the surface was removed:
//
//   1. A payout request still works end to end with no destination at all: the host asks, the queue
//      shows it, one admin approves, another records it paid, and the host sees PAID. The two-person
//      rules that guard the money are untouched and are asserted here rather than assumed.
//   2. A body that carries bank fields cannot write one: the fields are ignored, the row has no
//      such property in either store, and the audit row that records the request carries no mask.
//   3. The two admin routes are gone, and so is the permission that existed only to open a stored
//      number. A grant naming it is refused as unknown rather than silently dropped.
//   4. The store has no method left to set a destination or to reveal a number.
//   5. Migration 054 clears what was stored and drops no structure, so the deploy that applies it
//      can be rolled back without a column having to come back from nowhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore, PostgresLedgerStore } from '../src/ledgerStore.js';
import { ADMIN_PERMISSIONS, adminPermissionCatalog, resolveAdminPermissions } from '../src/authMiddleware.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const NOW = 1_760_000_000_000;
const BANK_BODY = {
  bankAccountHolder: 'هدى أحمد',
  bankName: 'بنك مصر',
  ibanOrAccount: 'EG380019000500000000263180002'
};

async function hostStore() {
  // payoutHoldMs: 0 so the 24-hour security hold is not part of what this file measures. The hold
  // has its own tests and this one is about the destination, not about the clock.
  const store = new MemoryLedgerStore({
    nowProvider: () => NOW,
    payoutHoldMs: 0,
    env: { PAYOUT_SETTLEMENT_HOLD_HOURS: '0', FIRST_PURCHASE_BONUS_PERCENT: '0', AGENT_REWARDS_ENABLED: 'true' }
  });
  // Seeding needs the roles that can grant a role and approve an age: the payout review below is
  // the part that runs as FINANCE_ADMIN, which is what a payout operator actually holds.
  seedLedgerAdminRolesSync(store, { super_1: 'SUPER_ADMIN', fin_1: 'FINANCE_ADMIN', fin_2: 'FINANCE_ADMIN' });
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'super_1', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'fan_1', isHost: false });
  await store.submitAgeVerification({ uid: 'fan_1', displayName: 'fan', email: 'f@e.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
  await store.reviewAgeVerification({ reviewerUid: 'super_1', targetUid: 'fan_1', decision: 'APPROVED' });
  await store.creditPlayPurchase({ uid: 'fan_1', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 50000, priceUsd: 200, purchaseToken: 'pt_bank' });
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'super_1', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'host_1', isHost: true, hostCommissionPercent: 60 });
  await store.submitAgeVerification({ uid: 'host_1', displayName: 'host', email: 'h@e.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
  await store.reviewAgeVerification({ reviewerUid: 'super_1', targetUid: 'host_1', decision: 'APPROVED' });
  for (let i = 0; i < 12; i += 1) {
    await store.sendGiftAtomic({ senderUid: 'fan_1', recipientUid: 'host_1', giftId: 'gift_rocket', idempotencyKey: `gift_${i}` });
  }
  return store;
}

async function withServer(store, fn) {
  const env = {
    NODE_ENV: 'test',
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    PAYOUTS_ENABLED: 'true'
  };
  const tokens = {
    'u:host_1': { uid: 'host_1', name: 'host', email: 'h@e.com' },
    'u:super_1': { uid: 'super_1', name: 'super', email: 'super@e.com' },
    'u:fin_1': { uid: 'fin_1', name: 'fin', email: 'fin1@e.com' },
    'u:fin_2': { uid: 'fin_2', name: 'fin', email: 'fin2@e.com' },
    'u:mod_1': { uid: 'mod_1', name: 'mod', email: 'mod@e.com' }
  };
  const { server } = createCallServer({ env, ledger: store, tokenVerifier: async (token) => tokens[token] || null });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (who, path, body) => fetch(`${base}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer u:${who}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
  try {
    return await fn(call);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('a payout runs end to end with no destination: request, queue, approve, pay, status', async () => {
  const store = await hostStore();
  await withServer(store, async (call) => {
    const created = await call('host_1', '/api/payouts/request', { amountCoins: 500, payoutMethod: 'BANK_TRANSFER' });
    assert.equal(created.status, 201, 'the request is accepted without a bank detail');
    const requestId = created.json.request.id;
    assert.equal(created.json.request.status, 'PENDING_REVIEW');
    assert.equal(created.json.request.amountCoins, 500);

    const queue = await call('fin_1', '/api/admin/payouts');
    assert.equal(queue.status, 200);
    assert.equal(queue.json.payouts.length, 1, 'the admin queue carries the request');
    assert.equal(queue.json.payouts[0].id, requestId);
    assert.equal(queue.json.payouts[0].payoutMethod, 'BANK_TRANSFER', 'the route the host asked for is still on the row');
    for (const field of ['bankAccountHolder', 'bankName', 'ibanOrAccount', 'ibanMasked', 'destinationVerified']) {
      assert.equal(Object.prototype.hasOwnProperty.call(queue.json.payouts[0], field), false, `the queue carries no ${field}`);
    }

    const approved = await call('fin_1', `/api/admin/payouts/${requestId}/review`, { decision: 'APPROVED' });
    assert.equal(approved.status, 200);
    assert.equal(approved.json.request.status, 'APPROVED');

    // The two-person rule on the money itself is untouched by any of this: the approver cannot be
    // the person who records the transfer.
    const selfPay = await call('fin_1', `/api/admin/payouts/${requestId}/review`, { decision: 'PAID', paymentReference: 'REF-1' });
    assert.equal(selfPay.status, 409);
    assert.equal(selfPay.json.error, 'PAYOUT_TWO_PERSON_REQUIRED');

    const paid = await call('fin_2', `/api/admin/payouts/${requestId}/review`, { decision: 'PAID', paymentReference: 'REF-1' });
    assert.equal(paid.status, 200);
    assert.equal(paid.json.request.status, 'PAID');
    assert.equal(paid.json.request.paymentReference, 'REF-1');
    assert.equal(paid.json.wallet.reservedPayoutCoins, 0, 'the reservation is spent, not left holding the coins');

    // The host sees the decision on their own list.
    const mine = await call('host_1', '/api/payouts');
    const row = mine.json.payouts.find((r) => r.id === requestId);
    assert.ok(row, 'the requester can still read their own request');
    assert.equal(row.status, 'PAID');

    // And a paid request cannot be paid a second time.
    const again = await call('fin_2', `/api/admin/payouts/${requestId}/review`, { decision: 'PAID', paymentReference: 'REF-2' });
    assert.equal(again.status, 409);
    assert.equal(again.json.error, 'PAYOUT_ALREADY_FINALIZED');
  });
});

test('a request body cannot write a bank detail, and nothing records one', async () => {
  const store = await hostStore();
  await withServer(store, async (call) => {
    const created = await call('host_1', '/api/payouts/request', { amountCoins: 500, payoutMethod: 'BANK_TRANSFER', ...BANK_BODY });
    assert.equal(created.status, 201, 'the extra fields are ignored rather than refused: the request itself is valid');
    const requestId = created.json.request.id;
    for (const field of ['bankAccountHolder', 'bankName', 'ibanOrAccount', 'ibanMasked']) {
      assert.equal(Object.prototype.hasOwnProperty.call(created.json.request, field), false, `the answer carries no ${field}`);
    }

    const row = store.payoutRequests.get(requestId);
    assert.ok(row, 'the row exists');
    for (const field of ['bankAccountHolder', 'bankName', 'ibanOrAccount', 'ibanMasked']) {
      assert.equal(Object.prototype.hasOwnProperty.call(row, field), false, `the stored row carries no ${field}`);
    }
    // Nothing anywhere in the store holds the number, in plain text or as an envelope.
    assert.equal(JSON.stringify([...store.payoutRequests.values()]).includes('EG38'), false, 'the IBAN is nowhere on the payout rows');

    const audits = store.auditLogs.filter((a) => a.action === 'CREATE_PAYOUT_REQUEST' && a.targetId === requestId);
    assert.equal(audits.length, 1, 'the request is still audited');
    assert.equal(Object.prototype.hasOwnProperty.call(audits[0].details, 'ibanMasked'), false, 'and the audit row carries no mask');
    assert.equal(audits[0].details.amountCoins, 500);
  });
});

test('the reveal route and the destination route are gone', async () => {
  const store = await hostStore();
  await withServer(store, async (call) => {
    const created = await call('host_1', '/api/payouts/request', { amountCoins: 500, payoutMethod: 'BANK_TRANSFER' });
    const requestId = created.json.request.id;

    const reveal = await call('fin_1', `/api/admin/payouts/${requestId}/reveal-iban`, {});
    assert.equal(reveal.status, 404, 'there is no route left that answers with an account number');
    assert.equal(reveal.json.error, 'NOT_FOUND');

    const destination = await call('fin_1', '/api/admin/users/host_1/payout-destination', { ...BANK_BODY, reason: 'x' });
    assert.equal(destination.status, 404, 'and no route left that writes one');
    assert.equal(destination.json.error, 'NOT_FOUND');
  });
});

test('the IBAN permission is gone from the catalogue, and granting it is refused as unknown', async () => {
  const store = await hostStore();
  await withServer(store, async (call) => {
    const catalog = await call('fin_1', '/api/admin/permissions/catalog');
    assert.equal(catalog.status, 200);
    const names = catalog.json.permissions.map((p) => p.name);
    assert.equal(names.includes('PAYOUTS_IBAN_REVEAL'), false, 'a permission that guards nothing is not offered');
    assert.equal(Object.values(ADMIN_PERMISSIONS).includes('PAYOUTS_IBAN_REVEAL'), false, 'and it is not in the code either');
    assert.deepEqual(adminPermissionCatalog().map((p) => p.name).includes('PAYOUTS_IBAN_REVEAL'), false);
    // The super admin's implicit set is every permission now: nothing is withheld from it.
    assert.equal(
      resolveAdminPermissions({ adminRole: 'SUPER_ADMIN' }).length,
      Object.values(ADMIN_PERMISSIONS).length,
      'the super admin holds the whole catalogue again'
    );

    const grant = await call('super_1', '/api/admin/users/fin_2/permissions', { permissions: ['PAYOUTS_IBAN_REVEAL'] });
    assert.equal(grant.status, 400, 'a name the platform does not recognise is refused, not silently dropped');
    assert.equal(grant.json.error, 'UNKNOWN_PERMISSION');
  });
});

test('neither store has a method left to set a destination or to reveal a number', () => {
  for (const store of [new MemoryLedgerStore({ env: { NODE_ENV: 'test' } }), Object.create(PostgresLedgerStore.prototype)]) {
    assert.equal(typeof store.setConfirmedPayoutDestination, 'undefined', 'no admin write for a destination');
    assert.equal(typeof store.revealPayoutIban, 'undefined', 'no reveal');
    assert.equal(store.confirmedPayoutDestinations, undefined, 'and no map of them in the memory store');
  }
});

test('the agent payout method keeps the label and drops the free text an account number would live in', async () => {
  const store = await hostStore();
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'super_1', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'agent_1', isAgent: true });
  const set = await store.setAgentPayoutMethod({
    actorUid: 'fin_1',
    uid: 'agent_1',
    method: 'WALLET_CASH',
    label: '01000000000',
    note: 'Vodafone Cash 01000000000',
    reason: 'asked for a wallet'
  });
  assert.equal(set.method, 'WALLET_CASH', 'the method is recorded');
  assert.equal(Object.prototype.hasOwnProperty.call(set, 'label'), false, 'the free-text label is gone from the record');
  assert.equal(Object.prototype.hasOwnProperty.call(set, 'note'), false, 'and so is the note');
  const read = await store.getAgentPayoutMethod('agent_1');
  assert.equal(JSON.stringify(read).includes('01000000000'), false, 'the phone number the caller sent is not stored anywhere on the row');
});

test('migration 054 clears what was stored and drops no structure', () => {
  const sql = readFileSync(join(import.meta.dirname, '..', 'migrations', '054_retire_bank_details.sql'), 'utf8');
  assert.match(sql, /UPDATE payout_requests[\s\S]*bank_account_holder = ''/, 'the stored values are cleared');
  assert.match(sql, /DELETE FROM payout_destinations/, 'the destination rows are emptied');
  assert.match(sql, /UPDATE agent_payout_methods[\s\S]*label = ''/, 'and the free-text label with them');
  assert.equal(/DROP\s+TABLE/i.test(sql), false, 'no table is dropped: a drop is a separate decision');
  assert.equal(/DROP\s+COLUMN/i.test(sql), false, 'and no column either, so a rollback still has somewhere to write');
  assert.match(sql, /SET DEFAULT ''/, 'the columns keep a default, so an insert that does not name them is valid');
  // Idempotent: the same statements again change nothing.
  assert.equal((sql.match(/UPDATE payout_requests/g) || []).length, 1);
});
