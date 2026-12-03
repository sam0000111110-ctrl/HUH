/**
 * Cursor paging for the admin queues.
 *
 * Every admin list used to be capped at 200 rows with no cursor, so past 200 items an
 * admin simply could not reach the older ones: the payout, report, age-review and
 * moderation queues silently lost their tail.
 *
 * The cursor is the (timestamp, id) of the last row of the page, keyset style. Keyset
 * paging stays correct while new rows arrive at the top, which offset paging does not.
 */

export const ADMIN_PAGE_DEFAULT = 50;
export const ADMIN_PAGE_MAX = 200;

export function encodeAdminCursor({ ts, id }) {
  const safeTs = Number(ts);
  if (!Number.isFinite(safeTs) || !id) return null;
  return Buffer.from(`${Math.floor(safeTs)}|${String(id)}`, 'utf8').toString('base64url');
}

export function decodeAdminCursor(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  try {
    const decoded = Buffer.from(text, 'base64url').toString('utf8');
    const sep = decoded.indexOf('|');
    if (sep <= 0) return null;
    const ts = Number(decoded.slice(0, sep));
    const id = decoded.slice(sep + 1);
    if (!Number.isFinite(ts) || !id) return null;
    return { ts, id };
  } catch {
    return null;
  }
}

export function parseAdminPage(searchParams) {
  const limitRaw = Number(searchParams?.get?.('limit'));
  const limit = Number.isFinite(limitRaw) && limitRaw > 0
    ? Math.min(ADMIN_PAGE_MAX, Math.floor(limitRaw))
    : ADMIN_PAGE_DEFAULT;
  return { limit, cursor: decodeAdminCursor(searchParams?.get?.('cursor')) };
}

/**
 * Applies a keyset cursor to an already sorted (newest first) array and cuts it to `limit`.
 * `tsOf` and `idOf` read the sort keys from one row.
 */
export function pageInMemory(items, { limit = ADMIN_PAGE_DEFAULT, cursor = null, tsOf, idOf } = {}) {
  const size = Math.max(1, Math.min(ADMIN_PAGE_MAX, Number(limit) || ADMIN_PAGE_DEFAULT));
  const sorted = [...items].sort((a, b) => {
    const delta = Number(tsOf(b) || 0) - Number(tsOf(a) || 0);
    if (delta !== 0) return delta;
    return String(idOf(b) || '').localeCompare(String(idOf(a) || ''));
  });
  const afterCursor = cursor
    ? sorted.filter((row) => {
        const ts = Number(tsOf(row) || 0);
        if (ts !== cursor.ts) return ts < cursor.ts;
        return String(idOf(row) || '') < String(cursor.id);
      })
    : sorted;
  return afterCursor.slice(0, size);
}

/** Cursor for the last row of a page, or null when the page is the end of the queue. */
export function nextAdminCursor(items, { limit = ADMIN_PAGE_DEFAULT, tsOf, idOf } = {}) {
  if (!Array.isArray(items) || items.length === 0) return null;
  if (items.length < Math.max(1, Math.min(ADMIN_PAGE_MAX, Number(limit) || ADMIN_PAGE_DEFAULT))) return null;
  const last = items[items.length - 1];
  return encodeAdminCursor({ ts: tsOf(last), id: idOf(last) });
}
