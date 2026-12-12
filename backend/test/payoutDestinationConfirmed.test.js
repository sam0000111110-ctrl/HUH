// A payout can be redirected by anyone who can post the body, because the request carries the
// holder, the bank and the account number and nothing compares them with what the account already
// uses. The baseline is the destination a human confirmed by approving or paying a request; a change
// is an admin action with the payout-review permission, a stored reason, and an audit row naming
// both destinations in masked form.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

const BANK_KEY = 'b'.repeat(64);
const IBAN_A = 'EG380019000500000000263180002';
const IBAN_B = 'EG380019000500000000263180999';
const NOW = 1_760_000_000_000;

function makeLedger() {
  const ledger = new MemoryLedgerStore({ env: { BANK_ENCRYPTION_KEY: BANK_KEY }, nowProvider: () => NOW, payoutHoldMs: 0 });
  seedLedgerAdminRolesSync(ledger, { fin_1: 'FINANCE_ADMIN', agency_1: 'AGENCY_MANAGER' });
  const { user, wallet } = ledger._ensureUserSync({ uid: 'host_1' });
  user.ageVerified = true;
  user.ageVerificationStatus = 'VERIFIED';
  user.isHost = true;
  user.hostStatus = 'APPROVED';
  wallet.hostEarningsCoins = 5_000;
  wallet.hostEarningsWithdrawableCoins = 5_000;
  wallet.totalEarnedCoins = 5_000;
  return ledger;
}

async function requestPayout(ledger, iban, extra = {}) {
  return ledger.createPayoutRequest({
    uid: 'host_1',
    amountCoins: 500,
    payoutMethod: 'BANK_TRANSFER',
    bankAccountHolder: 'هدى أحمد',
    bankName: 'بنك مصر',
    ibanOrAccount: iban,
    ...extra
  });
}

async function confirmFirstDestination(ledger, iban) {
  const created = await requestPayout(ledger, iban);
  // Approve, then pay: PAID is only reachable from APPROVED, which is the order the owner set.
  // Approve and pay are two people now, so the approval names fin_1 and the payment fin_2: the
  // destination is confirmed once, by the first decision, which is the approver.
  await ledger.reviewPayoutRequest({ reviewerUid: 'fin_1', requestId: created.request.id, decision: 'APPROVED' });
  await ledger.reviewPayoutRequest({
    reviewerUid: 'fin_2',
    requestId: created.request.id,
    decision: 'PAID',
    paymentReference: 'SWIFT-1'
  });
  return created.request.id;
}

test('the first request with no confirmed destination is allowed and audited as unverified', async () => {
  const ledger = makeLedger();
  await requestPayout(ledger, IBAN_A);
  const logs = await ledger.getAuditLogs({ action: 'CREATE_PAYOUT_REQUEST' });
  assert.equal(logs.length, 1);
  assert.equal(logs[0].details.destinationVerified, false, 'the trail says this destination was never confirmed');
});

test('a request that names a different destination is refused once one was confirmed', async () => {
  const ledger = makeLedger();
  await confirmFirstDestination(ledger, IBAN_A);

  await assert.rejects(
    () => requestPayout(ledger, IBAN_B),
    (err) => {
      assert.equal(err.code, 'PAYOUT_DESTINATION_CHANGED');
      assert.equal(err.statusCode, 409);
      return true;
    }
  );

  const refused = await ledger.getAuditLogs({ action: 'PAYOUT_DESTINATION_CHANGE_REFUSED' });
  assert.equal(refused.length, 1, 'the attempt is written down');
  assert.ok(refused[0].details.confirmedMasked, 'with the confirmed destination in masked form');
  assert.ok(refused[0].details.requestedMasked, 'and the one the body asked for');
  assert.notEqual(refused[0].details.confirmedMasked, refused[0].details.requestedMasked);

  // The same destination still goes through: this refuses changes, not payouts.
  const same = await requestPayout(ledger, IBAN_A);
  assert.equal(same.request.status, 'PENDING_REVIEW');
});

