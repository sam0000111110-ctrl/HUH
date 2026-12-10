// The durable half of content retention: a queue of work the deletion could not finish, and a
// run that finishes it.
//
// `cleanupContentForDeletedUser` writes a row here instead of guessing whenever it has to keep
// something: a chat a report is still reviewing, a media object that would not delete, or a whole
// account whose report set could not be read. This module drains that queue:
//
//   OPEN_REPORT     the chat of a stream that had an open report. Still open: leave it, it is
//                   evidence. Closed: delete its media and the messages, then the row.
//   MESSAGE_MEDIA   a message whose Storage object would not delete. Retry the objects, then the
//                   message, then the row.
//   ACCOUNT_CONTENT_RETRY
//                   an account whose cleanup stopped: the report set was unreadable, or a
//                   collection-group query failed and the documents it would have found were
//                   never reached. Run the cleanup again; it writes a fresh row if the reports
//                   are still unreadable or a query still fails.
//
// A row is only removed after the work it names is done, so a crash at any point leaves the work
// queued rather than lost. Every pass is idempotent.
import {
  PURGE_QUEUE_COLLECTION,
  PURGE_KIND_OPEN_REPORT,
  PURGE_KIND_MESSAGE_MEDIA,
  PURGE_KIND_ACCOUNT_RETRY,
  cleanupContentForDeletedUser,
  readOpenReportedStreams,
  removeObject
} from './contentRetention.js';

const PURGE_LOG_COLLECTION = 'content_purge_log';

/** How many sweeps a failed account-content cleanup may have before a human is asked. */
export const MAX_ACCOUNT_RETRY_ATTEMPTS = 8;

/**
 * One pass over the queue. Never throws.
 *
 * @returns {{ examined: number, purged: number, stillOpen: number,
 *             deferred: number, failed: number, errors: number, ok: boolean }}
 */
