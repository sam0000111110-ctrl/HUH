// The store refuses a second active payout request in both halves, but that check runs in application
// code before the insert. The database has to hold the same rule, or two requests racing through the
// check leave a host with two pending payouts for the same money.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const backend = join(here, '..');

test('a partial unique index allows one active payout request per host', () => {
  const migrations = readdirSync(join(backend, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  const file = migrations.find((f) => f.includes('single_active_request'));
  assert.ok(file, `no migration carries the index: ${migrations.join(', ')}`);
  const sql = readFileSync(join(backend, 'migrations', file), 'utf8');
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS payout_requests_one_active_per_uid/);
  assert.match(sql, /ON payout_requests \(uid\) WHERE status IN \('PENDING_REVIEW', 'APPROVED'\)/);

  const schema = readFileSync(join(backend, 'sql', 'schema.sql'), 'utf8');
  assert.match(schema, /CREATE UNIQUE INDEX IF NOT EXISTS payout_requests_one_active_per_uid/, 'schema.sql carries the same index');
  assert.match(schema, /ON payout_requests \(uid\) WHERE status IN \('PENDING_REVIEW', 'APPROVED'\)/);
});