test('an approval establishes the baseline, and the same destination never reads as a change', async () => {
  const ledger = makeLedger();
  await confirmFirstDestination(ledger, IBAN_A);
  const changed = await ledger.getAuditLogs({ action: 'PAYOUT_DESTINATION_CHANGED' });
  const confirmed = await ledger.getAuditLogs({ action: 'PAYOUT_DESTINATION_CONFIRMED' });
  assert.equal(changed.length, 0, 'the first approval confirms, it does not change');
  assert.equal(confirmed.length, 1);
  assert.equal(confirmed[0].actorUid, 'fin_1', 'the row names the reviewer who confirmed it');
});

test('an approval is refused when the account destination moved after the request was filed', async () => {
  // The request carries the destination it was filed with; the account carries the one a human
  // confirmed since. Approving the request used to write the old destination back over the account's
  // and record it as a change the reviewer made, so an approval could redirect an account's money and
  // blame the person who clicked approve. The refusal is the fix, and it has to leave both records
  // where they were: the request open, the account's destination untouched.
  const ledger = makeLedger();
  await confirmFirstDestination(ledger, IBAN_A);
  const filed = await requestPayout(ledger, IBAN_A);

  await ledger.setConfirmedPayoutDestination({
    actorUid: 'fin_1', uid: 'host_1',
    bankAccountHolder: 'هدى أحمد', bankName: 'بنك مصر', ibanOrAccount: IBAN_B,
    reason: 'كشف حساب موقّع من العميلة'
  });

  await assert.rejects(
    () => ledger.reviewPayoutRequest({ reviewerUid: 'fin_2', requestId: filed.request.id, decision: 'APPROVED' }),
    (err) => err.code === 'PAYOUT_DESTINATION_MOVED' && err.statusCode === 409
  );

  const baseline = ledger.confirmedPayoutDestinations.get('host_1');
  assert.equal(baseline.ibanMasked, maskAccountNumber(IBAN_B), 'the account destination is still the admin one');
  assert.equal(baseline.confirmedBy, 'fin_1', 'and still names the admin who set it, not the reviewer');

  const row = ledger.payoutRequests.get(filed.request.id);
  assert.equal(row.status, 'PENDING_REVIEW', 'the request is still open for the host to withdraw');

  const refused = await ledger.getAuditLogs({ action: 'PAYOUT_APPROVAL_DESTINATION_MOVED' });
  assert.equal(refused.length, 1, 'the refusal is on the record');
  assert.equal(refused[0].actorUid, 'fin_2', 'attributed to the reviewer whose approval was refused');
  assert.equal(refused[0].targetId, filed.request.id);
  assert.equal(refused[0].details.requestMasked, maskAccountNumber(IBAN_A), 'where the request would have sent the money');
  assert.equal(refused[0].details.accountMasked, maskAccountNumber(IBAN_B), 'where the account goes now');
  assert.equal(refused[0].details.accountDestinationSetBy, 'fin_1', 'and who moved it, so support can ask them');

  // The route out: withdraw and file again at the destination the account has.
  await ledger.cancelPayoutRequest({ uid: 'host_1', requestId: filed.request.id });
  const refiled = await requestPayout(ledger, IBAN_B);
  assert.equal(refiled.request.status, 'PENDING_REVIEW');
  const approved = await ledger.reviewPayoutRequest({ reviewerUid: 'fin_2', requestId: refiled.request.id, decision: 'APPROVED' });
  assert.equal(approved.request.status, 'APPROVED', 'and the same reviewer approves the request that matches the account');
});