export async function runContentPurge({
  adminBridge,
  fetchImpl = globalThis.fetch,
  limit = 50,
  dryRun = false,
  // A seam for the tests to count cleanups. Production always passes nothing and gets the real one.
  // Whatever is passed has to return the same shape the real cleanup does - {deferredForUnknownReports,
  // errors} - because the deferral and failure branches below read exactly those two fields.
  cleanupFn = cleanupContentForDeletedUser
} = {}) {
  const summary = {
    examined: 0,
    purged: 0,
    stillOpen: 0,
    deferred: 0,
    failed: 0,
    errors: 0,
    // Always present, so a clean sweep reports 0 rather than leaving the field out of the run log.
    accounts: 0,
    // A deferral is counted here and never as an attempt: see the per-account path below.
    needsHuman: 0,
    // Every row parked this sweep, by path, so the log a person reads names them.
    needsHumanRows: [],
    ok: false
  };
  if (typeof adminBridge?.queryCollectionGroupPaths !== 'function') return summary;

  let paths = [];
  try {
    const query = await adminBridge.queryCollectionGroupPaths({
      collectionId: PURGE_QUEUE_COLLECTION,
      fieldPath: 'status',
      equalsValue: 'PENDING'
    });
    paths = (Array.isArray(query?.paths) ? query.paths : []).slice(0, Math.max(1, limit));
  } catch {
    summary.errors += 1;
    return summary;
  }
  if (paths.length === 0) {
    summary.ok = true;
    return summary;
  }

  // Read once per pass: the report state decides every entry, and one unreadable read must stop
  // the whole pass rather than let entries through.
  const reports = await readOpenReportedStreams({ adminBridge });
  const storage = { bucket: '', accessToken: null };

  const rows = [];
  for (const path of paths) {
    summary.examined += 1;
    let doc = null;
    try {
      doc = await adminBridge.getDocument({ path });
    } catch {
      summary.errors += 1;
      continue;
    }
    if (!doc || doc.exists === false) continue; // already finished
    const fields = doc.fields || {};
    rows.push({
      path,
      fields,
      kind: String(fields.kind || ''),
      attempts: Number(fields.attempts || 0) + 1
    });
  }

  // One cleanup per account per sweep. A deleted account can have a row per collection, and running
  // the whole cleanup once per row walked the same account's documents once per row. The rows still
  // move independently: a row that is purged is deleted, one that fails keeps its own count.
  const retryByUid = new Map();
  const otherRows = [];
  for (const row of rows) {
    if (row.kind !== PURGE_KIND_ACCOUNT_RETRY) {
      otherRows.push(row);
      continue;
    }
    const uid = String(row.fields.uid || '');
    if (!retryByUid.has(uid)) retryByUid.set(uid, []);
    retryByUid.get(uid).push(row);
  }

  for (const [uid, group] of retryByUid) {
    // A deferral is not an attempt at the account's cleanup. The read that failed is the report
    // state, which every row shares, so a report outage must not charge attempts to an account whose
    // cleanup never ran - that would park every row of every deleted account on a transient outage.
    if (!reports.ok) {
      summary.deferred += group.length;
      continue;
    }
    const live = [];
    for (const row of group) {
      const priorAttempts = Number(row.fields.attempts || 0);
      // A row that keeps failing would otherwise retry for ever. At this many attempts it stops
      // being retried and is marked for a human with the count and the last error it saw: a row that
      // disappears is worse than one that retries, and one that retries for ever is worse than both.
      if (priorAttempts >= MAX_ACCOUNT_RETRY_ATTEMPTS) {
        summary.needsHuman += 1;
        summary.needsHumanRows.push(row.path);
        // Deliberately not gated on dryRun: a dry run still records that a row is parked, because the
        // alternative is a dry run that looks clean while the real one stops purging. It changes a
        // status and deletes nothing.
        await markNeedsHuman({
          adminBridge,
          path: row.path,
          attempts: priorAttempts,
          lastError: String(row.fields.lastError || row.fields.error || '')
        });
      } else {
        live.push(row);
      }
    }
    if (live.length === 0) continue;
    try {
      summary.accounts += 1;
      const result = await cleanupFn({ adminBridge, fetchImpl, uid });
      if (result.deferredForUnknownReports > 0) {
        // The same rule as the reports gate: the cleanup did not finish, it was told to wait. Charging
        // that as an attempt parks a row after eight consecutive deferrals with the content still in
        // place and no cleanup ever completing - the outage bug, one account at a time.
        summary.deferred += live.length;
        continue;
      }
      if (result.errors > 0) {
        summary.failed += live.length;
        for (const row of live) {
          await markAttempt({ adminBridge, path: row.path, attempts: row.attempts, dryRun, lastError: `${result.errors} error(s) in the cleanup`, firstAttemptAt: row.fields.firstAttemptAt || new Date().toISOString() });
        }
        continue;
      }
      summary.purged += live.length;
      if (!dryRun) {
        for (const row of live) await adminBridge.deleteDocument({ path: row.path });
      }
    } catch (err) {
      summary.errors += 1;
      for (const row of live) {
        await markAttempt({ adminBridge, path: row.path, attempts: row.attempts, dryRun, lastError: err?.message || String(err), firstAttemptAt: row.fields.firstAttemptAt || new Date().toISOString() });
      }
    }
  }

  for (const { path, fields, kind, attempts } of otherRows) {
    if (kind !== PURGE_KIND_OPEN_REPORT && kind !== PURGE_KIND_MESSAGE_MEDIA) {
      // An unknown kind cannot be finished by this build. Leave it for a human rather than
      // deleting a row whose work was never done.
      summary.deferred += 1;
      continue;
    }

    if (!reports.ok) {
      // Same rule as the account rows: the read that failed is the report state, so the row was never
      // attempted. Counting it here parks an open report or a message's media on an outage.
      summary.deferred += 1;
      continue;
    }
    const streamId = String(fields.streamId || '');
    if (streamId && reports.streamIds.has(streamId)) {
      // The review is still open: the chat is evidence, not leftovers.
      summary.stillOpen += 1;
      await markAttempt({ adminBridge, path, attempts, dryRun, firstAttemptAt: fields.firstAttemptAt || new Date().toISOString() });
      continue;
    }

    const objectPaths = Array.isArray(fields.objectPaths)
      ? fields.objectPaths.map((p) => String(p || '')).filter(Boolean)
      : [];
    let mediaFailed = false;
    for (const objectPath of objectPaths) {
      if (dryRun) continue;
      if (!(await removeObject({ adminBridge, fetchImpl, storage, objectPath }))) mediaFailed = true;
    }
    if (mediaFailed) {
      summary.failed += 1;
      await markAttempt({ adminBridge, path, attempts, dryRun, firstAttemptAt: fields.firstAttemptAt || new Date().toISOString() });
      continue;
    }

    const messagePath = String(fields.messagePath || '');
    if (messagePath) {
      try {
        if (!dryRun) await adminBridge.deleteDocument({ path: messagePath });
      } catch {
        summary.failed += 1;
        await markAttempt({ adminBridge, path, attempts, dryRun, firstAttemptAt: fields.firstAttemptAt || new Date().toISOString() });
        continue;
      }
    }
    summary.purged += 1;
    if (!dryRun) {
      try {
        await adminBridge.deleteDocument({ path });
      } catch {
        summary.errors += 1;
      }
    }
  }

  summary.ok = summary.errors === 0;
  if (!dryRun && summary.examined > 0) await writeRunLog({ adminBridge, summary });
  if (summary.needsHuman > 0) {
    // An alert, not a counter nobody reads. A parked row means content that should have been purged
    // is still there, and nothing else in the system will say so: the sweep only queries PENDING.
    console.warn(
      `[content-purge] ${summary.needsHuman} row(s) need a human: ${summary.needsHumanRows.join(', ')}`
    );
  }
  return summary;
}

