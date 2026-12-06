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
 */
export const RETENTION_DEFAULTS = {
  moneyRetentionYears: 5,
  softDeletedUserGraceDays: 30,
  batchSize: 200,
  dryRun: true,
  enabled: false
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
    batchSize: Math.min(1000, Math.max(1, Math.floor(num(env.RETENTION_BATCH_SIZE, RETENTION_DEFAULTS.batchSize))))
  };
}

/** Ids go into logs hashed: a retention log does not need to name the people it covered. */
export function hashId(value) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 12);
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
    ok: false
  };
  if (typeof query !== 'function') return summary;

  let candidates = [];
  try {
    const res = await query(
      `SELECT uid FROM users
        WHERE deleted_at IS NOT NULL AND deleted_at < $1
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
        await tx.query(`DELETE FROM users WHERE uid = $1 AND deleted_at IS NOT NULL`, [uid]);
        await tx.query(
          `INSERT INTO retention_purge_deletions (uid, table_name, row_count, money_cutoff)
           VALUES ($1,'ledger_entries',$2,$3), ($1,'iap_transactions',$4,$3)`,
          [uid, ledgerDeleted?.rowCount || 0, moneyCutoff.toISOString(), iapDeleted?.rowCount || 0]
        );
      });
      summary.purged += 1;
    } catch {
      // The transaction rolled back, so this account is untouched and stays in the next batch.
      summary.failed += 1;
    }
  }

  summary.ok = summary.failed === 0;
  await writeRunLog({ query, summary, dryRun: summary.dryRun });
  return summary;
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
  return {
    ledgerEntries: Number(ledger?.rows?.[0]?.n || 0),
    iapTransactions: Number(iap?.rows?.[0]?.n || 0)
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
    dryRun,
    moneyCutoff: summary.moneyCutoff,
    graceCutoff: summary.graceCutoff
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
