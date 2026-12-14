// Retention enforcement: the job that makes the retention periods on the published pages true.
//
// Two things are purged, and only these:
//
//   * money records older than the money window, counted from the last transaction. The window is
//     5 years by default: it covers the card chargeback window and the audit cover an accounting
//     review asks for, and it is set in exactly one place (`RETENTION_DEFAULTS` below, overridable
//     by RETENTION_MONEY_YEARS).
//   * a soft-deleted account row once its grace period has passed AND nothing of it is left in a
//     window, so the row cannot disappear while a record that references it still has to exist.
//   * call records (`call_completions`, `call_sessions`) 12 months after the call, so abuse can
//     still be investigated and a billing dispute answered long after the fact, without keeping a
//     permanent call history.
//   * raw stream rows (`broadcast_sessions`) 12 months after the stream. The aggregates ranks are
//     computed from (`broadcaster_stats`: total hours, total views) are never touched, and neither
//     are the spend totals in the ledger.
//   * moderation evidence (`moderation_samples`) 180 days after it was captured, and longer while a
//     report that references it is still open. An unreadable report set keeps all of it.
//   * a payout record (`payout_requests`) 12 months after it was decided. The window is the owner's
//     answer for how long a payout record is kept, and the published retention table says one year.
//     Only a final state is deleted: a request still in review or approved is an open obligation and
//     stays, whatever the clock says.
//   * the phone number or email address on a decided agency invite, 30 days after the decision, and
//     the digest that replaced it once the row is past the money window. The row itself is never
//     deleted: it is the record of what was offered, at what rate, and what became of it.
//
// Safety rules, in the same spirit as the content purge:
//
//   1. Dry run is the default. A pass that would delete only logs what it would delete, with
//      counts and hashed ids, and deletes nothing until RETENTION_PURGE_DRY_RUN is set to false.
//   2. Never delete a record an open hold, payout or report references. If any of those checks
//      cannot be answered, the account is kept and the next pass retries it.
//   3. Batches are bounded and ordered oldest first, so a long backfill never locks a table and a
//      pass that fails part way leaves the rest for the next one.
//   4. Every pass writes one log row. Every deletion writes one row per table into
//      retention_purge_deletions before the rows go (migration 011), so what was removed survives.
import { createHash } from 'node:crypto';

/**
 * One place for the windows. Change a number here and nowhere else.
 *
 * moneyRetentionYears: how long a money record is kept after the account's last transaction.
 *   5 years covers the card chargeback window and the audit cover an accounting review needs.
 * softDeletedUserGraceDays: how long a soft-deleted users row is kept after the deletion, once
 *   nothing of the account is left inside a window.
 * callRecordMonths: how long a finished call's record is kept after the call, counted from when the
 *   call row was last written. 12 months covers an abuse investigation and a billing dispute.
 * streamRecordMonths: how long the raw row of a finished stream is kept. The aggregates that ranks
 *   depend on live in broadcaster_stats and are kept.
 * moderationEvidenceDays: how long a moderation sample (the evidence itself) is kept after capture,
 *   extended while a report that references it is open.
 * payoutRecordMonths: how long the record of a withdrawal is kept after it was decided - paid,
 *   rejected or cancelled. 12 months is the owner's answer, and it is what the published retention
 *   table states, so the two cannot drift apart without one of them being edited.
 */
export const RETENTION_DEFAULTS = {
  moneyRetentionYears: 5,
  softDeletedUserGraceDays: 30,
  callRecordMonths: 12,
  streamRecordMonths: 12,
  moderationEvidenceDays: 180,
  payoutRecordMonths: 12,
  // How long an invite keeps the phone or email somebody typed about another person after the offer
  // is decided. An undecided invite expires at 14 days and the window runs from there. The digest
  // that replacing the contact leaves behind has its own period, and it is not a second number here:
  // it is the money window below (moneyRetentionYears), because the only thing a digest is still for
  // is a dispute about the commission the offer led to.
  agencyInviteContactDays: 30,
  batchSize: 200,
  dryRun: true,
  enabled: false,
  // A deletion that fails for a permanent reason (a foreign key, a constraint, a row that cannot be
  // detached) used to retry on every pass for ever with nothing said. Five passes is a transient
  // problem, not a permanent one; after that the account is parked and reported.
  maxDeletionAttempts: 5
};

