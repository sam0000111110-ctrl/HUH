// A model of the database as a file of DDL describes it, so the migrations and sql/schema.sql can
// be compared attribute by attribute instead of by name.
//
// Why a model and not a database: the drift test runs in the `backend` CI job, which has no
// PostgreSQL. schemaParity.test.js has a second half that does build both databases on a real
// server and compares them there; this is the half that runs on every pull request.
//
// The replay covers the forms these two files use: CREATE TABLE, ALTER TABLE ... ADD COLUMN (one or
// several), SET/DROP NOT NULL, SET/DROP DEFAULT and TYPE. A statement written in a form this does
// not understand leaves a column out of the model, which is why the Postgres half asserts that the
// model agrees with the database it claims to describe, column for column.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const backend = fileURLToPath(new URL('../..', import.meta.url));

/**
 * Every character of `sql`, with `--` comments dropped and string literals marked. Quote tracking
 * has to survive both the apostrophe in a comment ("the client's key") and the doubled quote of an
 * escaped one ('it''s'); either one, read as a real quote, swallows the rest of the file and the
 * table it was scanning comes back empty.
 */
function* chars(sql) {
  let quote = false;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (!quote && ch === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i += 1;
      yield { ch: '\n', i };
      continue;
    }
    if (!quote && ch === "'") {
      quote = true;
      yield { ch, i, quoted: true };
      continue;
    }
    if (quote && ch === "'") {
      if (sql[i + 1] === "'") {
        i += 1;
        yield { ch, i, quoted: true };
        continue;
      }
      quote = false;
      yield { ch, i, quoted: true };
      continue;
    }
    yield { ch, i, quoted: quote };
  }
}

/** Drop `--` comments, whole-line or trailing, without touching a `--` inside a string. */
export function stripComments(sql) {
  let out = '';
  for (const { ch } of chars(sql)) out += ch;
  return out;
}

/** Split on commas that are not inside parentheses, brackets, quotes or comments. */
export function splitTopLevel(body) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const { ch, quoted } of chars(body)) {
    if (!quoted) {
      if (ch === '(' || ch === '[') depth += 1;
      else if (ch === ')' || ch === ']') depth -= 1;
      else if (ch === ',' && depth === 0) {
        parts.push(current);
        current = '';
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) parts.push(current);
  return parts;
}

/** The parenthesised body of a CREATE TABLE, starting at the statement's own offset. */
export function tableBody(sql, startAt) {
  let open = -1;
  for (const { ch, i, quoted } of chars(sql)) {
    if (i < startAt || quoted) continue;
    if (ch === '(') {
      open = i;
      break;
    }
  }
  if (open < 0) return '';
  let depth = 0;
  for (const { ch, i, quoted } of chars(sql)) {
    if (i < open || quoted) continue;
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return sql.slice(open + 1, i);
    }
  }
  return '';
}

const CONSTRAINT_WORDS = /^(PRIMARY|UNIQUE|CHECK|CONSTRAINT|FOREIGN|EXCLUDE|LIKE)\b/i;
/** Where a column's type ends and its column constraints begin. */
const COLUMN_CLAUSE = /\b(?:NOT\s+NULL|NULL|DEFAULT|CHECK|REFERENCES|PRIMARY\s+KEY|UNIQUE|GENERATED|COLLATE|CONSTRAINT)\b/i;

/**
 * Postgres type spellings, reduced to one name each. The two files write the same type in the same
 * spelling today; this exists so a future `INTEGER` against `INT` is not reported as drift, and so
 * a length or a scale is not: `VARCHAR(50)` against `VARCHAR(64)` stays a difference, because it is
 * one.
 */
export function normaliseType(type) {
  if (type === null || type === undefined) return null;
  let text = String(type).trim().toLowerCase().replace(/\s+/g, ' ');
  text = text
    .replace(/\s*\(\s*/g, '(')
    .replace(/\s*,\s*/g, ',')
    .replace(/\s*\)/g, ')')
    .replace(/\s*\[\s*\]/g, '[]')
    .replace(/\barray\b/g, '[]');
  const aliases = [
    [/^(int|int4|integer)$/, 'integer'],
    [/^(int2|smallint)$/, 'smallint'],
    [/^(int8|bigint)$/, 'bigint'],
    [/^(bool|boolean)$/, 'boolean'],
    [/^(float8|double precision)$/, 'double precision'],
    [/^(float4|real)$/, 'real'],
    [/^(timestamptz|timestamp with time zone)$/, 'timestamptz'],
    [/^(timestamp|timestamp without time zone)$/, 'timestamp'],
    [/^(decimal|numeric)(\(.*\))?$/, (m) => `numeric${m[2] || ''}`],
    [/^(varchar|character varying)(\(.*\))?$/, (m) => `varchar${m[2] || ''}`],
    [/^(char|character)(\(.*\))?$/, (m) => `char${m[2] || ''}`],
    [/^(serial4|serial)$/, 'integer'],
    [/^(serial8|bigserial)$/, 'bigint'],
    [/^(serial2|smallserial)$/, 'smallint']
  ];
  for (const [pattern, replacement] of aliases) {
    const match = pattern.exec(text);
    if (match) return typeof replacement === 'function' ? replacement(match) : replacement;
  }
  return text;
}

