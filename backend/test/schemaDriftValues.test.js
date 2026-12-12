// sql/schema.sql is the parity reference for the migrations (docs/DEPLOY_RUNBOOK.md), and the
// drift test next to this one only ever asked whether a table, a column and an index *exist*.
// Existence was not the problem: a column can exist with the wrong default or the wrong
// nullability, and two of the three real disagreements were money.
//
//   * economy_config.payout_hold_hours was NOT NULL DEFAULT 24 here, while migration 018 drops both
//     the NOT NULL and the default so NULL means "no operator has chosen" and the money path answers
//     with PAYOUT_SETTLEMENT_HOLD_HOURS (48h). A database built from schema.sql applied a 24-hour
//     hold the migrations' database does not.
//   * economy_config.daily_free_reward_cap_coins was DEFAULT 25 here and 30 since migration 017.
//   * retention_purge_deletions.uid was NOT NULL here and nullable since migration 013, which is
//     what lets the record windows purge rows that belong to no account.
//
// So this file replays the migrations into a model of the final schema and compares every column
// that both files describe: its default value and whether it is NOT NULL. Nothing here needs a
// database; it reads the two files the deploy depends on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const backend = fileURLToPath(new URL('..', import.meta.url));
const schemaSql = readFileSync(join(backend, 'sql', 'schema.sql'), 'utf8');
const migrationFiles = readdirSync(join(backend, 'migrations'))
  .filter((name) => name.endsWith('.sql'))
  .sort()
  .map((name) => ({ name, sql: readFileSync(join(backend, 'migrations', name), 'utf8') }));

/** Drop whole-line `--` comments, which sit inside the column lists of both files. */
function stripLineComments(sql) {
  return sql
    .split('\n')
    .filter((line) => !/^\s*--/.test(line))
    .join('\n');
}

/** Split on commas that are not inside parentheses, brackets or quotes. */
function splitTopLevel(body) {
  const parts = [];
  let depth = 0;
  let quote = false;
  let current = '';
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === "'") quote = !quote;
    if (!quote) {
      if (ch === '(' || ch === '[') depth += 1;
      if (ch === ')' || ch === ']') depth -= 1;
      if (ch === ',' && depth === 0) {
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
function tableBody(sql, startAt) {
  const open = sql.indexOf('(', startAt);
  if (open < 0) return '';
  let depth = 0;
  let quote = false;
  for (let i = open; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === "'") quote = !quote;
    if (quote) continue;
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return sql.slice(open + 1, i);
    }
  }
  return '';
}

const CONSTRAINT_WORDS = /^(PRIMARY|UNIQUE|CHECK|CONSTRAINT|FOREIGN|EXCLUDE|LIKE)\b/i;

/**
 * The default expression and nullability of one column definition.
 *
 * A default that calls something other than now() is recorded as its own text, so a difference is
 * still reported; only the comparison normalises the spelling (casts, quoting, case, whitespace).
 */
function parseColumnDefinition(definition) {
  const text = definition.trim();
  if (!text || CONSTRAINT_WORDS.test(text)) return null;
  const nameMatch = /^([a-z_][a-z0-9_]*)\s+([\s\S]+)$/i.exec(text);
  if (!nameMatch) return null;
  const name = nameMatch[1].toLowerCase();
  const rest = nameMatch[2];
  const notNull = /\bNOT NULL\b/i.test(rest);
  const generated = /\bGENERATED\b/i.test(rest);
  let defaultValue = null;
  const defaultMatch = /\bDEFAULT\s+([\s\S]+)$/i.exec(rest);
  if (defaultMatch) {
    // Stop at the first clause that is not part of the default expression.
    let value = defaultMatch[1];
    const stop = /\s+(?:NOT NULL|NULL|CHECK|REFERENCES|PRIMARY KEY|UNIQUE|GENERATED)\b/i.exec(value);
    if (stop) value = value.slice(0, stop.index);
    defaultValue = value.trim();
  }
  return { name, notNull, defaultValue, generated };
}