const DAY_MS = 24 * 60 * 60 * 1000;
const YEAR_DAYS = 365.25;

export function resolveRetentionConfig(env = {}) {
  const num = (value, fallback) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  };
  const bool = (value, fallback) => {
    const raw = String(value ?? '').trim().toLowerCase();
    if (raw === '') return fallback;
    return raw === 'true' || raw === '1' || raw === 'yes' || raw === 'on';
  };
  return {
    enabled: bool(env.RETENTION_PURGE_ENABLED, RETENTION_DEFAULTS.enabled),
    dryRun: bool(env.RETENTION_PURGE_DRY_RUN, RETENTION_DEFAULTS.dryRun),
    moneyRetentionYears: num(env.RETENTION_MONEY_YEARS, RETENTION_DEFAULTS.moneyRetentionYears),
    softDeletedUserGraceDays: num(env.RETENTION_SOFT_DELETED_GRACE_DAYS, RETENTION_DEFAULTS.softDeletedUserGraceDays),
    callRecordMonths: num(env.RETENTION_CALL_RECORD_MONTHS, RETENTION_DEFAULTS.callRecordMonths),
    streamRecordMonths: num(env.RETENTION_STREAM_RECORD_MONTHS, RETENTION_DEFAULTS.streamRecordMonths),
    moderationEvidenceDays: num(env.RETENTION_MODERATION_EVIDENCE_DAYS, RETENTION_DEFAULTS.moderationEvidenceDays),
    payoutRecordMonths: num(env.RETENTION_PAYOUT_RECORD_MONTHS, RETENTION_DEFAULTS.payoutRecordMonths),
    agencyInviteContactDays: num(env.RETENTION_AGENCY_INVITE_CONTACT_DAYS, RETENTION_DEFAULTS.agencyInviteContactDays),
    batchSize: Math.min(1000, Math.max(1, Math.floor(num(env.RETENTION_BATCH_SIZE, RETENTION_DEFAULTS.batchSize)))),
    // How many passes may fail on the same account before it is parked for a person to look at.
    maxDeletionAttempts: Math.min(
      100,
      Math.max(1, Math.floor(num(env.RETENTION_MAX_DELETION_ATTEMPTS, RETENTION_DEFAULTS.maxDeletionAttempts)))
    )
  };
}

/** Ids go into logs hashed: a retention log does not need to name the people it covered. */
export function hashId(value) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 12);
}

/**
 * The key that keeps a retained payout row attributable to one account without naming it.
 *
 * A full-length digest, not the 12-character log id: two accounts must not collide here, and the
 * rows of one account must still group together for reconciliation after the account is gone. It is
 * keyed by a fixed domain string rather than by a secret, and that is enough because the input is a
 * Firebase uid - a random identifier, not a phone number or an email - so the digest cannot be
 * looked up in any table of people.
 */
export function payoutUidFingerprint(uid) {
  return createHash('sha256').update(`payout_uid:${String(uid)}`).digest('hex');
}

/**
 * A deletion that failed. Counts the attempt and, past the configured limit, parks the account so
 * it stops being retried every night without anyone knowing.
 *
 * Written outside the transaction on purpose: the failure is exactly what rolled it back, so a row
 * written inside would roll back too. A failure to record the failure must not throw out of the
 * purge, which never throws.
 */
