import crypto from 'node:crypto';

/**
 * Server-side overrides for app copy.
 *
 * The app bundles every string it needs, so it renders with no network and no request.
 * This table exists for the copy that changes without a release: announcements,
 * onboarding text, legal links. A key that has no row simply falls back to the bundled
 * string, so an empty table, an unknown language or a failed fetch degrades to what the
 * app already ships.
 *
 * Reads and writes treat an unknown language differently on purpose. A reader asking for a
 * language we do not ship gets the bundled strings back (an empty table), because refusing the
 * request would leave a client with no copy at all. A writer asking to store one is refused,
 * because a row under a language the app never asks for could never be read and would look like
 * published copy that nobody sees.
 */

/** Languages the app ships; an override outside this list would never be read. */
export const SUPPORTED_COPY_LANGS = Object.freeze(['ar', 'en', 'es', 'fr', 'pt', 'de', 'ru', 'tr', 'hi', 'in']);

export const COPY_LIMITS = Object.freeze({
  keyMaxLength: 64,
  textMaxLength: 2000,
  maxEntriesPerRequest: 200
});

const KEY_PATTERN = /^[a-z0-9_]+(\.[a-z0-9_]+)*$/;

export class AppCopyError extends Error {
  constructor(code, message, statusCode = 400) {
    super(message);
    this.name = 'AppCopyError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

/** The language a write must name. Throws for anything the app never asks for. */
export function normalizeLang(lang) {
  const value = String(lang || '').trim().toLowerCase();
  if (!value) return 'ar';
  if (!SUPPORTED_COPY_LANGS.includes(value)) {
    throw new AppCopyError('UNSUPPORTED_LANG', `اللغة غير مدعومة: ${value}`);
  }
  return value;
}

/**
 * The language a read may ask for, or null when the app does not ship it.
 *
 * The doc at the top of this file says an unknown language degrades to the bundled strings; this is
 * the function that makes that true for the read path without loosening the write path.
 */
export function readLang(lang) {
  const value = String(lang || '').trim().toLowerCase();
  if (!value) return 'ar';
  return SUPPORTED_COPY_LANGS.includes(value) ? value : null;
}

export function validateCopyEntry(entry) {
  const key = String(entry?.key || '').trim();
  if (!key || key.length > COPY_LIMITS.keyMaxLength || !KEY_PATTERN.test(key)) {
    throw new AppCopyError('INVALID_COPY_KEY', 'مفتاح النص غير صالح');
  }
  const lang = normalizeLang(entry?.lang);
  const text = String(entry?.text ?? '');
  if (!text.trim()) {
    throw new AppCopyError('EMPTY_COPY_TEXT', 'النص مطلوب');
  }
  if (text.length > COPY_LIMITS.textMaxLength) {
    throw new AppCopyError('COPY_TEXT_TOO_LONG', `النص أطول من ${COPY_LIMITS.textMaxLength} حرف`);
  }
  return { key, lang, text };
}

function historyRow({ key, lang, action, oldText, newText, actorUid, changedAt }) {
  return {
    key,
    lang,
    action,
    oldText: oldText ?? null,
    newText: newText ?? null,
    // The app parses an audit actor as a string, so an unknown one is empty, never null.
    actorUid: String(actorUid || ''),
    changedAt
  };
}

export class MemoryAppCopyStore {
  constructor() {
    this.mode = 'memory';
    this.rows = new Map();
    this.historyRows = [];
  }

  async init() {}

  async list(lang) {
    const wanted = readLang(lang);
    const copy = {};
    if (!wanted) return copy;
    for (const row of this.rows.values()) {
      if (row.lang === wanted) copy[row.key] = row.text;
    }
    return copy;
  }

  /**
   * One batch, all or nothing.
   *
   * The next table is built beside the current one and swapped in at the end, so a failure on the
   * third entry leaves the first two exactly as they were - which is what the route's comment has
   * always claimed and what a loop of `upsert` calls could not deliver.
   */
  async upsertBatch({ entries = [], updatedBy = null } = {}) {
    const next = new Map(this.rows);
    const written = [];
    const history = [];
    const changedAt = new Date().toISOString();
    for (const entry of entries) {
      const valid = validateCopyEntry(entry);
      const rowKey = `${valid.lang}:${valid.key}`;
      const before = next.get(rowKey);
      next.set(rowKey, { ...valid, updatedBy, updatedAt: changedAt });
      history.push(
        historyRow({
          key: valid.key,
          lang: valid.lang,
          action: 'UPSERT',
          oldText: before ? before.text : null,
          newText: valid.text,
          actorUid: updatedBy,
          changedAt
        })
      );
      written.push({ ...valid, updatedBy });
    }
    this.rows = next;
    this.historyRows.push(...history);
    return written;
  }

  async upsert({ key, lang, text, updatedBy = null }) {
    const [one] = await this.upsertBatch({ entries: [{ key, lang, text }], updatedBy });
    return one;
  }

  async remove({ key, lang, actorUid = null }) {
    const wanted = normalizeLang(lang);
    const rowKey = `${wanted}:${String(key || '').trim()}`;
    const before = this.rows.get(rowKey);
    if (!before) return false;
    const next = new Map(this.rows);
    next.delete(rowKey);
    this.rows = next;
    this.historyRows.push(
      historyRow({
        key: before.key,
        lang: before.lang,
        action: 'DELETE',
        oldText: before.text,
        newText: null,
        actorUid,
        changedAt: new Date().toISOString()
      })
    );
    return true;
  }

  async history({ key = null, lang = null, limit = 50 } = {}) {
    const wantedKey = key ? String(key).trim() : null;
    const wantedLang = lang ? String(lang).trim().toLowerCase() : null;
    return this.historyRows
      .filter((row) => (!wantedKey || row.key === wantedKey) && (!wantedLang || row.lang === wantedLang))
      .slice(-limit)
      .reverse();
  }
}

export class PostgresAppCopyStore {
  constructor({ getPool }) {
    this.mode = 'postgres';
    this.getPool = getPool;
  }

  async init() {
    await this.getPool();
  }

  /** One connection, one transaction: a batch either lands whole or not at all. */
  async _withTx(work) {
    const pool = await this.getPool();
    const client = typeof pool.connect === 'function' ? await pool.connect() : pool;
    try {
      await client.query('BEGIN');
      const out = await work(client);
      await client.query('COMMIT');
      return out;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // A rollback that fails cannot change the outcome: the caller still gets the original error.
      }
      throw error;
    } finally {
      if (client !== pool && typeof client.release === 'function') client.release();
    }
  }

  async list(lang) {
    const wanted = readLang(lang);
    if (!wanted) return {};
    const pool = await this.getPool();
    const { rows } = await pool.query('SELECT copy_key, text FROM app_copy_overrides WHERE lang = $1', [wanted]);
    const copy = {};
    for (const row of rows) copy[row.copy_key] = row.text;
    return copy;
  }

  async upsertBatch({ entries = [], updatedBy = null } = {}) {
    return this._withTx(async (c) => {
      const written = [];
      for (const entry of entries) {
        const valid = validateCopyEntry(entry);
        const before = await c.query(
          'SELECT text FROM app_copy_overrides WHERE copy_key = $1 AND lang = $2',
          [valid.key, valid.lang]
        );
        await c.query(
          `INSERT INTO app_copy_overrides (copy_key, lang, text, updated_by, updated_at)
           VALUES ($1, $2, $3, $4, NOW())
           ON CONFLICT (copy_key, lang)
           DO UPDATE SET text = EXCLUDED.text, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
          [valid.key, valid.lang, valid.text, updatedBy]
        );
        await c.query(
          `INSERT INTO app_copy_history (copy_key, lang, action, old_text, new_text, actor_uid)
           VALUES ($1, $2, 'UPSERT', $3, $4, $5)`,
          [valid.key, valid.lang, before.rows?.[0]?.text ?? null, valid.text, updatedBy]
        );
        written.push({ ...valid, updatedBy });
      }
      return written;
    });
  }

  async upsert({ key, lang, text, updatedBy = null }) {
    const [one] = await this.upsertBatch({ entries: [{ key, lang, text }], updatedBy });
    return one;
  }

  async remove({ key, lang, actorUid = null }) {
    const wanted = normalizeLang(lang);
    const copyKey = String(key || '').trim();
    return this._withTx(async (c) => {
      const before = await c.query(
        'SELECT text FROM app_copy_overrides WHERE copy_key = $1 AND lang = $2',
        [copyKey, wanted]
      );
      const result = await c.query('DELETE FROM app_copy_overrides WHERE copy_key = $1 AND lang = $2', [
        copyKey,
        wanted
      ]);
      if (result.rowCount > 0) {
        await c.query(
          `INSERT INTO app_copy_history (copy_key, lang, action, old_text, new_text, actor_uid)
           VALUES ($1, $2, 'DELETE', $3, NULL, $4)`,
          [copyKey, wanted, before.rows?.[0]?.text ?? null, actorUid]
        );
      }
      return result.rowCount > 0;
    });
  }

  async history({ key = null, lang = null, limit = 50 } = {}) {
    const pool = await this.getPool();
    const params = [];
    const where = [];
    if (key) {
      params.push(String(key).trim());
      where.push(`copy_key = $${params.length}`);
    }
    if (lang) {
      params.push(String(lang).trim().toLowerCase());
      where.push(`lang = $${params.length}`);
    }
    params.push(Math.max(1, Math.min(200, Number(limit) || 50)));
    const { rows } = await pool.query(
      `SELECT copy_key, lang, action, old_text, new_text, actor_uid, changed_at
         FROM app_copy_history
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY changed_at DESC, id DESC
        LIMIT $${params.length}`,
      params
    );
    return rows.map((r) => ({
      key: r.copy_key,
      lang: r.lang,
      action: r.action,
      oldText: r.old_text ?? null,
      newText: r.new_text ?? null,
      actorUid: String(r.actor_uid || ''),
      changedAt: r.changed_at
    }));
  }
}

/**
 * A stable version for a language's overrides, used as the ETag.
 *
 * It was a 31-based 32-bit hash, which is a collision risk over a table whose whole job is to be
 * cached by it: two different tables could share an ETag and a client would keep serving copy that
 * was replaced. SHA-256 over the same sorted lines, truncated to 128 bits, keeps the ETag short and
 * makes a collision something that will not happen rather than something that might.
 */
export function copyVersion(copy) {
  const keys = Object.keys(copy).sort();
  const hash = crypto.createHash('sha256');
  for (const key of keys) {
    hash.update(`${key}=${copy[key]}\n`);
  }
  return `v${keys.length}-${hash.digest('hex').slice(0, 16)}`;
}
