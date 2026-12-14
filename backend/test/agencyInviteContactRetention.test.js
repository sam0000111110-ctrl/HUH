// The contact on an agency invite is somebody else's personal data, and it is only needed while the
// offer can still be delivered or answered. Migration 051 required every row to keep one, so a
// decided invite kept a stranger's phone number for ever and survived either account's deletion.
//
// The rule this pins: the contact is erased, the row is not. What survives is the state, the rate and
// a digest of the contact - of the contact itself, not of the row, so two offers to one person carry
// the same digest and the digest is useless as a contact list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import {
  purgeInviteContactHashes,
  resolveRetentionConfig,
  RETENTION_DEFAULTS
} from '../src/retentionPurge.js';

process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const BANK_KEY = 'k'.repeat(32);
const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = 1_750_000_000_000;
const PHONE = '+201000000123';

function makeStore({ now = NOW } = {}) {
  const clock = { now };
  const store = new MemoryLedgerStore({
    nowProvider: () => clock.now,
    env: {
      BANK_ENCRYPTION_KEY: BANK_KEY,
      PAYOUT_SETTLEMENT_HOLD_HOURS: '0',
      FIRST_PURCHASE_BONUS_PERCENT: '0',
      RANK_GIFT_DISCOUNT_ENABLED: 'false',
      AGENCIES_ENABLED: 'true'
    }
  });
  return { store, clock };
}

async function makeAgent(store, uid) {
  await store.ensureUser({ uid, displayName: uid, email: `${uid}@example.com` });
  await store.submitAgeVerification({
    uid, displayName: uid, email: `${uid}@example.com`, dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1
  });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
  await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: uid, isAgent: true, agentCommissionPercent: 20
  });
}

async function makeAdult(store, uid, { phone = '', email = '' } = {}) {
  await store.ensureUser({
    uid, displayName: uid, phoneNumber: phone, phoneVerified: Boolean(phone), email, emailVerified: Boolean(email)
  });
  await store.submitAgeVerification({
    uid, displayName: uid, email: email || `${uid}@example.com`, dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1
  });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
}

test('an undecided invite keeps the contact it needs, whatever the window says', async () => {
  const { store, clock } = makeStore();
  await makeAgent(store, 'agent_1');
  const created = await store.createSubAgentInvite({ agentUid: 'agent_1', inviteePhone: PHONE });

  // A pass a year later: the offer is past its expiry, so it is a decided row and it goes. What must
  // not happen is a standing offer losing the contact that is the only thing it can be acted on with.
  clock.now = NOW + 400 * DAY_MS;
  const fresh = await store.createSubAgentInvite({ agentUid: 'agent_1', inviteePhone: '+201000000777' });
  const result = await store.clearDecidedInviteContacts({ olderThanMs: clock.now });

  assert.equal(result.cleared, 1, 'only the offer that is no longer standing');
  const old = store.agencyInvites.get(created.invite.id);
  assert.equal(old.state, 'EXPIRED', 'the expiry is recorded, which is what the window runs from');
  assert.equal(old.inviteePhone, '', 'and the contact is gone');
  assert.equal(old.inviteeContactHash.length, 64, 'the row still says which person it went to, as a digest');
  const stillStanding = store.agencyInvites.get(fresh.invite.id);
  assert.equal(stillStanding.inviteePhone, '+201000000777', 'a standing offer keeps its contact');
  assert.equal(stillStanding.contactClearedAtMs, undefined);
});

test('a decided invite loses the contact after the window and keeps its state', async () => {
  const { store, clock } = makeStore();
  await makeAgent(store, 'agent_1');
  await makeAdult(store, 'invitee', { phone: PHONE });
  const created = await store.createSubAgentInvite({ agentUid: 'agent_1', inviteePhone: PHONE });
  await store.declineSubAgentInvite({ inviteId: created.invite.id, uid: 'invitee' });

  // Inside the window: the inviter can still see who they offered, which is the whole point of the
  // thirty days.
  const early = await store.clearDecidedInviteContacts({ olderThanMs: clock.now - 30 * DAY_MS });
  assert.equal(early.cleared, 0);
  assert.equal(store.agencyInvites.get(created.invite.id).inviteePhone, PHONE);

  clock.now = NOW + 31 * DAY_MS;
  const late = await store.clearDecidedInviteContacts({ olderThanMs: clock.now - 30 * DAY_MS });
  assert.equal(late.cleared, 1);
  const row = store.agencyInvites.get(created.invite.id);
  assert.equal(row.inviteePhone, '', 'the phone number is erased');
  assert.equal(row.inviteeEmail, '');
  assert.equal(row.state, 'DECLINED', 'the row survives with what happened to the offer');
  assert.equal(row.commissionPercent, 20, 'and with the terms it carried');
  assert.equal(row.contactClearedAtMs, clock.now);
  assert.match(row.inviteeContactHash, /^[0-9a-f]{64}$/);
});