test('the admin change needs the payout-review permission, a reason, and leaves both destinations', async () => {
  const ledger = makeLedger();
  await confirmFirstDestination(ledger, IBAN_A);

  await assert.rejects(
    () => ledger.setConfirmedPayoutDestination({
      actorUid: 'agency_1', uid: 'host_1',
      bankAccountHolder: 'هدى أحمد', bankName: 'بنك مصر', ibanOrAccount: IBAN_B
    }),
    (err) => err.code === 'PAYOUT_DESTINATION_REASON_REQUIRED' && err.statusCode === 400
  );

  const result = await ledger.setConfirmedPayoutDestination({
    actorUid: 'fin_1', uid: 'host_1',
    bankAccountHolder: 'هدى أحمد', bankName: 'بنك مصر', ibanOrAccount: IBAN_B,
    reason: 'العميلة غيّرت حسابها البنكي وأرسلت كشفاً'
  });
  assert.ok(result.destination.ibanMasked);
  assert.equal(result.destination.ibanMasked.includes(IBAN_B), false, 'the masked form is not the number');

  const rows = await ledger.getAuditLogs({ action: 'PAYOUT_DESTINATION_CHANGED' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].actorUid, 'fin_1');
  assert.equal(rows[0].targetId, 'host_1');
  assert.ok(rows[0].details.previousMasked, 'the old destination is in the row');
  assert.ok(rows[0].details.newMasked, 'and the new one');
  assert.ok(rows[0].details.reason, 'with the reason that was given');

  // After the change, the new destination is the one that is accepted.
  const created = await requestPayout(ledger, IBAN_B);
  assert.equal(created.request.status, 'PENDING_REVIEW');
  await assert.rejects(
    () => requestPayout(ledger, IBAN_A),
    (err) => err.code === 'PAYOUT_DESTINATION_CHANGED'
  );
});

