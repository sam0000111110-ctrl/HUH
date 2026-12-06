// One pass that takes `email` and `dob` off the readable `users/{uid}` profile document.
//
// The app stopped writing those two fields to `users/{uid}`: it writes them to
// `users/{uid}/private_settings/identity`, which only the owner and an admin may read. But every
// account that has not signed in since that change still carries both fields on a document that any
// signed-in user can read while `profileVisibility` is not PRIVATE_HIDDEN. This pass removes them.
//
// It is dry-run by default and prints what it would change. Removing a field is not reversible from
// the app, so the script that calls this must be asked twice: once to look, once to apply.
//
// What it does not touch: the identity subdocument, `age_verifications/{uid}`, or any other field on
// the profile. Only the two named fields, only when present.

export const IDENTITY_SCRUB_FIELDS = Object.freeze(['email', 'dob']);
export const IDENTITY_SCRUB_COLLECTION = 'users';

/** Documents of `users` that still carry either field. Reads only those two fields. */
export async function findProfilesToScrub({
  adminBridge,
  pageSize = 300,
  maxPages = 200,
  limit = null
} = {}) {
  const summary = { ok: false, scanned: 0, pages: 0, targets: [], errors: 0, reason: '' };
  if (typeof adminBridge?.listDocuments !== 'function') {
    summary.reason = 'NO_BRIDGE';
    return summary;
  }
  let pageToken = null;
  try {
    for (let page = 0; page < maxPages; page += 1) {
      const res = await adminBridge.listDocuments({
        collectionId: IDENTITY_SCRUB_COLLECTION,
        fieldPaths: IDENTITY_SCRUB_FIELDS,
        pageSize,
        pageToken
      });
      if (res?.configured === false) {
        summary.reason = 'NOT_CONFIGURED';
        return summary;
      }
      summary.pages += 1;
      const documents = Array.isArray(res?.documents) ? res.documents : [];
      for (const doc of documents) {
        summary.scanned += 1;
        const fields = doc?.fields || {};
        const present = IDENTITY_SCRUB_FIELDS.filter((f) => fields[f] !== undefined && fields[f] !== null && fields[f] !== '');
        if (present.length > 0) summary.targets.push({ path: doc.path, fields: present });
        if (limit && summary.targets.length >= limit) {
          summary.ok = true;
          summary.reason = 'LIMIT_REACHED';
          return summary;
        }
      }
      pageToken = res?.nextPageToken || null;
      if (!pageToken) {
        summary.ok = true;
        summary.reason = 'SCANNED';
        return summary;
      }
    }
    summary.reason = 'PAGE_CAP_REACHED';
    return summary;
  } catch (err) {
    summary.errors += 1;
    summary.reason = String(err?.message || 'LIST_FAILED');
    return summary;
  }
}

/**
 * Removes the fields from the planned documents. One failure does not stop the pass: the summary
 * counts it and the next run picks the document up again, because it still has the field.
 */
export async function applyIdentityScrub({ adminBridge, targets = [] } = {}) {
  const summary = { ok: false, cleared: 0, skipped: 0, errors: 0, failures: [] };
  if (typeof adminBridge?.deleteDocumentFields !== 'function') return summary;
  for (const target of Array.isArray(targets) ? targets : []) {
    try {
      const res = await adminBridge.deleteDocumentFields({
        path: target.path,
        fieldPaths: Array.isArray(target.fields) && target.fields.length > 0 ? target.fields : IDENTITY_SCRUB_FIELDS
      });
      if (res?.configured === false) {
        summary.skipped += 1;
        continue;
      }
      if (res?.existed === false) {
        summary.skipped += 1;
        continue;
      }
      summary.cleared += 1;
    } catch (err) {
      summary.errors += 1;
      if (summary.failures.length < 20) summary.failures.push({ path: target.path, error: String(err?.message || 'FAILED') });
    }
  }
  summary.ok = summary.errors === 0;
  return summary;
}

/** The whole pass: look, and only write when asked to. */
export async function runIdentityScrub({ adminBridge, apply = false, limit = null, pageSize = 300, maxPages = 200 } = {}) {
  const plan = await findProfilesToScrub({ adminBridge, limit, pageSize, maxPages });
  const result = {
    ok: plan.ok,
    reason: plan.reason,
    applied: false,
    scanned: plan.scanned,
    pages: plan.pages,
    found: plan.targets.length,
    cleared: 0,
    errors: plan.errors,
    targets: plan.targets.slice(0, 50)
  };
  if (!apply || !plan.ok || plan.targets.length === 0) return result;
  const applied = await applyIdentityScrub({ adminBridge, targets: plan.targets });
  return {
    ...result,
    applied: true,
    cleared: applied.cleared,
    skipped: applied.skipped,
    errors: result.errors + applied.errors,
    ok: result.ok && applied.ok,
    failures: applied.failures
  };
}