async function recordDeletionFailure({ query, uid, error, config, summary }) {
  const message = String(error?.message || error || 'unknown').slice(0, 500);
  const limit = Number(config?.maxDeletionAttempts) > 0 ? Number(config.maxDeletionAttempts) : 5;
  try {
    const res = await query(
      `UPDATE users
          SET retention_attempts = retention_attempts + 1,
              retention_last_error = $2,
              retention_permanent_failure_at = CASE
                WHEN retention_permanent_failure_at IS NOT NULL THEN retention_permanent_failure_at
                WHEN retention_attempts + 1 >= $3 THEN NOW()
                ELSE NULL
              END
        WHERE uid = $1 AND deleted_at IS NOT NULL
        RETURNING retention_attempts, retention_permanent_failure_at IS NOT NULL AS parked`,
      [uid, message, limit]
    );
    const row = res?.rows?.[0];
    if (!row) return;
    if (row.parked) {
      summary.parked += 1;
      if (summary.parkedAccounts.length < 20) {
        summary.parkedAccounts.push({ id: hashId(uid), attempts: Number(row.retention_attempts || 0), error: message });
      }
    }
  } catch {
    // The attempt could not be recorded. The account stays in the next batch, which is where it was.
  }
}

/**
 * One pass. Never throws.
 *
 * @param {object} options
 * @param {(sql: string, params?: any[]) => Promise<{rows: any[]}>} options.query
 * @param {(fn: (tx: {query: Function}) => Promise<any>) => Promise<any>} options.withTransaction
 * @returns {Promise<{examined:number,purged:number,kept:number,failed:number,dryRun:boolean,
 *                    moneyCutoff:string,graceCutoff:string,ok:boolean}>}
 */