test('the digest is of the contact, so two offers to one person carry the same one', async () => {
  const { store, clock } = makeStore();
  await makeAgent(store, 'agent_1');
  await makeAgent(store, 'agent_2');
  const first = await store.createSubAgentInvite({ agentUid: 'agent_1', inviteePhone: PHONE });
  // The same person, typed differently and by another agency: one person, two offers.
  const second = await store.createSubAgentInvite({ agentUid: 'agent_2', inviteePhone: '00201000000123' });

  clock.now = NOW + 40 * DAY_MS;
  await store.clearDecidedInviteContacts({ olderThanMs: clock.now });

  const a = store.agencyInvites.get(first.invite.id);
  const b = store.agencyInvites.get(second.invite.id);
  assert.equal(a.inviteeContactHash, b.inviteeContactHash, 'the same person, the same digest');
  assert.notEqual(a.id, b.id, 'and two different rows: the digest is not an identifier of the row');
  assert.equal(a.inviteePhone, '');
  assert.equal(b.inviteePhone, '');
});

test('deleting either account clears the contact immediately, and the row stays', async () => {
  const { store } = makeStore();
  await makeAgent(store, 'agent_1');
  await makeAdult(store, 'invitee', { phone: PHONE });
  const created = await store.createSubAgentInvite({ agentUid: 'agent_1', inviteePhone: PHONE });

  // The invitee deletes their account while the offer is still standing: the offer cannot outlive the
  // person it was addressed to, and neither can the contact on it.
  await store.deleteUserAccount({ uid: 'invitee' });
  const row = store.agencyInvites.get(created.invite.id);
  assert.equal(row.inviteePhone, '', 'no purge run needed: the deletion itself erased it');
  assert.equal(row.state, 'CANCELLED', 'a standing offer is withdrawn by the deletion that ended it');
  assert.ok(row.decidedAtMs, 'and it records when, because a decided row has to say');
  assert.match(row.inviteeContactHash, /^[0-9a-f]{64}$/, 'the digest is what is left to match a dispute against');

  // The other side: an offer the deleted account sent is erased too.
  const second = await store.createSubAgentInvite({ agentUid: 'agent_1', inviteePhone: '+201000000999' });
  await store.deleteUserAccount({ uid: 'agent_1' });
  const sent = store.agencyInvites.get(second.invite.id);
  assert.equal(sent.inviteePhone, '', 'the contact on an offer the deleted agency sent goes with it');
  assert.equal(sent.state, 'CANCELLED');
});

// ---------------------------------------------------------------------------------------------
// The digest's own period.
//
// The contact is replaced by a SHA-256 digest, and 052 set no period for it: a digest of a phone
// number stayed on the row for ever, and a phone number's space is small enough to walk. The window
// is the money window, because a dispute about who an offer went to is a dispute about the commission
// it led to. These tests drive the two statements the pass issues, over a table small enough to read.
// ---------------------------------------------------------------------------------------------

/** The two invite statements, over a tiny table, so what is counted and what changes can be read. */
function inviteHashTable(rows) {
  const issued = [];
  const query = async (sql, params = []) => {
    const flat = sql.replace(/\s+/g, ' ').trim();
    issued.push({ sql: flat, params });
    if (flat.includes('FROM agency_invites') && flat.includes('count(*)')) {
      const cutoff = Date.parse(params[0]);
      return { rows: [{ n: rows.filter((r) => r.hash && r.clearedAt && r.clearedAt <= cutoff).length }] };
    }
    if (flat.startsWith('UPDATE agency_invites') && flat.includes('SET invitee_contact_hash = NULL')) {
      const cutoff = Date.parse(params[0]);
      let cleared = 0;
      for (const row of rows) {
        if (row.hash && row.clearedAt && row.clearedAt <= cutoff) {
          row.hash = null;
          cleared += 1;
        }
      }
      return { rowCount: cleared, rows: [] };
    }
    throw new Error(`unexpected statement: ${flat}`);
  };
  return { query, issued, rows };
}

const YEARS_5 = 5 * 365.25 * DAY_MS;