async function markAttempt({ adminBridge, path, attempts, dryRun, lastError = null, firstAttemptAt = null }) {
  if (dryRun || typeof adminBridge?.setDocument !== 'function') return;
  try {
    await adminBridge.setDocument({
      path,
      merge: true,
      fields: {
        attempts,
        // Kept from the row the first time an attempt is recorded, so a human reading the queue can see
        // how long this has been failing rather than only when it last tried.
        ...(firstAttemptAt ? { firstAttemptAt } : {}),
        lastAttemptAt: new Date().toISOString(),
        ...(lastError ? { lastError: String(lastError).slice(0, 500) } : {})
      }
    });
  } catch {
    // The row keeps its old attempt count; the work is still queued, which is what matters.
  }
}

/**
 * The row has used its attempts. Keep it, and say why it stopped: a human reading the queue needs the
 * count and the last error, and nothing should quietly delete work that never finished.
 */
async function markNeedsHuman({ adminBridge, path, attempts, lastError = '' }) {
  if (typeof adminBridge?.setDocument !== 'function') return;
  try {
    await adminBridge.setDocument({
      path,
      merge: true,
      fields: {
        status: 'NEEDS_HUMAN',
        attempts,
        lastAttemptAt: new Date().toISOString(),
        ...(lastError ? { lastError: String(lastError).slice(0, 500) } : {})
      }
    });
  } catch {
    // The row stays queued and keeps retrying, which is the old behaviour rather than a lost row.
  }
}

/** One row per pass that did something, so a purge can be read back later. */
async function writeRunLog({ adminBridge, summary }) {
  if (typeof adminBridge?.setDocument !== 'function') return;
  const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    await adminBridge.setDocument({
      path: `${PURGE_LOG_COLLECTION}/${id}`,
      merge: true,
      fields: { ...summary, createdAt: new Date().toISOString() }
    });
  } catch {
    // A missing log row must not fail the pass that did the work.
  }
}

/**
 * How many rows are parked for a human, and how long the oldest has been waiting.
 *
 * The sweep only queries PENDING, so a parked row is read by nothing else. This is the read that lets
 * the deployment say so. The count covers every parked row (the query returns paths only); the age is
 * read from at most `sampleLimit` of them, so with more parked rows than that the age is the oldest
 * of the rows read, and `ageReadRows` says how many that was.
 *
 * @returns {Promise<null | { count: number, oldestAgeMs: number | null, oldestPath: string | null, ageReadRows: number }>}
 *   null when the queue could not be read: unknown is not zero, and the caller keeps what it knew.
 */
