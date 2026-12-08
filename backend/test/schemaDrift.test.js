import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const backend = fileURLToPath(new URL('..', import.meta.url));
const schema = readFileSync(join(backend, 'sql', 'schema.sql'), 'utf8');
const migrations = readdirSync(join(backend, 'migrations'))
  .filter((name) => name.endsWith('.sql'))
  .sort()
  .map((name) => ({ name, sql: readFileSync(join(backend, 'migrations', name), 'utf8') }));

const tableBlock = (name) => {
  const at = schema.search(new RegExp(`CREATE TABLE(?: IF NOT EXISTS)?\\s+${name}\\b`, 'i'));
  return at < 0 ? '' : schema.slice(at, schema.indexOf(');', at));
};
const columnIn = (table, column) =>
  new RegExp(`^\\s*${column}\\s`, 'm').test(tableBlock(table)) ||
  new RegExp(`ALTER TABLE\\s+${table}\\s+ADD COLUMN(?: IF NOT EXISTS)?\\s+${column}\\b`, 'i').test(schema);

// backend/migrations is what a deploy applies (docs/DEPLOY_RUNBOOK.md). sql/schema.sql is the
// reference copy, and it drifted far enough that a fresh database built from it was missing the
// gift catalog, the subscription tables, the retention purge log, the coin-provenance columns and
// the payout reference uniqueness index. Nothing compared the two, so nothing said so.
test('every table the migrations create exists in schema.sql', () => {
  const missing = [];
  for (const { name, sql } of migrations) {
    for (const match of sql.matchAll(/CREATE TABLE(?: IF NOT EXISTS)?\s+([a-z_][a-z0-9_]*)/gi)) {
      const table = match[1];
      if (!tableBlock(table)) missing.push(`${table} (${name})`);
    }
  }
  assert.deepEqual(missing, [], `missing from sql/schema.sql: ${missing.join(', ')}`);
});

test('every column the migrations add exists in schema.sql', () => {
  const missing = [];
  for (const { name, sql } of migrations) {
    for (const match of sql.matchAll(/ALTER TABLE\s+([a-z_][a-z0-9_]*)\s+ADD COLUMN(?: IF NOT EXISTS)?\s+([a-z_][a-z0-9_]*)/gi)) {
      if (!columnIn(match[1], match[2])) missing.push(`${match[1]}.${match[2]} (${name})`);
    }
  }
  assert.deepEqual(missing, [], `missing from sql/schema.sql: ${missing.join(', ')}`);
});

test('every index the migrations create exists in schema.sql', () => {
  const missing = [];
  for (const { name, sql } of migrations) {
    for (const match of sql.matchAll(/CREATE (?:UNIQUE )?INDEX(?: CONCURRENTLY)?(?: IF NOT EXISTS)?\s+([a-z_][a-z0-9_]*)/gi)) {
      if (!schema.includes(match[1])) missing.push(`${match[1]} (${name})`);
    }
  }
  assert.deepEqual(missing, [], `missing from sql/schema.sql: ${missing.join(', ')}`);
});

test('schema.sql has no table the migrations do not create', () => {
  const created = new Set();
  for (const { sql } of migrations) {
    for (const match of sql.matchAll(/CREATE TABLE(?: IF NOT EXISTS)?\s+([a-z_][a-z0-9_]*)/gi)) created.add(match[1]);
  }
  const extra = [];
  for (const match of schema.matchAll(/CREATE TABLE(?: IF NOT EXISTS)?\s+([a-z_][a-z0-9_]*)/gi)) {
    // The migration runner's own bookkeeping table is created by migrator.js, not by a migration.
    if (match[1] === 'schema_migrations') continue;
    if (!created.has(match[1])) extra.push(match[1]);
  }
  assert.deepEqual(extra, [], `in sql/schema.sql but no migration creates them: ${extra.join(', ')}`);
});

test('the runbook says which file is authoritative', () => {
  const runbook = readFileSync(join(backend, '..', 'docs', 'DEPLOY_RUNBOOK.md'), 'utf8');
  assert.match(runbook, /migrations[^\n]*authoritative/i, 'the runbook names the migrations as authoritative');
  assert.match(runbook, /schema\.sql[^\n]*parity|parity[^\n]*schema\.sql/i, 'and schema.sql as the parity reference');
});