test('a digest inside the money window stays, one past it is nulled, and the row is not touched', async () => {
  const config = resolveRetentionConfig({});
  const rows = [
    // Decided, contact erased, and the erasure is older than the money window: the digest has no
    // accounting value left, and it is the only thing this pass removes.
    { id: 'agin_old', hash: 'a'.repeat(64), clearedAt: NOW - YEARS_5 - DAY_MS, state: 'DECLINED', rate: 20 },
    // Erased four years ago: still inside the window, so a dispute can still be answered with it.
    { id: 'agin_recent', hash: 'b'.repeat(64), clearedAt: NOW - 4 * 365.25 * DAY_MS, state: 'ACCEPTED', rate: 15 },
    // No digest at all (a row whose contact was never erased): nothing to do.
    { id: 'agin_pending', hash: null, clearedAt: null, state: 'PENDING', rate: 20 }
  ];
  const table = inviteHashTable(rows);
  const summary = { dryRun: false, failed: 0 };

  await purgeInviteContactHashes({ query: table.query, config, now: NOW, summary });

  assert.equal(summary.inviteContactHashes.cleared, 1, 'one digest, and only the one past the window');
  assert.equal(summary.inviteContactHashes.windowDays, Math.round(config.moneyRetentionYears * 365.25),
    'the period is the money window, not a second number invented for this table');
  assert.equal(rows[0].hash, null, 'the digest of a phone number is gone once it is too old to matter');
  assert.equal(rows[1].hash, 'b'.repeat(64), 'a digest inside the window is kept');
  assert.equal(rows[2].hash, null);
  // Nothing else about the rows moved: the record of what was offered is what the inviter's list reads.
  assert.equal(rows[0].state, 'DECLINED');
  assert.equal(rows[0].rate, 20);
  assert.equal(rows[0].clearedAt, NOW - YEARS_5 - DAY_MS, 'the time the contact was erased is the clock, and it stays');

  // Idempotent: the second pass matches nothing, because the condition is on a value that is now NULL.
  await purgeInviteContactHashes({ query: table.query, config, now: NOW, summary });
  assert.equal(summary.inviteContactHashes.cleared, 0, 'a second pass changes nothing');
  assert.equal(rows[1].hash, 'b'.repeat(64));
});

test('a dry run counts the digests it would null and changes none of them', async () => {
  const config = resolveRetentionConfig({});
  const rows = [{ id: 'agin_old', hash: 'c'.repeat(64), clearedAt: NOW - YEARS_5 - DAY_MS }];
  const table = inviteHashTable(rows);
  const summary = { dryRun: true, failed: 0 };

  await purgeInviteContactHashes({ query: table.query, config, now: NOW, summary });

  assert.equal(summary.inviteContactHashes.wouldClear, 1, 'the dry run says what a real pass would do');
  assert.equal(summary.inviteContactHashes.cleared, 0);
  assert.equal(rows[0].hash, 'c'.repeat(64), 'and it changed nothing');
  assert.equal(table.issued.some((s) => s.sql.startsWith('UPDATE')), false, 'a dry run issues no write at all');
});

test('the digest window follows the money window when an operator moves it', async () => {
  const config = resolveRetentionConfig({ RETENTION_MONEY_YEARS: '2' });
  const rows = [{ id: 'agin_old', hash: 'd'.repeat(64), clearedAt: NOW - 3 * 365.25 * DAY_MS }];
  const table = inviteHashTable(rows);
  const summary = { dryRun: false, failed: 0 };

  await purgeInviteContactHashes({ query: table.query, config, now: NOW, summary });

  assert.equal(summary.inviteContactHashes.windowDays, Math.round(2 * 365.25), 'one number, one place');
  assert.equal(summary.inviteContactHashes.cleared, 1, 'a shorter money window shortens this one with it');
  assert.equal(rows[0].hash, null);
});

test('the retention window is one number, and it is thirty days', () => {
  const config = resolveRetentionConfig({});
  assert.equal(config.agencyInviteContactDays, 30);
  assert.equal(RETENTION_DEFAULTS.agencyInviteContactDays, 30);
  const overridden = resolveRetentionConfig({ RETENTION_AGENCY_INVITE_CONTACT_DAYS: '7' });
  assert.equal(overridden.agencyInviteContactDays, 7, 'and an operator can move it in one place');
});

// ---------------------------------------------------------------------------------------------
// The Postgres half. Written here and skipped without a database; `postgres-money` runs it, and it
// is the only thing that runs the two UPDATEs - the same reason 74ada0ba's first CI run found a
// defect that existed in exactly one of the two stores.
// ---------------------------------------------------------------------------------------------
const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skipPg = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

let pgPool = null;
let pgSchema = null;

