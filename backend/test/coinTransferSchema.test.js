// The migration and schema.sql have to say the same thing, and both stores have to carry the
// methods the other does. A head that lands one half is how a money route becomes a 500 in the
// deployed store while the memory-store suite stays green.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { MemoryLedgerStore, PostgresLedgerStore } from '../src/ledgerStore.js';

const here = dirname(fileURLToPath(import.meta.url));
const backend = join(here, '..');

test('the migration and schema.sql carry the same transfer table, columns and keys', () => {
  const migrations = readdirSync(join(backend, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  const file = migrations.find((f) => f.includes('coin_transfers'));
  assert.ok(file, `no migration carries the coin transfer table: ${migrations.join(', ')}`);
  const migration = readFileSync(join(backend, 'migrations', file), 'utf8');
  const schema = readFileSync(join(backend, 'sql', 'schema.sql'), 'utf8');

  for (const sql of [migration, schema]) {
    assert.match(sql, /CREATE TABLE IF NOT EXISTS coin_transfers/);
    assert.match(sql, /rate_coins_per_usd INT NOT NULL CHECK \(rate_coins_per_usd > 0\)/, 'the rate is copied onto the row and cannot be zero');
    assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS coin_transfers_client_key/, 'the client key is what stops a double debit');
    assert.match(sql, /coin_transfer_coins_per_usd/, 'the rate is its own setting');
  }
  for (const sql of [migration, schema]) {
    assert.match(sql, /coin_transfer_enabled BOOLEAN NOT NULL DEFAULT FALSE/, 'the switch defaults off in both');
  }
});

test('both stores implement the same three methods, so neither can land alone', () => {
  for (const name of ['setCoinTransferSwitch', 'isCoinTransferEnabled', 'createCoinTransfer']) {
    assert.equal(typeof MemoryLedgerStore.prototype[name], 'function', `the memory store is missing ${name}`);
    assert.equal(typeof PostgresLedgerStore.prototype[name], 'function', `the postgres store is missing ${name}`);
  }
});