export async function runRetentionPurge({ query, withTransaction, config, now = Date.now() } = {}) {
  const resolved = config || resolveRetentionConfig({});
  const moneyCutoff = new Date(now - resolved.moneyRetentionYears * YEAR_DAYS * DAY_MS);
  const graceCutoff = new Date(now - resolved.softDeletedUserGraceDays * DAY_MS);
  const summary = {
    examined: 0,
    purged: 0,
    kept: 0,
    failed: 0,
    dryRun: resolved.dryRun !== false,
    /** What a real pass would remove, ids hashed, capped so one log row stays small. */
    wouldDelete: [],
    moneyCutoff: moneyCutoff.toISOString(),
    graceCutoff: graceCutoff.toISOString(),
    /** The record windows, one entry per table, filled by the second half of the pass. */
    records: {},
    /** Payout rows detached from a deleted account, and kept as financial records. */
    anonymisedPayouts: 0,
    /** Accounts that will never be deletable and have been parked for a person to look at. */
    parked: 0,
    parkedAccounts: [],
    ok: false
  };
  if (typeof query !== 'function') return summary;

  let candidates = [];
  try {
    const res = await query(
      `SELECT uid FROM users
        WHERE deleted_at IS NOT NULL AND deleted_at < $1
          -- An account parked after RETENTION_MAX_DELETION_ATTEMPTS failures is not retried: it
          -- needs a person, and retrying it every night said nothing to anyone.
          AND retention_permanent_failure_at IS NULL
        ORDER BY deleted_at ASC
        LIMIT $2`,
      [graceCutoff.getTime(), resolved.batchSize]
    );
    candidates = (res?.rows || []).map((row) => String(row.uid || '')).filter(Boolean);
  } catch {
    summary.ok = false;
    return summary;
  }

  for (const uid of candidates) {
    summary.examined += 1;
    let blocked = false;
    let unverifiable = false;
    try {
      blocked = await hasOpenObligation({ query, uid });
      if (!blocked) {
        // Money still inside the window keeps the account row alive: the records reference it.
        const inside = await query(
          `SELECT 1 FROM ledger_entries WHERE uid = $1 AND created_at > $2 LIMIT 1`,
          [uid, moneyCutoff.toISOString()]
        );
        const iapInside = await query(
          `SELECT 1 FROM iap_transactions WHERE uid = $1 AND verified_at > $2 LIMIT 1`,
          [uid, moneyCutoff.toISOString()]
        );
        blocked = (inside?.rows?.length || 0) > 0 || (iapInside?.rows?.length || 0) > 0;
      }
    } catch {
      // A check we could not answer is not a check that passed.
      unverifiable = true;
    }
    if (blocked || unverifiable) {
      summary.kept += 1;
      continue;
    }

    if (summary.dryRun) {
      // Say exactly what a real pass would delete, without deleting anything.
      try {
        const counts = await countWouldDelete({ query, uid, moneyCutoff });
        summary.purged += 1;
        if (summary.wouldDelete.length < 20) summary.wouldDelete.push({ id: hashId(uid), ...counts });
      } catch {
        summary.failed += 1;
      }
      continue;
    }

    let detachedCount = 0;
    try {
      if (typeof withTransaction !== 'function') throw new Error('a transaction runner is required to delete');
      await withTransaction(async (tx) => {
        // The append-only trigger on ledger_entries allows DELETE only inside a session that set
        // this flag, and the flag dies with the transaction (migration 011).
        await tx.query(`SET LOCAL huh.retention_purge = 'on'`);
        const ledgerDeleted = await tx.query(
          `DELETE FROM ledger_entries WHERE uid = $1 AND created_at <= $2`,
          [uid, moneyCutoff.toISOString()]
        );
        const iapDeleted = await tx.query(
          `DELETE FROM iap_transactions WHERE uid = $1 AND verified_at <= $2`,
          [uid, moneyCutoff.toISOString()]
        );
        await tx.query(`DELETE FROM ledger_holds WHERE uid = $1 AND status <> 'ACTIVE'`, [uid]);
        await tx.query(`DELETE FROM wallet_accounts WHERE uid = $1`, [uid]);
        // The payout rows stay: they are the record that money left the platform. What goes is the
        // person - the row is detached from the account and keeps a keyed fingerprint so its rows
        // still group together for reconciliation. Deleting them instead, or letting the foreign key
        // refuse the delete (which is what ON DELETE RESTRICT did), both lose something: the first
        // loses the record, the second loses the deletion.
        const detached = await tx.query(
          `UPDATE payout_requests
              SET uid = NULL,
                  uid_fingerprint = COALESCE(uid_fingerprint, $2),
                  anonymised_at = NOW()
            WHERE uid = $1`,
          [uid, payoutUidFingerprint(uid)]
        );
        detachedCount = Number(detached?.rowCount || 0);
        await tx.query(`DELETE FROM users WHERE uid = $1 AND deleted_at IS NOT NULL`, [uid]);
        await tx.query(
          `INSERT INTO retention_purge_deletions (uid, table_name, row_count, money_cutoff)
           VALUES ($1,'ledger_entries',$2,$3), ($1,'iap_transactions',$4,$3)`,
          [uid, ledgerDeleted?.rowCount || 0, moneyCutoff.toISOString(), iapDeleted?.rowCount || 0]
        );
        if (detachedCount > 0) {
          await tx.query(
            `INSERT INTO retention_purge_deletions (uid, table_name, row_count, money_cutoff, window_name)
             VALUES (NULL, 'payout_requests', $1, $2, 'detachedFromDeletedAccount')`,
            [detachedCount, moneyCutoff.toISOString()]
          );
        }
      });
      summary.purged += 1;
      summary.anonymisedPayouts += detachedCount;
    } catch (err) {
      // The transaction rolled back, so this account is untouched. It used to stay in the next batch
      // for ever, which is how an account with a payout row failed every night in silence: the
      // foreign key refused the delete and nothing counted or said so. Now the attempt is recorded
      // and an account that cannot succeed is parked and reported.
      summary.failed += 1;
      await recordDeletionFailure({ query, uid, error: err, config: resolved, summary });
    }
  }

  // The record windows are independent of account deletion: they run on their own rows, not on a
  // soft-deleted account, so they run after the account pass and cannot be skipped by it failing.
  try {
    await purgeRecordWindows({ query, withTransaction, config: resolved, now, summary });
  } catch {
    summary.failed += 1;
  }

  // The contact on an agency invite is somebody else's personal data, and it is only needed while
  // the offer can still be answered. This runs with the other windows rather than on a schedule of
  // its own, and it is a separate pass because it is not an account deletion and not a record.
  try {
    await purgeInviteContacts({ query, config: resolved, now, summary });
  } catch {
    summary.failed += 1;
  }

  // The digest the erased contact left behind has a period too, and it is its own pass so that a
  // failure in the contact window cannot leave the digests in place for another day.
  try {
    await purgeInviteContactHashes({ query, config: resolved, now, summary });
  } catch {
    summary.failed += 1;
  }

  summary.ok = summary.failed === 0;
  await writeRunLog({ query, summary, dryRun: summary.dryRun });
  return summary;
}