test('Postgres erases a decided invite contact and leaves the row', { skip: skipPg, timeout: 180_000 }, async () => {
  const pg = (await import('pg')).default;
  const { PostgresLedgerStore } = await import('../src/ledgerStore.js');
  const { runMigrations } = await import('../src/migrator.js');
  if (!pgPool) pgPool = new pg.Pool({ connectionString: URL_DB, max: 1 });
  if (!pgSchema) pgSchema = runMigrations(pgPool);
  await pgSchema;

  const store = new PostgresLedgerStore({
    pool: pgPool,
    nowProvider: () => NOW,
    env: { NODE_ENV: 'test', BANK_ENCRYPTION_KEY: BANK_KEY, AGENCIES_ENABLED: 'true' }
  });
  const tag = Math.random().toString(36).slice(2, 8);
  const decided = `agin_dec_${tag}`;
  const standing = `agin_stn_${tag}`;
  const invited = `agin_del_${tag}`;
  const deletedUid = `uid_del_${tag}`;

  // One decided invite whose decision is inside the window, one decided long ago, one still standing.
  await pgPool.query(
    `INSERT INTO agency_invites (id, agency_id, inviter_uid, invitee_phone, invitee_email, commission_percent, state, created_at, expires_at, decided_at)
     VALUES ($1,'ag_1','agent_1',$3,'',20,'DECLINED', NOW(), NOW() + INTERVAL '14 days', NOW()),
            ($2,'ag_1','agent_1',$4,'',20,'DECLINED', NOW(), NOW() + INTERVAL '14 days', NOW() - INTERVAL '40 days'),
            ($5,'ag_1','agent_1',$6,'',20,'PENDING', NOW(), NOW() + INTERVAL '14 days', NULL)`,
    [decided, `agin_old_${tag}`, '+201000000111', '+201000000222', standing, '+201000000333']
  );

  const result = await store.clearDecidedInviteContacts({ olderThanMs: Date.now() - 30 * DAY_MS });
  assert.ok(result.cleared >= 1, 'the offer decided forty days ago is the one this pass clears');

  const old = await pgPool.query(`SELECT * FROM agency_invites WHERE id = $1`, [`agin_old_${tag}`]);
  assert.equal(old.rows[0].invitee_phone, '', 'the phone number is erased');
  assert.equal(old.rows[0].state, 'DECLINED', 'the row survives with its state');
  assert.equal(String(old.rows[0].invitee_contact_hash || '').length, 64, 'and a digest of the contact');

  const inside = await pgPool.query(`SELECT * FROM agency_invites WHERE id = $1`, [decided]);
  assert.equal(inside.rows[0].invitee_phone, '+201000000111', 'a decision inside the window keeps it');

  const pending = await pgPool.query(`SELECT * FROM agency_invites WHERE id = $1`, [standing]);
  assert.equal(pending.rows[0].invitee_phone, '+201000000333', 'a standing offer keeps the contact it needs');

  // And the deletion path, which must not wait for a purge run.
  await store.ensureUser({ uid: deletedUid, displayName: deletedUid, phoneNumber: '+201000000444', phoneVerified: true });
  await pgPool.query(
    `INSERT INTO agency_invites (id, agency_id, inviter_uid, invitee_phone, invitee_email, commission_percent, state, created_at, expires_at)
     VALUES ($1,'ag_1','agent_1','+201000000444','',20,'PENDING', NOW(), NOW() + INTERVAL '14 days')`,
    [invited]
  );
  await store.deleteUserAccount({ uid: deletedUid });
  const afterDelete = await pgPool.query(`SELECT * FROM agency_invites WHERE id = $1`, [invited]);
  assert.equal(afterDelete.rows[0].invitee_phone, '', 'the deletion erases the contact immediately');
  assert.equal(afterDelete.rows[0].state, 'CANCELLED', 'and withdraws the offer it can no longer honour');
  assert.ok(afterDelete.rows[0].decided_at, 'recording when, because a decided row has to say');

  await pgPool.query(`DELETE FROM agency_invites WHERE id = ANY($1::text[])`, [[decided, `agin_old_${tag}`, standing, invited]]);
  // The wallet row is written by `ensureUser` and holds the foreign key into users, so it goes first.
  // This is the test's own cleanup: nothing in the product code deletes a users row - account deletion
  // sets deleted_at - and the failure that sent this here was this line, not the deletion path.
  await pgPool.query(`DELETE FROM wallet_accounts WHERE uid = $1`, [deletedUid]);
  await pgPool.query(`DELETE FROM users WHERE uid = $1`, [deletedUid]);
});