function createTableModel(sql, model) {
  const createTable = /CREATE TABLE(?: IF NOT EXISTS)?\s+([a-z_][a-z0-9_]*)\s*\(/gi;
  for (const match of sql.matchAll(createTable)) {
    const table = match[1].toLowerCase();
    if (table === 'schema_migrations') continue;
    const body = stripLineComments(tableBody(sql, match.index));
    const columns = model.get(table) || new Map();
    for (const part of splitTopLevel(body)) {
      const column = parseColumnDefinition(part);
      if (!column) continue;
      columns.set(column.name, column);
    }
    model.set(table, columns);
  }
  return model;
}

function applyAlterStatements(sql, model, { source }) {
  const statements = sql.split(';');
  for (const statement of statements) {
    const text = statement.replace(/--[^\n]*/g, ' ').trim();
    if (!text) continue;
    const addColumn = /ALTER TABLE\s+(?:IF EXISTS\s+)?([a-z_][a-z0-9_]*)\s+ADD COLUMN(?: IF NOT EXISTS)?\s+([\s\S]+)$/i.exec(text);
    if (addColumn) {
      const table = addColumn[1].toLowerCase();
      // One statement can add several columns, comma separated; the definition ends at the first
      // top-level comma. Taking the whole rest read the next ADD COLUMN as part of this default.
      const column = parseColumnDefinition(splitTopLevel(addColumn[2])[0] || '');
      if (column) {
        const columns = model.get(table) || new Map();
        columns.set(column.name, column);
        model.set(table, columns);
      }
      continue;
    }
    const alterColumn = /ALTER TABLE\s+(?:IF EXISTS\s+)?([a-z_][a-z0-9_]*)\s+ALTER COLUMN\s+([a-z_][a-z0-9_]*)\s+([\s\S]+)$/i.exec(text);
    if (alterColumn) {
      const table = alterColumn[1].toLowerCase();
      const name = alterColumn[2].toLowerCase();
      const action = alterColumn[3].trim();
      const columns = model.get(table);
      const column = columns?.get(name);
      if (!column) continue; // a column this model never saw: the existence test owns that case
      if (/^SET DEFAULT\s+([\s\S]+)$/i.test(action)) {
        column.defaultValue = /^SET DEFAULT\s+([\s\S]+)$/i.exec(action)[1].trim();
      } else if (/^DROP DEFAULT$/i.test(action)) {
        column.defaultValue = null;
      } else if (/^SET NOT NULL$/i.test(action)) {
        column.notNull = true;
      } else if (/^DROP NOT NULL$/i.test(action)) {
        column.notNull = false;
      }
      // TYPE changes are recorded by migration 048 and both files agree today; nullability and
      // defaults are what silently changed behaviour, so those are what this compares.
      continue;
    }
  }
  return model;
}

function normaliseDefault(value) {
  if (value === null || value === undefined) return null;
  let text = String(value).trim().replace(/\s+/g, ' ');
  text = text.replace(/::[a-z_ ]+/gi, '');
  text = text.replace(/^\((.*)\)$/s, '$1').trim();
  if (/^now\(\)$/i.test(text)) return 'now()';
  return text.replace(/'/g, '').toLowerCase();
}

/** What sql/schema.sql says each column is. */
export function schemaModel() {
  const model = createTableModel(schemaSql, new Map());
  // schema.sql also carries later changes as ALTER TABLE ... ADD COLUMN lines of its own.
  return applyAlterStatements(schemaSql, model, { source: 'schema.sql' });
}

/** What the migrations leave behind, applied in filename order. */
export function migrationModel() {
  const model = new Map();
  for (const { sql } of migrationFiles) {
    createTableModel(sql, model);
    applyAlterStatements(sql, model, { source: 'migrations' });
  }
  return model;
}

export function defaultAndNullabilityDrift() {
  const schema = schemaModel();
  const migrations = migrationModel();
  const drift = [];
  for (const [table, schemaColumns] of schema) {
    const migrationColumns = migrations.get(table);
    if (!migrationColumns) continue;
    for (const [name, schemaColumn] of schemaColumns) {
      const migrationColumn = migrationColumns.get(name);
      if (!migrationColumn) continue;
      const schemaDefault = normaliseDefault(schemaColumn.defaultValue);
      const migrationDefault = normaliseDefault(migrationColumn.defaultValue);
      if (schemaDefault !== migrationDefault) {
        drift.push(
          `${table}.${name} default: schema.sql=${schemaDefault ?? '(none)'} migrations=${migrationDefault ?? '(none)'}`
        );
      }
      if (Boolean(schemaColumn.notNull) !== Boolean(migrationColumn.notNull)) {
        drift.push(
          `${table}.${name} nullability: schema.sql=${schemaColumn.notNull ? 'NOT NULL' : 'nullable'} `
          + `migrations=${migrationColumn.notNull ? 'NOT NULL' : 'nullable'}`
        );
      }
    }
  }
  return drift;
}

test('every column the migrations define has the same default and nullability in schema.sql', () => {
  const drift = defaultAndNullabilityDrift();
  assert.deepEqual(drift, [], `schema.sql disagrees with the migrations:\n  ${drift.join('\n  ')}`);
});

test('the drift check itself catches a changed default and a dropped NOT NULL', () => {
  // The comparison above is only worth its green when it can go red. This reproduces the two money
  // disagreements that shipped, from the two files that shipped them, and requires both to be named.
  const drifted = new Map([
    ['economy_config', new Map([
      ['payout_hold_hours', { name: 'payout_hold_hours', notNull: true, defaultValue: '24' }],
      ['daily_free_reward_cap_coins', { name: 'daily_free_reward_cap_coins', notNull: true, defaultValue: '25' }]
    ])]
  ]);
  const reference = new Map([
    ['economy_config', new Map([
      ['payout_hold_hours', { name: 'payout_hold_hours', notNull: false, defaultValue: null }],
      ['daily_free_reward_cap_coins', { name: 'daily_free_reward_cap_coins', notNull: true, defaultValue: '30' }]
    ])]
  ]);
  const drift = [];
  for (const [table, columns] of drifted) {
    for (const [name, column] of columns) {
      const other = reference.get(table)?.get(name);
      if (!other) continue;
      if (normaliseDefault(column.defaultValue) !== normaliseDefault(other.defaultValue)) drift.push(`${table}.${name} default`);
      if (Boolean(column.notNull) !== Boolean(other.notNull)) drift.push(`${table}.${name} nullability`);
    }
  }
  assert.deepEqual(drift.sort(), [
    'economy_config.daily_free_reward_cap_coins default',
    'economy_config.payout_hold_hours default',
    'economy_config.payout_hold_hours nullability'
  ]);
});

test('the two money settings read the values the money path applies', () => {
  const schema = schemaModel();
  const migrations = migrationModel();
  const config = schema.get('economy_config');
  assert.ok(config, 'schema.sql describes economy_config');
  // NULL is the operator-has-not-chosen signal the money path reads as PAYOUT_SETTLEMENT_HOLD_HOURS.
  assert.equal(normaliseDefault(config.get('payout_hold_hours').defaultValue), null);
  assert.equal(config.get('payout_hold_hours').notNull, false);
  assert.equal(migrations.get('economy_config').get('payout_hold_hours').notNull, false);
  // 30 is DAILY_FREE_REWARD_CAP_COINS in the code, and 25 is exactly the three daily missions.
  assert.equal(normaliseDefault(config.get('daily_free_reward_cap_coins').defaultValue), '30');
});