/**
 * Erase the contact on an agency invite once the offer has been answered and the window has passed.
 *
 * An undecided invite past its expiry is expired first: expiry is a decision the row records, and the
 * window runs from the decision, so an offer nobody answered does not keep a stranger's contact for
 * ever. A decided row keeps its state, its rate and a digest of the contact, so what happened to the
 * offer survives and the phone number does not. A dry run counts and changes nothing.
 */
async function purgeInviteContacts({ query, config, now, summary }) {
  const cutoff = new Date(now - config.agencyInviteContactDays * DAY_MS);
  summary.inviteContacts = { cleared: 0, wouldClear: 0, windowDays: config.agencyInviteContactDays };
  if (summary.dryRun) {
    const would = await query(
      `SELECT count(*)::int AS n FROM agency_invites
        WHERE contact_cleared_at IS NULL
          AND (state <> 'PENDING' OR expires_at <= NOW())
          AND COALESCE(decided_at, expires_at) <= $1`,
      [cutoff.toISOString()]
    );
    summary.inviteContacts.wouldClear = Number(would?.rows?.[0]?.n || 0);
    return;
  }
  await query(
    `UPDATE agency_invites SET state = 'EXPIRED', decided_at = NOW()
      WHERE state = 'PENDING' AND expires_at <= NOW()`
  );
  const cleared = await query(
    `UPDATE agency_invites
        SET invitee_contact_hash = encode(sha256(convert_to(
              CASE WHEN invitee_phone <> '' THEN 'phone:' || invitee_phone
                   ELSE 'email:' || lower(invitee_email) END, 'UTF8')), 'hex'),
            invitee_phone = '',
            invitee_email = '',
            contact_cleared_at = NOW()
      WHERE state <> 'PENDING'
        AND contact_cleared_at IS NULL
        AND decided_at <= $1`,
    [cutoff.toISOString()]
  );
  summary.inviteContacts.cleared = Number(cleared?.rowCount || 0);
}

/**
 * Null the digest of an erased invite contact once the row is too old to be of any accounting value.
 *
 * Migration 052 replaced the contact with a SHA-256 digest so that a later dispute about which person
 * an offer went to could still be answered. It set no period for the digest, which left a hash of
 * somebody's phone number on the row for ever - and a phone number's space is small enough to walk,
 * so a digest of one is still data about a person who never used the app.
 *
 * The period is the money window (`moneyRetentionYears`, 5 years), counted from the moment the
 * contact itself was erased. It is deliberately that number and not a second one: the only thing the
 * digest is still for is a dispute about the commission an offer led to, which is a money question,
 * and this file already answers how long a money record is kept. A separate figure here would be a
 * second answer to the same question and the two could drift apart. Nothing else on the row moves:
 * the state, the rate and the dates are the record of what was offered and what became of it, and
 * they are what the inviter's list reads.
 *
 * Additive and idempotent: it only ever moves `invitee_contact_hash` from a value to NULL, only on
 * rows whose contact was already erased and whose erasure is older than the window, so a second pass
 * matches nothing and no other column is touched. A dry run counts and changes nothing.
 *
 * Exported so the two statements can be run against a real database without running the whole pass:
 * `postgres-money` runs the suite against PostgreSQL, and a window whose SQL only ever ran against a
 * stand-in is a window nobody has seen the database enforce.
 */
