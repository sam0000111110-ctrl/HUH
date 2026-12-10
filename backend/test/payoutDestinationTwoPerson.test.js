// Two people on a payout destination: the admin who moves an account's destination must not be the
// admin who approves the payout that confirms it. One FINANCE_ADMIN could otherwise point a host's
// payout at an account they control and approve it in the same session.
//
// The rule is behind `PAYOUT_DESTINATION_TWO_PERSON`, off by default. Off has to be the code that
// shipped before the rule existed, and the test below proves that by running the exact scenario and
// reading the wallet and the audit rows, not by asserting the flag is false.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, createLedgerStore } from '../src/ledgerStore.js';
import { encryptSensitiveField, maskAccountNumber } from '../src/cryptoFields.js';

const BANK_KEY = 'b'.repeat(64);
const IBAN_A = 'EG380019000500000000263180002';
const IBAN_B = 'EG380019000500000000263180999';
const NOW = 1_760_000_000_000;

function makeLedger({ twoPerson = false } = {}) {
  const ledger = new MemoryLedgerStore({
    env: { BANK_ENCRYPTION_KEY: BANK_KEY, ...(twoPerson ? { PAYOUT_DESTINATION_TWO_PERSON: 'true' } : {}) },
    nowProvider: () => NOW,
    payoutHoldMs: 0
  });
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

const request = (ledger, iban) => ledger.createPayoutRequest({
  uid: 'host_1',
  amountCoins: 500,
  payoutMethod: 'BANK_TRANSFER',
  bankAccountHolder: 'هدى أحمد',
  bankName: 'بنك مصر',
  ibanOrAccount: iban
});

/** A confirmed baseline at IBAN_A, then an admin change to IBAN_B, then a request filed at B. */
async function changedDestinationWithRequest(ledger, changer = 'fin_1') {
  const first = await request(ledger, IBAN_A);
  await ledger.reviewPayoutRequest({ reviewerUid: 'fin_1', requestId: first.request.id, decision: 'APPROVED' });
  await ledger.reviewPayoutRequest({
    reviewerUid: 'fin_2', requestId: first.request.id, decision: 'PAID', paymentReference: 'SWIFT-1'
  });
  await ledger.setConfirmedPayoutDestination({
    actorUid: changer, uid: 'host_1',
    bankAccountHolder: 'هدى أحمد', bankName: 'بنك مصر', ibanOrAccount: IBAN_B,
    reason: 'كشف حساب موقّع من العميلة'
  });
  const filed = await request(ledger, IBAN_B);
  return filed.request.id;
}

test('flag off: the same admin may change the destination and approve the payout, exactly as today', async () => {
  const ledger = makeLedger();
  const requestId = await changedDestinationWithRequest(ledger);

  // The changer is recorded on the destination as a fact, before any decision is taken.
  assert.equal(ledger.confirmedPayoutDestinations.get('host_1').changedByUid, 'fin_1');
  const walletBefore = { ...(await ledger.getWalletSummary('host_1')).wallet };
  const auditsBefore = (await ledger.getAuditLogs({ limit: 500 })).length;

  const result = await ledger.reviewPayoutRequest({ reviewerUid: 'fin_1', requestId, decision: 'APPROVED' });
  assert.equal(result.request.status, 'APPROVED', 'the approval lands');

  // The wallet is the wallet today's code leaves: nothing moved, the reservation is still held.
  const walletAfter = (await ledger.getWalletSummary('host_1')).wallet;
  assert.equal(walletAfter.reservedPayoutCoins, walletBefore.reservedPayoutCoins);
  assert.equal(walletAfter.hostEarningsCoins, walletBefore.hostEarningsCoins);
  assert.equal(walletAfter.hostEarningsWithdrawableCoins, walletBefore.hostEarningsWithdrawableCoins);

  // And the audit trail is today's trail: one approval row, no refusal row, no destination row.
  const written = (await ledger.getAuditLogs({ limit: 500 })).slice(0, (await ledger.getAuditLogs({ limit: 500 })).length - auditsBefore);
  assert.deepEqual(written.map((r) => r.action), ['PAYOUT_APPROVED']);
  assert.equal((await ledger.getAuditLogs({ action: 'PAYOUT_DESTINATION_SELF_APPROVAL_REFUSED' })).length, 0);

  // The approval settled the change: the record keeps who set the destination, and stops carrying a
  // pending changer. That is the new columns' own lifecycle, not a decision about money or a row in
  // the trail - which is why the wallet and audit assertions above are the proof that off is today.
  const settled = ledger.confirmedPayoutDestinations.get('host_1');
  assert.equal(settled.changedByUid, null);
  assert.equal(settled.confirmedBy, 'fin_1');
});

test('flag on: the admin who moved the destination cannot approve the payout at it', async () => {
  const ledger = makeLedger({ twoPerson: true });
  const requestId = await changedDestinationWithRequest(ledger);

  await assert.rejects(
    () => ledger.reviewPayoutRequest({ reviewerUid: 'fin_1', requestId, decision: 'APPROVED' }),
    (err) => err.code === 'PAYOUT_DESTINATION_TWO_PERSON_REQUIRED' && err.statusCode === 409
  );

  assert.equal(ledger.payoutRequests.get(requestId).status, 'PENDING_REVIEW', 'the request is still open');
  const dest = ledger.confirmedPayoutDestinations.get('host_1');
  assert.equal(dest.changedByUid, 'fin_1', 'and the change is still waiting for a second admin');
  assert.equal(dest.confirmedBy, 'fin_1');

  const refused = await ledger.getAuditLogs({ action: 'PAYOUT_DESTINATION_SELF_APPROVAL_REFUSED' });
  assert.equal(refused.length, 1);
  assert.equal(refused[0].actorUid, 'fin_1', 'the row names the admin whose approval was refused');
  assert.equal(refused[0].targetId, requestId);
  assert.equal(refused[0].details.changedByUid, 'fin_1', 'and who had moved the destination');
  assert.ok(refused[0].details.changedAtMs, 'with when they moved it');

  // A different admin approves, and the change is settled: it is no longer waiting for anyone.
  const approved = await ledger.reviewPayoutRequest({ reviewerUid: 'fin_2', requestId, decision: 'APPROVED' });
  assert.equal(approved.request.status, 'APPROVED');
  const settled = ledger.confirmedPayoutDestinations.get('host_1');
  assert.equal(settled.changedByUid, null, 'the approval cleared the pending change');
  assert.equal(settled.changedAtMs, null);
  assert.equal(settled.confirmedBy, 'fin_1', 'the record of who set the destination is untouched');

  // Which is what makes the next request approvable by the original admin again.
  await ledger.reviewPayoutRequest({ reviewerUid: 'fin_3', requestId, decision: 'PAID', paymentReference: 'SWIFT-2' });
  const next = await request(ledger, IBAN_B);
  const again = await ledger.reviewPayoutRequest({ reviewerUid: 'fin_1', requestId: next.request.id, decision: 'APPROVED' });
  assert.equal(again.request.status, 'APPROVED', 'no pending change, so the rule has nothing to refuse');
});

test('flag on: a first confirmation is not a change, so the same admin may approve it', async () => {
  const ledger = makeLedger({ twoPerson: true });
  const first = await request(ledger, IBAN_A);
  const approved = await ledger.reviewPayoutRequest({ reviewerUid: 'fin_1', requestId: first.request.id, decision: 'APPROVED' });
  assert.equal(approved.request.status, 'APPROVED');
  const dest = ledger.confirmedPayoutDestinations.get('host_1');
  assert.equal(dest.confirmedBy, 'fin_1');
  assert.equal(dest.changedByUid, null, 'nobody moved anything: this is the account s first destination');
});

test('flag on: a request whose destination moved is refused for the move before the two-person rule', async () => {
  const ledger = makeLedger({ twoPerson: true });
  const requestId = await changedDestinationWithRequest(ledger);
  // The admin moves the destination again, so the filed request no longer matches the account.
  await ledger.setConfirmedPayoutDestination({
    actorUid: 'fin_1', uid: 'host_1',
    bankAccountHolder: 'هدى أحمد', bankName: 'بنك مصر', ibanOrAccount: IBAN_A,
    reason: 'تصحيح رقم الحساب'
  });
  await assert.rejects(
    () => ledger.reviewPayoutRequest({ reviewerUid: 'fin_1', requestId, decision: 'APPROVED' }),
    (err) => err.code === 'PAYOUT_DESTINATION_MOVED' && err.statusCode === 409
  );
  assert.equal((await ledger.getAuditLogs({ action: 'PAYOUT_DESTINATION_SELF_APPROVAL_REFUSED' })).length, 0);
});

const PG_URL = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const pgSkip = PG_URL ? false : 'no Postgres configured (set AUDIT_PG_URL)';

async function pgStore(twoPerson) {
  return createLedgerStore({
    ...process.env,
    DATABASE_URL: PG_URL,
    NODE_ENV: 'test',
    BANK_ENCRYPTION_KEY: BANK_KEY,
    PAYOUT_SETTLEMENT_HOLD_HOURS: '0',
    ...(twoPerson ? { PAYOUT_DESTINATION_TWO_PERSON: 'true' } : {})
  });
}

/** A destination the admin moved, and one open request filed at it. */
async function pgFixture(store, uid, requestId, { changedBy = 'fin_1' } = {}) {
  await store.ensureUser({ uid, displayName: 'Huda' });
  await store.pool.query(
    `INSERT INTO payout_destinations (uid, bank_account_holder, bank_name, iban_encrypted, iban_masked, confirmed_by, changed_by, changed_at)
     VALUES ($1,$2,$3,$4,$5,'fin_1',$6::text, CASE WHEN $6::text IS NULL THEN NULL ELSE NOW() END)`,
    [uid, 'هدى أحمد', 'بنك مصر', encryptSensitiveField(IBAN_B, store.bankKey), maskAccountNumber(IBAN_B), changedBy]
  );
  await store.pool.query(
    `INSERT INTO payout_requests (id, uid, amount_coins, usd_equivalent_cents, payout_method,
       bank_account_holder, bank_name, iban_or_account, iban_masked, status, earliest_review_at)
     VALUES ($1,$2,500,500,'BANK_TRANSFER',$3,$4,$5,$6,'PENDING_REVIEW', NOW() - INTERVAL '1 hour')`,
    [requestId, uid, 'هدى أحمد', 'بنك مصر', encryptSensitiveField(IBAN_B, store.bankKey), maskAccountNumber(IBAN_B)]
  );
}

async function pgCleanup(store, uid) {
  await store.pool.query(`DELETE FROM payout_requests WHERE uid = $1`, [uid]).catch(() => {});
  await store.pool.query(`DELETE FROM payout_destinations WHERE uid = $1`, [uid]).catch(() => {});
  await store.pool.query(`DELETE FROM users WHERE uid = $1`, [uid]).catch(() => {});
  await store.close?.();
}

test('Postgres flag off: the same admin may change the destination and approve, and no refusal row is written', { skip: pgSkip }, async () => {
  const store = await pgStore(false);
  const uid = `payout_two_person_off_${process.pid}_${Date.now().toString(36)}`;
  const requestId = `payout_two_person_off_req_${uid}`;
  try {
    await pgFixture(store, uid, requestId);
    const before = await store.pool.query(`SELECT reserved_payout_coins, host_earnings_coins FROM wallet_accounts WHERE uid = $1`, [uid]);
    await store.reviewPayoutRequest({ reviewerUid: 'fin_1', requestId, decision: 'APPROVED' });
    const row = await store.pool.query(`SELECT status FROM payout_requests WHERE id = $1`, [requestId]);
    assert.equal(row.rows[0].status, 'APPROVED', 'the approval lands, as it does today');
    const after = await store.pool.query(`SELECT reserved_payout_coins, host_earnings_coins FROM wallet_accounts WHERE uid = $1`, [uid]);
    assert.deepEqual(after.rows[0], before.rows[0], 'the wallet is the wallet today s code leaves');
    const refused = await store.pool.query(`SELECT 1 FROM audit_logs WHERE action = 'PAYOUT_DESTINATION_SELF_APPROVAL_REFUSED' AND target_id = $1`, [requestId]);
    assert.equal(refused.rowCount, 0, 'and no refusal row exists that today s code would not write');
  } finally {
    await pgCleanup(store, uid);
  }
});

test('Postgres flag on: the admin who moved the destination is refused, and a second admin settles the change', { skip: pgSkip }, async () => {
  const store = await pgStore(true);
  const uid = `payout_two_person_on_${process.pid}_${Date.now().toString(36)}`;
  const requestId = `payout_two_person_on_req_${uid}`;
  try {
    await pgFixture(store, uid, requestId);
    await assert.rejects(
      () => store.reviewPayoutRequest({ reviewerUid: 'fin_1', requestId, decision: 'APPROVED' }),
      (err) => err.code === 'PAYOUT_DESTINATION_TWO_PERSON_REQUIRED' && err.statusCode === 409
    );
    const row = await store.pool.query(`SELECT status FROM payout_requests WHERE id = $1`, [requestId]);
    assert.equal(row.rows[0].status, 'PENDING_REVIEW', 'the request is still open');
    const dest = await store.pool.query(`SELECT changed_by FROM payout_destinations WHERE uid = $1`, [uid]);
    assert.equal(dest.rows[0].changed_by, 'fin_1', 'the change is still waiting for a second admin');
    const refused = await store.pool.query(
      `SELECT actor_uid, details FROM audit_logs WHERE action = 'PAYOUT_DESTINATION_SELF_APPROVAL_REFUSED' AND target_id = $1`,
      [requestId]
    );
    assert.equal(refused.rowCount, 1, 'the refusal survives the rollback it describes');
    assert.equal(refused.rows[0].actor_uid, 'fin_1');
    assert.equal(refused.rows[0].details.changedByUid, 'fin_1');

    await store.reviewPayoutRequest({ reviewerUid: 'fin_2', requestId, decision: 'APPROVED' });
    const settled = await store.pool.query(`SELECT changed_by, changed_at, confirmed_by FROM payout_destinations WHERE uid = $1`, [uid]);
    assert.equal(settled.rows[0].changed_by, null, 'the approval cleared the pending change');
    assert.equal(settled.rows[0].changed_at, null);
    assert.equal(settled.rows[0].confirmed_by, 'fin_1', 'and left the record of who set the destination');
  } finally {
    await pgCleanup(store, uid);
  }
});
