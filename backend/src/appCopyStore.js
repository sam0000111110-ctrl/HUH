/**
 * Server-side overrides for app copy.
 *
 * The app bundles every string it needs, so it renders with no network and no request.
 * This table exists for the copy that changes without a release: announcements,
 * onboarding text, legal links. A key that has no row simply falls back to the bundled
 * string, so an empty table, an unknown language or a failed fetch degrades to what the
 * app already ships.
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

export function normalizeLang(lang) {
  const value = String(lang || '').trim().toLowerCase();
  if (!value) return 'ar';
  if (!SUPPORTED_COPY_LANGS.includes(value)) {
    throw new AppCopyError('UNSUPPORTED_LANG', `اللغة غير مدعومة: ${value}`);
  }
  return value;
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

export class MemoryAppCopyStore {
  constructor() {
    this.mode = 'memory';
    this.rows = new Map();
  }

  async init() {}

  async list(lang) {
    const wanted = normalizeLang(lang);
    const copy = {};
    for (const row of this.rows.values()) {
      if (row.lang === wanted) copy[row.key] = row.text;
    }
    return copy;
  }

  async upsert({ key, lang, text, updatedBy = null }) {
    const entry = validateCopyEntry({ key, lang, text });
    this.rows.set(`${entry.lang}:${entry.key}`, { ...entry, updatedBy, updatedAt: new Date().toISOString() });
    return { ...entry, updatedBy };
  }

  async remove({ key, lang }) {
    const wanted = normalizeLang(lang);
    return this.rows.delete(`${wanted}:${String(key || '').trim()}`);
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

  async list(lang) {
    const wanted = normalizeLang(lang);
    const pool = await this.getPool();
    const { rows } = await pool.query('SELECT copy_key, text FROM app_copy_overrides WHERE lang = $1', [wanted]);
    const copy = {};
    for (const row of rows) copy[row.copy_key] = row.text;
    return copy;
  }

  async upsert({ key, lang, text, updatedBy = null }) {
    const entry = validateCopyEntry({ key, lang, text });
    const pool = await this.getPool();
    await pool.query(
      `INSERT INTO app_copy_overrides (copy_key, lang, text, updated_by, updated_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (copy_key, lang)
       DO UPDATE SET text = EXCLUDED.text, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [entry.key, entry.lang, entry.text, updatedBy]
    );
    return { ...entry, updatedBy };
  }

  async remove({ key, lang }) {
    const wanted = normalizeLang(lang);
    const pool = await this.getPool();
    const result = await pool.query('DELETE FROM app_copy_overrides WHERE copy_key = $1 AND lang = $2', [
      String(key || '').trim(),
      wanted
    ]);
    return result.rowCount > 0;
  }
}

/** A stable version for a language's overrides, used as the ETag. */
export function copyVersion(copy) {
  const keys = Object.keys(copy).sort();
  let hash = 0;
  for (const key of keys) {
    const line = `${key}=${copy[key]}`;
    for (let i = 0; i < line.length; i += 1) {
      hash = (hash * 31 + line.charCodeAt(i)) | 0;
    }
  }
  return `v${keys.length}-${(hash >>> 0).toString(36)}`;
}