export async function purgeInviteContactHashes({ query, config, now, summary }) {
  const windowDays = config.moneyRetentionYears * YEAR_DAYS;
  const cutoff = new Date(now - windowDays * DAY_MS);
  summary.inviteContactHashes = { cleared: 0, wouldClear: 0, windowDays: Math.round(windowDays) };
  if (summary.dryRun) {
    const would = await query(
      `SELECT count(*)::int AS n FROM agency_invites
        WHERE invitee_contact_hash IS NOT NULL
          AND contact_cleared_at IS NOT NULL
          AND contact_cleared_at <= $1`,
      [cutoff.toISOString()]
    );
    summary.inviteContactHashes.wouldClear = Number(would?.rows?.[0]?.n || 0);
    return;
  }
  const cleared = await query(
    `UPDATE agency_invites
        SET invitee_contact_hash = NULL
      WHERE invitee_contact_hash IS NOT NULL
        AND contact_cleared_at IS NOT NULL
        AND contact_cleared_at <= $1`,
    [cutoff.toISOString()]
  );
  summary.inviteContactHashes.cleared = Number(cleared?.rowCount || 0);
}

/** A calendar-month cutoff: 12 months before `now` is the same day last year, not 365 days back. */
export function monthsBefore(ms, months) {
  const date = new Date(ms);
  date.setUTCMonth(date.getUTCMonth() - months);
  return date;
}

/**
 * The record windows. Each one deletes at most `batchSize` rows, oldest first, and only after
 * writing the row count it removed. Dry run counts and stops.
 */
async function purgeRecordWindows({ query, withTransaction, config, now, summary }) {
  const dryRun = config.dryRun !== false;
  const batch = config.batchSize;

  // 1. Call records: the completion row and the session metadata, 12 months after the call.
  const callCutoff = monthsBefore(now, config.callRecordMonths);
  await purgeRecordWindow({
    query,
    withTransaction,
    dryRun,
    batch,
    summary,
    name: 'callCompletions',
    table: 'call_completions',
    keyColumn: 'call_id',
    timeColumn: 'created_at',
    cutoff: callCutoff,
    cutoffParam: callCutoff.toISOString(),
    extraWhere: ''
  });
  await purgeRecordWindow({
    query,
    withTransaction,
    dryRun,
    batch,
    summary,
    name: 'callSessions',
    table: 'call_sessions',
    keyColumn: 'call_id',
    timeColumn: 'updated_at',
    cutoff: callCutoff,
    cutoffParam: callCutoff.toISOString(),
    extraWhere: ''
  });

  // 2. Stream raw rows: the finished broadcast's own row only. broadcaster_stats (total hours,
  //    total views) and the ledger's spend totals are aggregates and are never deleted here.
  const streamCutoff = monthsBefore(now, config.streamRecordMonths);
  await purgeRecordWindow({
    query,
    withTransaction,
    dryRun,
    batch,
    summary,
    name: 'broadcastSessions',
    table: 'broadcast_sessions',
    keyColumn: 'id',
    timeColumn: 'ended_at_ms',
    cutoff: streamCutoff,
    cutoffParam: streamCutoff.getTime(),
    extraWhere: ''
  });

  // 3. Moderation evidence, report-safe.
  await purgeModerationEvidence({ query, withTransaction, config, now, dryRun, batch, summary });

  // 4. Payout records: one year after the decision, and only a decision. The time column is the
  //    decision's, not the request's, so a request filed in January and paid in March is kept until
  //    the following March - the shorter reading would delete a record the published window still
  //    covers. A row that is still PENDING_REVIEW or APPROVED is an open obligation and is excluded
  //    by the status filter rather than by the clock.
  const payoutCutoff = monthsBefore(now, config.payoutRecordMonths);
  await purgeRecordWindow({
    query,
    withTransaction,
    dryRun,
    batch,
    summary,
    name: 'payoutRequests',
    table: 'payout_requests',
    keyColumn: 'id',
    timeColumn: 'COALESCE(reviewed_at, cancelled_at, created_at)',
    cutoff: payoutCutoff,
    cutoffParam: payoutCutoff.toISOString(),
    extraWhere: " AND status IN ('PAID', 'REJECTED', 'CANCELLED')"
  });
}