export async function readParkedRowsState({ adminBridge, nowMs = Date.now(), sampleLimit = 50 } = {}) {
  if (typeof adminBridge?.queryCollectionGroupPaths !== 'function') return null;
  let paths = [];
  try {
    const query = await adminBridge.queryCollectionGroupPaths({
      collectionId: PURGE_QUEUE_COLLECTION,
      fieldPath: 'status',
      equalsValue: 'NEEDS_HUMAN'
    });
    paths = Array.isArray(query?.paths) ? query.paths : [];
  } catch {
    return null;
  }
  if (paths.length === 0) return { count: 0, oldestAgeMs: null, oldestPath: null, ageReadRows: 0 };
  let oldestMs = null;
  let oldestPath = null;
  let ageReadRows = 0;
  if (typeof adminBridge.getDocument === 'function') {
    for (const path of paths.slice(0, Math.max(1, sampleLimit))) {
      try {
        const doc = await adminBridge.getDocument({ path });
        if (!doc?.exists) continue;
        ageReadRows += 1;
        // The same fallback the listing uses: a row parked before firstAttemptAt existed is dated
        // by when it was queued.
        const since = Date.parse(String(doc.fields?.firstAttemptAt ?? doc.fields?.updatedAt ?? doc.fields?.lastAttemptAt ?? ''));
        if (Number.isFinite(since) && (oldestMs === null || since < oldestMs)) {
          oldestMs = since;
          oldestPath = path;
        }
      } catch {
        // One unreadable row leaves the age to the others; the count is already known.
      }
    }
  }
  return {
    count: paths.length,
    oldestAgeMs: oldestMs === null ? null : Math.max(0, nowMs - oldestMs),
    oldestPath,
    ageReadRows
  };
}

const PARKED_ROWS_LOG_EVERY_MS = 60 * 60 * 1000;

/**
 * Keeps the last answer to "how many rows are parked" for /health, and says so in the log while any
 * exist: on change and then hourly, not on every pass. Zero parked rows adds nothing anywhere.
 * /health reads the held answer, never Firestore, so a load balancer polling it is not a query per poll.
 */
export function createParkedRowsMonitor({ adminBridge, log = (line) => console.error(line) } = {}) {
  let state = null;
  let loggedAt = 0;
  let loggedCount = 0;
  return {
    /** Reads the queue once. An unreadable queue is unknown, not zero, so the last answer stands. */
    async refresh({ nowMs = Date.now() } = {}) {
      const read = await readParkedRowsState({ adminBridge, nowMs });
      if (!read) return state;
      state = { ...read, checkedAt: new Date(nowMs).toISOString() };
      if (read.count === 0) {
        loggedAt = 0;
        loggedCount = 0;
        return state;
      }
      if (read.count !== loggedCount || nowMs - loggedAt >= PARKED_ROWS_LOG_EVERY_MS) {
        loggedAt = nowMs;
        loggedCount = read.count;
        const age = read.oldestAgeMs === null ? 'unknown' : `${Math.floor(read.oldestAgeMs / 3600000)}h`;
        log(
          `[ayer-calls-backend] ALERT content purge: ${read.count} row(s) parked for a human, oldest ${age}`
          + ` (age read from ${read.ageReadRows} row(s)). Content that should have been deleted is still there.`
          + ' Read them at GET /api/admin/content-purge/needs-human; put one back with POST .../needs-human/{id}/requeue.'
        );
      }
      return state;
    },
    /** The /health field: empty while nothing is parked, so a healthy payload is unchanged. */
    healthFields() {
      if (!state || state.count <= 0) return {};
      return {
        contentPurgeNeedsHuman: {
          count: state.count,
          oldestAgeMs: state.oldestAgeMs,
          ageReadRows: state.ageReadRows,
          checkedAt: state.checkedAt
        }
      };
    }
  };
}