test('Postgres nulls a digest past the money window, keeps a newer one, and keeps the row', { skip: skipPg, timeout: 180_000 }, async () => {
  const pg = (await import('pg')).default;
  const { runMigrations } = await import('../src/migrator.js');
  if (!pgPool) pgPool = new pg.Pool({ connectionString: URL_DB, max: 1 });
  if (!pgSchema) pgSchema = runMigrations(pgPool);
  await pgSchema;

  const tag = Math.random().toString(36).slice(2, 8);
  const oldId = `agin_hash_old_${tag}`;
  const newerId = `agin_hash_new_${tag}`;
  const hash = 'e'.repeat(64);
  // `accepted_uid` is not decoration: migration 051's `agency_invites_decision_consistent` refuses an
  // ACCEPTED row without one, so a fixture that leaves it out describes a row the schema does not
  // allow. There is no foreign key on the column on purpose (the record has to outlive the account),
  // so a plain uid is a row the database accepts - and this half is the only thing that would have
  // said so, because the in-memory store has no constraints to violate.
  const acceptedUid = `agin_accepted_${tag}`;
  await pgPool.query(
    `INSERT INTO agency_invites
       (id, agency_id, inviter_uid, invitee_phone, invitee_email, commission_percent, state, created_at, expires_at,
        decided_at, accepted_uid, contact_cleared_at, invitee_contact_hash)
     VALUES ($1,'ag_1','agent_1','','',20,'DECLINED', NOW() - INTERVAL '6 years', NOW() - INTERVAL '6 years',
             NOW() - INTERVAL '6 years', NULL, NOW() - INTERVAL '6 years', $3),
            ($2,'ag_1','agent_1','','',15,'ACCEPTED', NOW() - INTERVAL '1 year', NOW() - INTERVAL '1 year',
             NOW() - INTERVAL '1 year', $4, NOW() - INTERVAL '1 year', $3)`,
    [oldId, newerId, hash, acceptedUid]
  );

  const config = resolveRetentionConfig({});
  // By id, not by position. `agin_hash_new_...` sorts before `agin_hash_old_...`, so a row order read
  // off the ids is the reverse of the order this test means, and the first CI run asserted each row
  // against the other's expectation. A map makes the id the only thing that decides which row is which.
  const read = async () => {
    const res = await pgPool.query(
      `SELECT id, state, commission_percent, accepted_uid, contact_cleared_at, invitee_contact_hash
         FROM agency_invites WHERE id = ANY($1::text[])`,
      [[oldId, newerId]]
    );
    return new Map(res.rows.map((row) => [row.id, row]));
  };
  const before = await read();

  // The dry run first: it has to say there is work, and it has to change nothing.
  const dry = { dryRun: true, failed: 0 };
  await purgeInviteContactHashes({ query: (sql, params) => pgPool.query(sql, params), config, now: Date.now(), summary: dry });
  assert.ok(dry.inviteContactHashes.wouldClear >= 1, 'the dry run counts the digest it would null');
  assert.equal((await read()).get(newerId).invitee_contact_hash, hash, 'and nulls nothing');

  const summary = { dryRun: false, failed: 0 };
  await purgeInviteContactHashes({ query: (sql, params) => pgPool.query(sql, params), config, now: Date.now(), summary });
  assert.ok(summary.inviteContactHashes.cleared >= 1, 'the real pass nulls it');

  const after = await read();
  assert.equal(after.get(oldId).invitee_contact_hash, null, 'the digest of a contact erased six years ago is gone');
  assert.equal(after.get(newerId).invitee_contact_hash, hash, 'a digest inside the money window is kept');
  assert.equal(after.get(newerId).accepted_uid, acceptedUid, 'and the row is still the accepted offer the schema requires it to be');
  // The row is the record of what was offered: only the digest column moved.
  assert.equal(after.get(oldId).state, before.get(oldId).state);
  assert.equal(after.get(oldId).commission_percent, before.get(oldId).commission_percent);
  assert.deepEqual(after.get(oldId).contact_cleared_at, before.get(oldId).contact_cleared_at);

  // Idempotent. The count is not asserted globally here: the database is shared with the rest of the
  // suite, so what this pins is that a second pass leaves these rows exactly as the first one did.
  const second = { dryRun: false, failed: 0 };
  await purgeInviteContactHashes({ query: (sql, params) => pgPool.query(sql, params), config, now: Date.now(), summary: second });
  const again = await read();
  for (const id of [oldId, newerId]) {
    assert.deepEqual(again.get(id), after.get(id), 'a second pass changes nothing');
  }

  await pgPool.query(`DELETE FROM agency_invites WHERE id = ANY($1::text[])`, [[oldId, newerId]]);
});

test.after(async () => {
  if (pgPool) await pgPool.end().catch(() => {});
});