async function purgeRecordWindow({ query, withTransaction, dryRun, batch, summary, name, table, keyColumn, timeColumn, cutoff, cutoffParam, extraWhere }) {
  const where = `WHERE ${timeColumn} <= $1${extraWhere}`;
  const entry = { table, cutoff: cutoff.toISOString(), deleted: 0, wouldDelete: 0, ok: false };
  summary.records[name] = entry;
  try {
    if (dryRun) {
      const counted = await query(`SELECT count(*)::int AS n FROM ${table} ${where}`, [cutoffParam]);
      entry.wouldDelete = Number(counted?.rows?.[0]?.n || 0);
      const sample = await query(
        `SELECT ${keyColumn} AS k FROM ${table} ${where} ORDER BY ${timeColumn} ASC LIMIT $2`,
        [cutoffParam, Math.min(20, batch)]
      );
      entry.wouldDeleteIds = (sample?.rows || []).map((row) => hashId(row.k)).slice(0, 20);
      entry.ok = true;
      return;
    }
    if (typeof withTransaction !== 'function') throw new Error('a transaction runner is required to delete');
    await withTransaction(async (tx) => {
      const deleted = await tx.query(
        `DELETE FROM ${table} WHERE ${keyColumn} IN (
           SELECT ${keyColumn} FROM ${table} ${where} ORDER BY ${timeColumn} ASC LIMIT $2)`,
        [cutoffParam, batch]
      );
      const count = deleted?.rowCount || 0;
      if (count > 0) {
        await tx.query(
          `INSERT INTO retention_purge_deletions (uid, table_name, row_count, money_cutoff, window_name)
           VALUES (NULL, $1, $2, $3, $4)`,
          [table, count, cutoff.toISOString(), name]
        );
      }
      entry.deleted = count;
    });
    entry.ok = true;
  } catch {
    // Nothing was committed for this table; the rows stay and the next pass retries them.
    entry.ok = false;
    summary.failed += 1;
  }
}

/**
 * Moderation evidence: 180 days after capture, and longer while a report that references it is open.
 *
 * The open-report set is read first, and a set we could not read means nothing is deleted at all:
 * an unreadable report set is not an empty one. The NOT EXISTS guard below repeats the same rule
 * inside the DELETE, so a report opened between the read and the delete still keeps its evidence.
 */
async function purgeModerationEvidence({ query, withTransaction, config, now, dryRun, batch, summary }) {
  const cutoff = new Date(now - config.moderationEvidenceDays * DAY_MS);
  const entry = { table: 'moderation_samples', cutoff: cutoff.toISOString(), deleted: 0, wouldDelete: 0, ok: false };
  summary.records.moderationEvidence = entry;

  try {
    await query(`SELECT DISTINCT stream_id, target_user_id FROM moderation_reports WHERE status = 'PENDING_REVIEW'`);
  } catch {
    // Fail safe: keep every sample and try again next pass.
    entry.skipped = 'open-reports-unreadable';
    entry.ok = false;
    return;
  }

  const guard = `AND NOT EXISTS (
      SELECT 1 FROM moderation_reports r
       WHERE r.status = 'PENDING_REVIEW'
         AND (r.stream_id = moderation_samples.stream_id OR r.target_user_id = moderation_samples.user_uid))`;
  const where = `WHERE created_at <= $1 ${guard}`;
  try {
    if (dryRun) {
      const counted = await query(`SELECT count(*)::int AS n FROM moderation_samples ${where}`, [cutoff.toISOString()]);
      entry.wouldDelete = Number(counted?.rows?.[0]?.n || 0);
      const sample = await query(
        `SELECT id AS k FROM moderation_samples ${where} ORDER BY created_at ASC LIMIT $2`,
        [cutoff.toISOString(), Math.min(20, batch)]
      );
      entry.wouldDeleteIds = (sample?.rows || []).map((row) => hashId(row.k)).slice(0, 20);
      entry.ok = true;
      return;
    }
    if (typeof withTransaction !== 'function') throw new Error('a transaction runner is required to delete');
    await withTransaction(async (tx) => {
      const deleted = await tx.query(
        `DELETE FROM moderation_samples WHERE id IN (
           SELECT id FROM moderation_samples ${where} ORDER BY created_at ASC LIMIT $2)`,
        [cutoff.toISOString(), batch]
      );
      const count = deleted?.rowCount || 0;
      if (count > 0) {
        await tx.query(
          `INSERT INTO retention_purge_deletions (uid, table_name, row_count, money_cutoff, window_name)
           VALUES (NULL, 'moderation_samples', $1, $2, $3)`,
          [count, cutoff.toISOString(), 'moderationEvidence']
        );
      }
      entry.deleted = count;
    });
    entry.ok = true;
  } catch {
    entry.ok = false;
    summary.failed += 1;
  }
}