/**
 * A default expression, reduced to the text both files would produce for the same value. Casts,
 * quoting, case and whitespace differ between a hand-written file and what Postgres reports for the
 * same default; the value does not. `nextval(...)` collapses to one marker because a sequence name
 * is derived from the table and column it belongs to.
 */
export function normaliseDefault(value) {
  if (value === null || value === undefined) return null;
  let text = String(value).trim().replace(/\s+/g, ' ');
  if (/^nextval\(/i.test(text)) return 'nextval';
  // Postgres writes `now() + interval 24 hours` as `now() + 24:00:00`; the value is the same.
  text = text.replace(/\binterval\s+'?(\d+)\s+hours?'?/gi, (_, hours) => `${hours}:00:00`);
  text = text.replace(/::[a-z_ ]+(\[\])?/gi, '');
  text = text.replace(/^\((.*)\)$/s, '$1').trim();
  if (/^now\(\)$/i.test(text)) return 'now()';
  return text.replace(/'/g, '').toLowerCase();
}

/**
 * The type, default and nullability of one column definition. A default that calls something other
 * than now() is recorded as its own text, so a difference is still reported; only the comparison
 * normalises the spelling.
 */
export function parseColumnDefinition(definition) {
  const text = definition.trim();
  if (!text || CONSTRAINT_WORDS.test(text)) return null;
  const nameMatch = /^([a-z_][a-z0-9_]*)\s+([\s\S]+)$/i.exec(text);
  if (!nameMatch) return null;
  const name = nameMatch[1].toLowerCase();
  const rest = nameMatch[2];
  const clauseAt = COLUMN_CLAUSE.exec(rest);
  const rawType = (clauseAt ? rest.slice(0, clauseAt.index) : rest).trim();
  const type = normaliseType(rawType);
  // PRIMARY KEY is NOT NULL in the database whether or not the column says so, and every
  // primary key here is declared that way. Reading the column alone reported 30+ columns as
  // nullable that the server does not allow a NULL in.
  const notNull = /\bNOT NULL\b/i.test(rest) || /\bPRIMARY\s+KEY\b/i.test(rest);
  const generated = /\bGENERATED\b/i.test(rest);
  // SERIAL and BIGSERIAL are integer columns with a sequence default; the default belongs to the
  // type, and a file that spells it out longhand is describing the same column.
  const serial = /^(serial|serial2|serial4|serial8|smallserial|bigserial)$/i.test(rawType);
  let defaultValue = serial ? 'nextval' : null;
  const defaultMatch = /\bDEFAULT\s+([\s\S]+)$/i.exec(rest);
  if (defaultMatch && !serial) {
    // Stop at the first clause that is not part of the default expression.
    let value = defaultMatch[1];
    const stop = /\s+(?:NOT NULL|NULL|CHECK|REFERENCES|PRIMARY KEY|UNIQUE|GENERATED)\b/i.exec(value);
    if (stop) value = value.slice(0, stop.index);
    defaultValue = value.trim();
  }
  return { name, type, notNull, defaultValue, generated };
}

export function createTableModel(sql, model) {
  const createTable = /CREATE TABLE(?: IF NOT EXISTS)?\s+([a-z_][a-z0-9_]*)\s*\(/gi;
  for (const match of sql.matchAll(createTable)) {
    const table = match[1].toLowerCase();
    if (table === 'schema_migrations') continue;
    const body = tableBody(sql, match.index);
    const columns = model.get(table) || new Map();
    for (const part of splitTopLevel(body)) {
      const column = parseColumnDefinition(part);
      if (column) columns.set(column.name, column);
    }
    model.set(table, columns);
  }
  return model;
}

export function applyAlterStatements(sql, model) {
  // A DO block runs a body of its own; the semicolons in it are not statement boundaries, and
  // nothing these files do inside one changes a column's type, default or nullability.
  const statements = stripComments(sql).replace(/\$[a-z_]*\$[\s\S]*?\$[a-z_]*\$/gi, ' ').split(';');
  for (const statement of statements) {
    const text = statement.trim();
    const alterTable = /^ALTER TABLE\s+(?:IF EXISTS\s+)?([a-z_][a-z0-9_]*)\s+([\s\S]+)$/i.exec(text);
    if (!alterTable) continue;
    const table = alterTable[1].toLowerCase();
    // One statement can carry several actions, comma separated - migration 048 changes three
    // columns' types in one ALTER TABLE, and migration 042 adds three columns to users. Each action
    // is applied on its own; anything that is not a column change (ADD CONSTRAINT, DROP CONSTRAINT,
    // OWNER TO) is not part of this model.
    for (const action of splitTopLevel(alterTable[2])) {
      const body = action.trim();
      const addColumn = /^ADD COLUMN(?: IF NOT EXISTS)?\s+([\s\S]+)$/i.exec(body);
      if (addColumn) {
        const column = parseColumnDefinition(addColumn[1]);
        if (!column) continue;
        const columns = model.get(table) || new Map();
        columns.set(column.name, column);
        model.set(table, columns);
        continue;
      }
      const alterColumn = /^ALTER COLUMN\s+([a-z_][a-z0-9_]*)\s+([\s\S]+)$/i.exec(body);
      if (!alterColumn) continue;
      const name = alterColumn[1].toLowerCase();
      // `TYPE x USING y` is one action; the USING expression is not part of the type.
      const change = alterColumn[2].trim().replace(/\s+USING\s+[\s\S]+$/i, '');
      const columns = model.get(table);
      const column = columns?.get(name);
      if (!column) continue; // a column this model never saw: the existence test owns that case
      const setDefault = /^SET DEFAULT\s+([\s\S]+)$/i.exec(change);
      const setType = /^(?:SET DATA )?TYPE\s+([\s\S]+)$/i.exec(change);
      if (setDefault) {
        column.defaultValue = setDefault[1].trim();
      } else if (/^DROP DEFAULT$/i.test(change)) {
        column.defaultValue = null;
      } else if (/^SET NOT NULL$/i.test(change)) {
        column.notNull = true;
      } else if (/^DROP NOT NULL$/i.test(change)) {
        column.notNull = false;
      } else if (setType) {
        column.type = normaliseType(setType[1]);
      }
    }
  }
  return model;
}

/** The migration files, in the order the runner applies them. */
export function migrationFiles() {
  return readdirSync(join(backend, 'migrations'))
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => ({ name, sql: readFileSync(join(backend, 'migrations', name), 'utf8') }));
}

/** What the migrations leave behind, applied in filename order. */
export function migrationModel() {
  const model = new Map();
  for (const { sql } of migrationFiles()) {
    createTableModel(sql, model);
    applyAlterStatements(sql, model);
  }
  return model;
}

/** What sql/schema.sql says the database is. */
export function schemaModel() {
  const sql = readFileSync(join(backend, 'sql', 'schema.sql'), 'utf8');
  const model = createTableModel(sql, new Map());
  // schema.sql also carries later changes as ALTER TABLE ... ADD COLUMN lines of its own.
  return applyAlterStatements(sql, model);
}

/**
 * Every column both files describe, compared on type, nullability and default, plus the columns
 * only one of them has. A column that only one file has is drift in its own right: the existence
 * tests read the migration side only, so a column schema.sql invents has never been reported.
 */
export function columnDrift(schema = schemaModel(), migrations = migrationModel()) {
  const drift = [];
  const tables = new Set([...schema.keys(), ...migrations.keys()]);
  for (const table of [...tables].sort()) {
    const schemaColumns = schema.get(table);
    const migrationColumns = migrations.get(table);
    if (!schemaColumns || !migrationColumns) continue; // a missing table is the table test's job
    for (const name of [...new Set([...schemaColumns.keys(), ...migrationColumns.keys()])].sort()) {
      const inSchema = schemaColumns.get(name);
      const inMigrations = migrationColumns.get(name);
      if (!inSchema) {
        drift.push(`${table}.${name}: only the migrations have it (${inMigrations.type})`);
        continue;
      }
      if (!inMigrations) {
        drift.push(`${table}.${name}: only schema.sql has it (${inSchema.type})`);
        continue;
      }
      if (inSchema.type !== inMigrations.type) {
        drift.push(`${table}.${name} type: schema.sql=${inSchema.type} migrations=${inMigrations.type}`);
      }
      const schemaDefault = normaliseDefault(inSchema.defaultValue);
      const migrationDefault = normaliseDefault(inMigrations.defaultValue);
      if (schemaDefault !== migrationDefault) {
        drift.push(
          `${table}.${name} default: schema.sql=${schemaDefault ?? '(none)'} migrations=${migrationDefault ?? '(none)'}`
        );
      }
      if (Boolean(inSchema.notNull) !== Boolean(inMigrations.notNull)) {
        drift.push(
          `${table}.${name} nullability: schema.sql=${inSchema.notNull ? 'NOT NULL' : 'nullable'} `
          + `migrations=${inMigrations.notNull ? 'NOT NULL' : 'nullable'}`
        );
      }
    }
  }
  return drift;
}
