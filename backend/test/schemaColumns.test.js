// The column check schemaDrift.test.js does not do: the columns inside a table's own CREATE block.
//
// schemaDrift.test.js compares tables, ALTER-added columns and indexes. Most tables in this schema
// are defined in one CREATE TABLE with their columns inline, so a column that exists in the
// migration and not in sql/schema.sql passes it, and a fresh install built from schema.sql is
// missing that column.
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

/** The text inside CREATE TABLE <name> ( ... ) for every such statement in a file. */
function createBlocks(sql) {
  const blocks = new Map();
  const re = /CREATE TABLE(?: IF NOT EXISTS)?\s+([a-z_][a-z0-9_]*)\s*\(/gi;
  let match;
  while ((match = re.exec(sql))) {
    const start = re.lastIndex - 1;
    let depth = 0;
    for (let i = start; i < sql.length; i += 1) {
      if (sql[i] === '(') depth += 1;
      else if (sql[i] === ')') {
        depth -= 1;
        if (depth === 0) {
          if (!blocks.has(match[1])) blocks.set(match[1], sql.slice(start + 1, i));
          break;
        }
      }
    }
  }
  return blocks;
}

/** Column names in one CREATE TABLE body, skipping table-level constraints. */
function columnNames(body) {
  const names = [];
  for (const raw of body.split('\n')) {
    const line = raw.trim().replace(/,$/, '');
    if (!line || line.startsWith('--')) continue;
    if (/^(PRIMARY KEY|UNIQUE|CONSTRAINT|FOREIGN KEY|CHECK)\b/i.test(line)) continue;
    const match = /^([a-z_][a-z0-9_]*)\s+/i.exec(line);
    if (match) names.push(match[1]);
  }
  return names;
}

test('every column a migration creates inline exists in schema.sql', () => {
  const inSchema = createBlocks(schema);
  const missing = [];
  for (const { name: file, sql } of migrations) {
    for (const [table, body] of createBlocks(sql)) {
      const schemaBody = inSchema.get(table);
      if (!schemaBody) continue; // a missing table is the other test's job
      const have = new Set(columnNames(schemaBody));
      for (const column of columnNames(body)) {
        if (!have.has(column)) missing.push(`${table}.${column} (${file})`);
      }
    }
  }
  assert.deepEqual(missing, [], `columns a migration creates but schema.sql does not: ${missing.join(', ')}`);
});
