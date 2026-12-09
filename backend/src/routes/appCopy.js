import { AppCopyError, COPY_LIMITS, copyVersion, normalizeLang, readLang, validateCopyEntry } from '../appCopyStore.js';

/**
 * Server-side overrides for app copy.
 *
 * GET is public: the app fetches it at startup, caches it and falls back to the strings
 * it ships. It answers 304 when nothing changed, so a client that already has the table
 * pays almost nothing for asking.
 *
 * PUT and the delete route are admin-only: one entry or a batch, validated the same way
 * for every language, so a key that could never be read is refused at write time instead
 * of being stored and silently ignored.
 *
 * A batch is one store call and one transaction. The comment above the write always said a bad
 * entry must not leave the table half updated, and a loop of single writes could not keep that
 * promise: a failure on the third entry left the first two in place.
 *
 * The history route answers who changed a legal link or a payment sentence and what it said
 * before, which the overrides table itself cannot answer.
 */
export function createAppCopyRoutes({
  sendJson,
  readJsonBody,
  assertAdminPermission,
  permission,
  historyPermission,
  copyStore
}) {
  const read = async ({ req, res, parsedUrl }) => {
    const requested = String(parsedUrl.searchParams.get('lang') || '').trim().toLowerCase() || 'ar';
    // A language the app does not ship degrades to the bundled strings instead of failing the
    // request: the client has copy to render, and a 400 would leave it with none.
    const lang = readLang(requested);
    const copy = lang ? await copyStore.list(lang) : {};
    const version = copyVersion(copy);
    const etag = `"${requested}-${version}"`;
    if (String(req.headers['if-none-match'] || '') === etag) {
      res.writeHead(304, { ETag: etag });
      return res.end();
    }
    // The ETag is what saves the request body: the app keeps the last table and sends
    // If-None-Match, so an unchanged language costs a 304. The global security policy
    // keeps Cache-Control at no-store, which is right for an API that also serves
    // authenticated routes.
    res.setHeader('ETag', etag);
    return sendJson(res, 200, { lang: requested, version, copy });
  };

  const write = async ({ req, res, user }) => {
    assertAdminPermission(user, permission);
    const body = await readJsonBody(req);
    const entries = Array.isArray(body?.entries) ? body.entries : [body];
    if (entries.length === 0 || entries.length > COPY_LIMITS.maxEntriesPerRequest) {
      return sendJson(res, 400, { error: 'INVALID_BATCH', message: 'عدد النصوص غير صالح' });
    }
    // Validate everything before writing anything, and then write the batch in one call: the store
    // builds the next table and swaps it in, or rolls the transaction back, so the table is either
    // fully updated or untouched.
    const validated = entries.map((entry) => validateCopyEntry(entry));
    const written = await copyStore.upsertBatch({ entries: validated, updatedBy: user.uid });
    return sendJson(res, 200, { updated: written.length, entries: written });
  };

  const remove = async ({ req, res, user }) => {
    assertAdminPermission(user, permission);
    const body = await readJsonBody(req);
    const removed = await copyStore.remove({ key: body?.key, lang: body?.lang, actorUid: user.uid });
    return sendJson(res, removed ? 200 : 404, { removed });
  };

  // Who changed what, and what it said before. Read-only, and behind the audit permission rather
  // than the copy permission: reading the history of a legal link is an audit question.
  const history = async ({ res, parsedUrl, user }) => {
    assertAdminPermission(user, historyPermission);
    const rows = await copyStore.history({
      // Empty string means "every key" / "every language": a null here would be a null fallback on
      // a field the app parses as a string.
      key: String(parsedUrl.searchParams.get('key') || '').trim(),
      lang: String(parsedUrl.searchParams.get('lang') || '').trim(),
      limit: Number(parsedUrl.searchParams.get('limit') || 50)
    });
    return sendJson(res, 200, { history: rows });
  };

  // A validation refusal is the caller's mistake, not a server fault, so it answers with
  // its own status instead of becoming a 500.
  const withErrors = (handler) => async (ctx) => {
    try {
      return await handler(ctx);
    } catch (error) {
      if (error instanceof AppCopyError) {
        return sendJson(ctx.res, error.statusCode, { error: error.code, message: error.message });
      }
      throw error;
    }
  };

  return {
    'GET /api/config/copy': withErrors(read),
    'PUT /api/admin/copy': withErrors(write),
    'POST /api/admin/copy/delete': withErrors(remove),
    'GET /api/admin/copy/history': withErrors(history)
  };
}
