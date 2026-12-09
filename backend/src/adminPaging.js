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

export function encodeAdminCursor({ ts, id, tier = null }) {
  const safeTs = Number(ts);
  if (!Number.isFinite(safeTs) || !id) return null;
  // An optional tier leads the cursor for queues that order in bands (the moderation queue puts
  // low-trust reports first). Without it the keyset would skip or repeat rows at a band boundary.
  const hasTier = tier !== null && Number.isFinite(Number(tier));
  const prefix = hasTier ? `${Math.floor(Number(tier))}|` : '';
  return Buffer.from(`${prefix}${Math.floor(safeTs)}|${String(id)}`, 'utf8').toString('base64url');
}

export function decodeAdminCursor(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  try {
    const decoded = Buffer.from(text, 'base64url').toString('utf8');
    const parts = decoded.split('|');
    if (parts.length >= 3) {
      const tier = Number(parts[0]);
      const ts = Number(parts[1]);
      const id = parts.slice(2).join('|');
      if (!Number.isFinite(tier) || !Number.isFinite(ts) || !id) return null;
      return { tier, ts, id };
    }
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
export function pageInMemory(items, { limit = ADMIN_PAGE_DEFAULT, cursor = null, tsOf, idOf, tierOf = null } = {}) {
  const size = Math.max(1, Math.min(ADMIN_PAGE_MAX, Number(limit) || ADMIN_PAGE_DEFAULT));
  const tier = (row) => (tierOf ? Number(tierOf(row)) || 0 : 0);
  const sorted = [...items].sort((a, b) => {
    const tierDelta = tier(a) - tier(b);
    if (tierDelta !== 0) return tierDelta;
    const delta = Number(tsOf(b) || 0) - Number(tsOf(a) || 0);
    if (delta !== 0) return delta;
    return String(idOf(b) || '').localeCompare(String(idOf(a) || ''));
  });
  // Band-aware filtering needs the band in the cursor itself. A cursor minted without one (an older
  // cursor, or a caller that pages without `tierOf`) falls back to the plain timestamp keyset rather
  // than assuming a band of 0, which would return every row on every page.
  const cursorTier = cursor && cursor.tier !== null && cursor.tier !== undefined ? Number(cursor.tier) : null;
  const afterCursor = cursor
    ? sorted.filter((row) => {
        if (tierOf && cursorTier !== null) {
          const rowTier = tier(row);
          if (rowTier !== cursorTier) return rowTier > cursorTier;
        }
        const ts = Number(tsOf(row) || 0);
        if (ts !== cursor.ts) return ts < cursor.ts;
        return String(idOf(row) || '') < String(cursor.id);
      })
    : sorted;
  return afterCursor.slice(0, size);
}

/** Cursor for the last row of a page, or null when the page is the end of the queue. */
export function nextAdminCursor(items, { limit = ADMIN_PAGE_DEFAULT, tsOf, idOf, tierOf = null } = {}) {
  if (!Array.isArray(items) || items.length === 0) return null;
  if (items.length < Math.max(1, Math.min(ADMIN_PAGE_MAX, Number(limit) || ADMIN_PAGE_DEFAULT))) return null;
  const last = items[items.length - 1];
  return encodeAdminCursor({ ts: tsOf(last), id: idOf(last), tier: tierOf ? tierOf(last) : null });
}