async function hasOpenObligation({ query, uid }) {
  const checks = [
    `SELECT 1 FROM ledger_holds WHERE uid = $1 AND status = 'ACTIVE' LIMIT 1`,
    `SELECT 1 FROM payout_requests WHERE uid = $1 AND status IN ('PENDING_REVIEW','APPROVED') LIMIT 1`,
    `SELECT 1 FROM moderation_reports WHERE (reporter_uid = $1 OR target_user_id = $1) AND status = 'PENDING_REVIEW' LIMIT 1`
  ];
  for (const sql of checks) {
    const res = await query(sql, [uid]);
    if ((res?.rows?.length || 0) > 0) return true;
  }
  return false;
}

async function countWouldDelete({ query, uid, moneyCutoff }) {
  const ledger = await query(
    `SELECT count(*)::int AS n FROM ledger_entries WHERE uid = $1 AND created_at <= $2`,
    [uid, moneyCutoff.toISOString()]
  );
  const iap = await query(
    `SELECT count(*)::int AS n FROM iap_transactions WHERE uid = $1 AND verified_at <= $2`,
    [uid, moneyCutoff.toISOString()]
  );
  // A real pass detaches these rather than deleting them, and the dry run says so before it happens:
  // this is the row count that used to make the delete impossible.
  const payouts = await query(
    `SELECT count(*)::int AS n FROM payout_requests WHERE uid = $1`,
    [uid]
  );
  return {
    ledgerEntries: Number(ledger?.rows?.[0]?.n || 0),
    iapTransactions: Number(iap?.rows?.[0]?.n || 0),
    payoutRowsDetached: Number(payouts?.rows?.[0]?.n || 0)
  };
}

/** One row per pass, in the same audit table the rest of the backend writes to. */
async function writeRunLog({ query, summary, dryRun }) {
  if (typeof query !== 'function') return;
  const details = {
    examined: summary.examined,
    purged: summary.purged,
    kept: summary.kept,
    failed: summary.failed,
    anonymisedPayouts: summary.anonymisedPayouts,
    parked: summary.parked,
    parkedAccounts: summary.parkedAccounts,
    dryRun,
    moneyCutoff: summary.moneyCutoff,
    graceCutoff: summary.graceCutoff,
    records: summary.records,
    // The two invite windows run outside `records` because they are not record deletions. Both are
    // carried here so a dry-run pass says what it would clear: a window whose count is only in the
    // return value is a window nobody can read before turning the job on.
    inviteContacts: summary.inviteContacts,
    inviteContactHashes: summary.inviteContactHashes
  };
  try {
    await query(
      `INSERT INTO audit_logs (actor_uid, action, target_id, details)
       VALUES ('system', $1, '-', $2::jsonb)`,
      [dryRun ? 'RETENTION_PURGE_DRY_RUN' : 'RETENTION_PURGE_RUN', JSON.stringify(details)]
    );
  } catch {
    // A missing log row must not fail a pass that did the work.
  }
}
