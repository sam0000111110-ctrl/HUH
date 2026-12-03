import { AppCopyError, COPY_LIMITS, copyVersion, normalizeLang, validateCopyEntry } from '../appCopyStore.js';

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
 */
export function createAppCopyRoutes({ sendJson, readJsonBody, assertAdminPermission, permission, copyStore }) {
  const read = async ({ req, res, parsedUrl }) => {
    const lang = normalizeLang(parsedUrl.searchParams.get('lang'));
    const copy = await copyStore.list(lang);
    const version = copyVersion(copy);
    const etag = `"${lang}-${version}"`;
    if (String(req.headers['if-none-match'] || '') === etag) {
      res.writeHead(304, { ETag: etag });
      return res.end();
    }
    // The ETag is what saves the request body: the app keeps the last table and sends
    // If-None-Match, so an unchanged language costs a 304. The global security policy
    // keeps Cache-Control at no-store, which is right for an API that also serves
    // authenticated routes.
    res.setHeader('ETag', etag);
    return sendJson(res, 200, { lang, version, copy });
  };

  const write = async ({ req, res, user }) => {
    assertAdminPermission(user, permission);
    const body = await readJsonBody(req);
    const entries = Array.isArray(body?.entries) ? body.entries : [body];
    if (entries.length === 0 || entries.length > COPY_LIMITS.maxEntriesPerRequest) {
      return sendJson(res, 400, { error: 'INVALID_BATCH', message: 'عدد النصوص غير صالح' });
    }
    // Validate everything before writing anything: one bad key must not leave the table
    // half updated.
    const validated = entries.map((entry) => validateCopyEntry(entry));
    const written = [];
    for (const entry of validated) {
      written.push(await copyStore.upsert({ ...entry, updatedBy: user.uid }));
    }
    return sendJson(res, 200, { updated: written.length, entries: written });
  };

  const remove = async ({ req, res, user }) => {
    assertAdminPermission(user, permission);
    const body = await readJsonBody(req);
    const removed = await copyStore.remove({ key: body?.key, lang: body?.lang });
    return sendJson(res, removed ? 200 : 404, { removed });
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
    'POST /api/admin/copy/delete': withErrors(remove)
  };
}