test('the admin route refuses an operator without the payout-review permission', async () => {
  const ledger = makeLedger();
  const env = {
    NODE_ENV: 'test',
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    BANK_ENCRYPTION_KEY: BANK_KEY,
    PAYOUTS_ENABLED: 'true',
    PAYOUT_SETTLEMENT_HOLD_HOURS: '0'
  };
  const tokens = {
    'session:agency': { uid: 'agency_1', name: 'Agency', email: 'a@huh.app', isAdmin: true, adminRole: 'AGENCY_MANAGER' },
    'session:finance': { uid: 'fin_1', name: 'Finance', email: 'f@huh.app', isAdmin: true, adminRole: 'FINANCE_ADMIN' }
  };
  const { server } = createCallServer({ env, ledger, tokenVerifier: async (t) => tokens[t] || null });
  const base = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
  const post = async (token, body) => {
    const res = await fetch(`${base}/api/admin/users/host_1/payout-destination`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body)
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  try {
    const denied = await post('session:agency', {
      bankAccountHolder: 'هدى أحمد', bankName: 'بنك مصر', ibanOrAccount: IBAN_B, reason: 'محاولة'
    });
    assert.equal(denied.status, 403, JSON.stringify(denied.json));

    const allowed = await post('session:finance', {
      bankAccountHolder: 'هدى أحمد', bankName: 'بنك مصر', ibanOrAccount: IBAN_B, reason: 'كشف حساب موقّع'
    });
    assert.equal(allowed.status, 200, JSON.stringify(allowed.json));
    assert.ok(allowed.json.destination.ibanMasked);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('the admin queue says whether the destination is the confirmed one', async () => {
  const ledger = makeLedger();
  const first = await requestPayout(ledger, IBAN_A);
  const before = await ledger.listPayoutRequests({ uid: 'host_1', isAdmin: true });
  const firstView = before.find((r) => r.id === first.request.id);
  assert.equal(firstView.destinationVerified, false, 'a first payout shows the reviewer that nobody has confirmed this destination');

  await ledger.reviewPayoutRequest({ reviewerUid: 'fin_2', requestId: first.request.id, decision: 'APPROVED' });
  await ledger.reviewPayoutRequest({
    reviewerUid: 'fin_1', requestId: first.request.id, decision: 'PAID', paymentReference: 'SWIFT-1'
  });
  const second = await requestPayout(ledger, IBAN_A);
  const after = await ledger.listPayoutRequests({ uid: 'host_1', isAdmin: true });
  const secondView = after.find((r) => r.id === second.request.id);
  assert.equal(secondView.destinationVerified, true, 'and once one is confirmed, the queue says so');
});

// The baseline is written by a decision, so a refused review must write nothing. Memory has no
// rollback: it confirms in the same call that can still throw, so a refusal used to leave the
// destination confirmed and the account locked to a destination nobody approved. These two tests
// are that rule, one per refusal that can land after a decision would have.
test('a review refused for debt confirms nothing, and the account may still name another destination', async () => {
  const ledger = makeLedger();
  const created = await requestPayout(ledger, IBAN_A);
  // A refund lands while the request waits for review: the case the debt check exists for.
  ledger.wallets.get('host_1').debtCoins = 100;

  await assert.rejects(
    () => ledger.reviewPayoutRequest({ reviewerUid: 'fin_1', requestId: created.request.id, decision: 'APPROVED' }),
    (err) => err.code === 'PAYOUT_BLOCKED_BY_DEBT'
  );
  assert.equal(ledger.payoutRequests.get(created.request.id).status, 'PENDING_REVIEW', 'the decision did not land');

  const confirmed = await ledger.getAuditLogs({ action: 'PAYOUT_DESTINATION_CONFIRMED' });
  assert.equal(confirmed.length, 0, 'a refused review writes no confirmation row');
  const queue = await ledger.listPayoutRequests({ uid: 'host_1', isAdmin: true });
  assert.equal(
    queue.find((r) => r.id === created.request.id).destinationVerified,
    false,
    'and the queue still tells the reviewer nobody has confirmed this destination'
  );

  // The consequence, which is what a leaked baseline would take away: a request naming a different
  // destination still gets past the destination check - it is refused later, for the open payout.
  await assert.rejects(
    () => requestPayout(ledger, IBAN_B),
    (err) => {
      assert.notEqual(err.code, 'PAYOUT_DESTINATION_CHANGED', 'the refusal did not lock the account to a destination nobody approved');
      return true;
    }
  );
});

test('a payment refused for a reused reference does not put the refused destination back', async () => {
  const ledger = makeLedger();
  const created = await requestPayout(ledger, IBAN_A);
  await ledger.reviewPayoutRequest({ reviewerUid: 'fin_1', requestId: created.request.id, decision: 'APPROVED' });
  // An admin moves the account to a second destination while the approved request waits to be paid.
  await ledger.setConfirmedPayoutDestination({
    actorUid: 'fin_1',
    uid: 'host_1',
    bankAccountHolder: 'هدى أحمد',
    bankName: 'بنك مصر',
    ibanOrAccount: IBAN_B,
    reason: 'كشف حساب موقّع من العميلة'
  });
  // The reference is already recorded against money that left the bank.
  ledger.payoutRequests.set('payout_legacy', {
    ...ledger.payoutRequests.get(created.request.id),
    id: 'payout_legacy',
    status: 'PAID',
    paymentReference: 'SWIFT-9',
    clientRequestKey: null
  });

  await assert.rejects(
    () => ledger.reviewPayoutRequest({
      reviewerUid: 'fin_2',
      requestId: created.request.id,
      decision: 'PAID',
      paymentReference: 'SWIFT-9'
    }),
    (err) => err.code === 'PAYMENT_REFERENCE_ALREADY_USED'
  );

  const changed = await ledger.getAuditLogs({ action: 'PAYOUT_DESTINATION_CHANGED' });
  assert.equal(changed.length, 1, 'the only change is the admin one; the refused payment put nothing back');
  assert.equal(
    ledger.confirmedPayoutDestinations.get('host_1').ibanMasked,
    maskAccountNumber(IBAN_B),
    'the account still points at the destination the admin set'
  );
});

// The production path is Postgres. The refusal is written on a separate connection because the
// transaction it refuses is rolled back; that is the part a memory-store test cannot prove.
import { createLedgerStore } from '../src/ledgerStore.js';
import { encryptSensitiveField, maskAccountNumber } from '../src/cryptoFields.js';

const PG_URL = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const pgSkip = PG_URL ? false : 'no Postgres configured (set AUDIT_PG_URL)';

test('Postgres: a payout request cannot redirect money to a different destination', { skip: pgSkip }, async () => {
  const store = await createLedgerStore({
    ...process.env,
    DATABASE_URL: PG_URL,
    NODE_ENV: 'test',
    BANK_ENCRYPTION_KEY: BANK_KEY,
    PAYOUT_SETTLEMENT_HOLD_HOURS: '0'
  });
  const uid = `payout_dest_${process.pid}_${Date.now().toString(36)}`;
  try {
    await store.ensureUser({ uid, displayName: 'Huda' });
    await store.pool.query(
      `INSERT INTO payout_destinations (uid, bank_account_holder, bank_name, iban_encrypted, iban_masked, confirmed_by)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [uid, 'هدى أحمد', 'بنك مصر', encryptSensitiveField(IBAN_A, store.bankKey), maskAccountNumber(IBAN_A), 'fin_1']
    );
    const request = (iban) => store.createPayoutRequest({
      uid,
      amountCoins: 500,
      payoutMethod: 'BANK_TRANSFER',
      bankAccountHolder: 'هدى أحمد',
      bankName: 'بنك مصر',
      ibanOrAccount: iban
    });

    await assert.rejects(
      () => request(IBAN_B),
      (err) => err.code === 'PAYOUT_DESTINATION_CHANGED' && err.statusCode === 409
    );
    const refused = await store.pool.query(
      `SELECT details FROM audit_logs WHERE action = 'PAYOUT_DESTINATION_CHANGE_REFUSED' AND target_id = $1`,
      [uid]
    );
    assert.equal(refused.rowCount, 1, 'the attempt survives the rollback it describes');
    assert.ok(refused.rows[0].details.requestedMasked, 'and names the destination that was asked for');

    await store.setConfirmedPayoutDestination({
      actorUid: 'fin_1',
      uid,
      bankAccountHolder: 'هدى أحمد',
      bankName: 'بنك مصر',
      ibanOrAccount: IBAN_B,
      reason: 'كشف حساب موقّع من العميلة'
    });
    const changed = await store.pool.query(
      `SELECT details FROM audit_logs WHERE action = 'PAYOUT_DESTINATION_CHANGED' AND target_id = $1`,
      [uid]
    );
    assert.equal(changed.rowCount, 1);
    assert.equal(changed.rows[0].details.previousMasked, maskAccountNumber(IBAN_A), 'the old destination is in the row');
    assert.ok(changed.rows[0].details.reason);

    // The queue flag is the reviewer's signal, so it is asserted on rows written directly: creating a
    // real Postgres request needs settled earnings this fixture does not have, and the create path is
    // covered above and in the memory-store cases. One row matches the confirmed destination, one
    // names the old one; different statuses because only one request per account may be open.
    const sameId = `pdest_same_${uid}`;
    const otherId = `pdest_other_${uid}`;
    await store.pool.query(
      `INSERT INTO payout_requests (id, uid, amount_coins, usd_equivalent_cents, payout_method,
         bank_account_holder, bank_name, iban_or_account, iban_masked, status)
       VALUES ($1,$2,500,500,'BANK_TRANSFER',$3,$4,$5,$6,'PENDING_REVIEW'),
              ($7,$2,500,500,'BANK_TRANSFER',$3,$4,$8,$9,'REJECTED')`,
      [sameId, uid, 'هدى أحمد', 'بنك مصر', encryptSensitiveField(IBAN_B, store.bankKey), maskAccountNumber(IBAN_B),
        otherId, encryptSensitiveField(IBAN_A, store.bankKey), maskAccountNumber(IBAN_A)]
    );
    // The account's own queue, not the admin one: isAdmin drops the uid filter, and the shared
    // CI database holds rows other tests encrypted with their own ephemeral key, so mapping them
    // here would fail on their ciphertext rather than on anything this test is about.
    const queue = await store.listPayoutRequests({ uid });
    assert.equal(queue.find((r) => r.id === sameId)?.destinationVerified, true, 'the confirmed destination shows as verified');
    assert.equal(queue.find((r) => r.id === otherId)?.destinationVerified, false, 'a different one shows as unverified');

    // The old destination is now the one that is refused, and the new one gets past this check.
    await assert.rejects(
      () => request(IBAN_A),
      (err) => err.code === 'PAYOUT_DESTINATION_CHANGED'
    );
    await assert.rejects(
      () => request(IBAN_B),
      (err) => err.code !== 'PAYOUT_DESTINATION_CHANGED'
    );
  } finally {
    await store.pool.query(`DELETE FROM payout_requests WHERE uid = $1`, [uid]).catch(() => {});
    await store.pool.query(`DELETE FROM payout_destinations WHERE uid = $1`, [uid]).catch(() => {});
    await store.pool.query(`DELETE FROM users WHERE uid = $1`, [uid]).catch(() => {});
    await store.close?.();
  }
});

test('Postgres: a review refused for debt writes no confirmed destination', { skip: pgSkip }, async () => {
  const store = await createLedgerStore({
    ...process.env,
    DATABASE_URL: PG_URL,
    NODE_ENV: 'test',
    BANK_ENCRYPTION_KEY: BANK_KEY,
    PAYOUT_SETTLEMENT_HOLD_HOURS: '0'
  });
  const uid = `payout_debt_${process.pid}_${Date.now().toString(36)}`;
  const requestId = `payout_debt_req_${uid}`;
  try {
    await store.ensureUser({ uid, displayName: 'Huda' });
    await store.pool.query(`UPDATE wallet_accounts SET debt_coins = 100 WHERE uid = $1`, [uid]);
    await store.pool.query(
      `INSERT INTO payout_requests (id, uid, amount_coins, usd_equivalent_cents, payout_method,
         bank_account_holder, bank_name, iban_or_account, iban_masked, status, earliest_review_at)
       VALUES ($1,$2,500,500,'BANK_TRANSFER',$3,$4,$5,$6,'PENDING_REVIEW', NOW() - INTERVAL '1 hour')`,
      [requestId, uid, 'هدى أحمد', 'بنك مصر', encryptSensitiveField(IBAN_A, store.bankKey), maskAccountNumber(IBAN_A)]
    );

    await assert.rejects(
      () => store.reviewPayoutRequest({ reviewerUid: 'fin_1', requestId, decision: 'APPROVED' }),
      (err) => err.code === 'PAYOUT_BLOCKED_BY_DEBT'
    );
    const dest = await store.pool.query(`SELECT 1 FROM payout_destinations WHERE uid = $1`, [uid]);
    assert.equal(dest.rowCount, 0, 'the refusal left no confirmed destination');
    const row = await store.pool.query(`SELECT status FROM payout_requests WHERE id = $1`, [requestId]);
    assert.equal(row.rows[0].status, 'PENDING_REVIEW', 'and the decision did not land');
  } finally {
    await store.pool.query(`DELETE FROM payout_requests WHERE uid = $1`, [uid]).catch(() => {});
    await store.pool.query(`DELETE FROM payout_destinations WHERE uid = $1`, [uid]).catch(() => {});
    await store.pool.query(`DELETE FROM users WHERE uid = $1`, [uid]).catch(() => {});
    await store.close?.();
  }
});

test('Postgres: an approval is refused when the account destination moved after the request was filed', { skip: pgSkip }, async () => {
  const store = await createLedgerStore({
    ...process.env,
    DATABASE_URL: PG_URL,
    NODE_ENV: 'test',
    BANK_ENCRYPTION_KEY: BANK_KEY,
    PAYOUT_SETTLEMENT_HOLD_HOURS: '0'
  });
  const uid = `payout_moved_${process.pid}_${Date.now().toString(36)}`;
  const requestId = `payout_moved_req_${uid}`;
  try {
    await store.ensureUser({ uid, displayName: 'Huda' });
    // The account's destination is B, set by an admin. The request was filed at A before that.
    await store.pool.query(
      `INSERT INTO payout_destinations (uid, bank_account_holder, bank_name, iban_encrypted, iban_masked, confirmed_by)
       VALUES ($1,$2,$3,$4,$5,'fin_1')`,
      [uid, 'هدى أحمد', 'بنك مصر', encryptSensitiveField(IBAN_B, store.bankKey), maskAccountNumber(IBAN_B)]
    );
    await store.pool.query(
      `INSERT INTO payout_requests (id, uid, amount_coins, usd_equivalent_cents, payout_method,
         bank_account_holder, bank_name, iban_or_account, iban_masked, status, earliest_review_at)
       VALUES ($1,$2,500,500,'BANK_TRANSFER',$3,$4,$5,$6,'PENDING_REVIEW', NOW() - INTERVAL '1 hour')`,
      [requestId, uid, 'هدى أحمد', 'بنك مصر', encryptSensitiveField(IBAN_A, store.bankKey), maskAccountNumber(IBAN_A)]
    );

    await assert.rejects(
      () => store.reviewPayoutRequest({ reviewerUid: 'fin_2', requestId, decision: 'APPROVED' }),
      (err) => err.code === 'PAYOUT_DESTINATION_MOVED' && err.statusCode === 409
    );

    const dest = await store.pool.query(`SELECT iban_masked, confirmed_by FROM payout_destinations WHERE uid = $1`, [uid]);
    assert.equal(dest.rows[0].iban_masked, maskAccountNumber(IBAN_B), 'the account destination is still the admin one');
    assert.equal(dest.rows[0].confirmed_by, 'fin_1', 'and still names the admin who set it');
    const row = await store.pool.query(`SELECT status FROM payout_requests WHERE id = $1`, [requestId]);
    assert.equal(row.rows[0].status, 'PENDING_REVIEW', 'the decision did not land');

    // Written outside the transaction, so it survives the rollback the refusal causes.
    const refused = await store.pool.query(
      `SELECT actor_uid, details FROM audit_logs WHERE action = 'PAYOUT_APPROVAL_DESTINATION_MOVED' AND target_id = $1`,
      [requestId]
    );
    assert.equal(refused.rowCount, 1, 'the refusal survives the rollback it describes');
    assert.equal(refused.rows[0].actor_uid, 'fin_2');
    assert.equal(refused.rows[0].details.requestMasked, maskAccountNumber(IBAN_A));
    assert.equal(refused.rows[0].details.accountMasked, maskAccountNumber(IBAN_B));

    // With no baseline there is nothing to move, and the approval still confirms the request's own
    // destination: the first-request path is unchanged.
    await store.pool.query(`DELETE FROM payout_destinations WHERE uid = $1`, [uid]);
    await store.reviewPayoutRequest({ reviewerUid: 'fin_2', requestId, decision: 'APPROVED' });
    const confirmed = await store.pool.query(`SELECT iban_masked, confirmed_by FROM payout_destinations WHERE uid = $1`, [uid]);
    assert.equal(confirmed.rows[0].iban_masked, maskAccountNumber(IBAN_A), 'the first approval still establishes the baseline');
    assert.equal(confirmed.rows[0].confirmed_by, 'fin_2');
  } finally {
    await store.pool.query(`DELETE FROM payout_requests WHERE uid = $1`, [uid]).catch(() => {});
    await store.pool.query(`DELETE FROM payout_destinations WHERE uid = $1`, [uid]).catch(() => {});
    await store.pool.query(`DELETE FROM users WHERE uid = $1`, [uid]).catch(() => {});
    await store.close?.();
  }
});

// The flag and the permission are two different walls, and this route had only the second one: a
// FINANCE_ADMIN could store an account number for an account while withdrawals were switched off,
// which is a bank detail held for a feature that cannot run. The privacy policy now says what is
// held and why, so the "why" has to be true - with the switch off, nothing is accepted here.
test('with withdrawals switched off the admin destination route refuses and stores nothing', async () => {
  const ledger = makeLedger();
  const env = {
    NODE_ENV: 'test',
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    BANK_ENCRYPTION_KEY: BANK_KEY,
    // PAYOUTS_ENABLED is deliberately absent: that is how it ships.
    PAYOUT_SETTLEMENT_HOLD_HOURS: '0'
  };
  const tokens = {
    'session:finance': { uid: 'fin_1', name: 'Finance', email: 'f@huh.app', isAdmin: true, adminRole: 'FINANCE_ADMIN' }
  };
  const { server } = createCallServer({ env, ledger, tokenVerifier: async (t) => tokens[t] || null });
  const base = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
  try {
    const res = await fetch(`${base}/api/admin/users/host_1/payout-destination`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer session:finance' },
      body: JSON.stringify({
        bankAccountHolder: 'هدى أحمد', bankName: 'بنك مصر', ibanOrAccount: IBAN_B, reason: 'كشف حساب موقّع'
      })
    });
    assert.equal(res.status, 503, 'the switch, not the permission, is what refuses');
    assert.equal((await res.json()).error, 'FEATURE_DISABLED');
    assert.equal(ledger.confirmedPayoutDestinations.size, 0, 'no account number was stored');
    assert.equal((await ledger.getAuditLogs({ action: 'PAYOUT_DESTINATION_CHANGED' })).length, 0, 'and no change was recorded');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
