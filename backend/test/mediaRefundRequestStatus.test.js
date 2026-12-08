import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const backend = fileURLToPath(new URL('..', import.meta.url));
const read = (p) => readFileSync(join(backend, p), 'utf8');

// The refund queue stores its outcome in `status`. Closing a request CANCELLED is a value the code
// writes, so the column has to accept it: a CHECK list would make that write a runtime failure on
// the one path that is trying to stop paying a deleted account.
test('the refund-request status column accepts CANCELLED', () => {
  const migration = read('migrations/014_media_refund_requests.sql');
  const schema = read('sql/schema.sql');
  for (const [label, sql] of [['migration 014', migration], ['schema.sql', schema]]) {
    assert.match(sql, /CREATE TABLE IF NOT EXISTS media_refund_requests/, `${label} creates the table`);
    const block = sql.slice(sql.indexOf('CREATE TABLE IF NOT EXISTS media_refund_requests'));
    const statusLine = block.split('\n').find((line) => /^\s*status\s/.test(line));
    assert.ok(statusLine, `${label} has the status column`);
    assert.match(statusLine, /TEXT/, `${label}: status is text`);
    assert.equal(/CHECK/.test(statusLine), false, `${label}: no CHECK pins the status set`);
  }
});

test('the schema and the migration define the same columns', () => {
  const columnsOf = (sql) => {
    const block = sql.slice(sql.indexOf('CREATE TABLE IF NOT EXISTS media_refund_requests'));
    const body = block.slice(block.indexOf('(') + 1, block.indexOf(');'));
    return body
      .split('\n')
      .map((line) => line.trim().split(/\s+/)[0])
      .filter((name) => name && !name.startsWith('--'));
  };
  assert.deepEqual(columnsOf(read('sql/schema.sql')), columnsOf(read('migrations/014_media_refund_requests.sql')));
});
