// The migration job opened a pool with no configuration at all: `pg` then used its own default of ten
// connections, no connect timeout (a falsy `connectionTimeoutMillis` means wait for ever), no
// statement timeout and no application name. So the one job that runs beside a live server was outside
// both the documented budget and the rules that keep a stuck query from pinning a slot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMigratePoolConfig, buildPoolConfig } from '../src/pgResilience.js';

test('the migration pool is small by default, whatever the server is set to', () => {
  assert.equal(buildMigratePoolConfig({}).max, 4);
  assert.equal(buildMigratePoolConfig({ PG_POOL_MAX: '40' }).max, 4, 'the server size does not become the job size');
  assert.equal(buildMigratePoolConfig({ PG_MIGRATE_POOL_MAX: '2' }).max, 2);
  assert.equal(buildMigratePoolConfig({ PG_MIGRATE_POOL_MAX: '0' }).max, 1, 'never a pool of zero');
  assert.equal(buildMigratePoolConfig({ PG_MIGRATE_POOL_MAX: 'many' }).max, 4, 'a typo keeps the default');
});

test('the migration pool always has a connect timeout, even when the server opted out', () => {
  assert.equal(buildMigratePoolConfig({}).connectionTimeoutMillis, 5000);
  assert.equal(buildMigratePoolConfig({ PG_CONNECT_TIMEOUT_MS: '2500' }).connectionTimeoutMillis, 2500);
  assert.equal(
    buildMigratePoolConfig({ PG_CONNECT_TIMEOUT_MS: '0' }).connectionTimeoutMillis,
    5000,
    'zero means no timeout to pg, which is a hung deploy rather than a failed one'
  );
});

test('the migration pool keeps the statement and lock timeouts, and names itself apart from the server', () => {
  const config = buildMigratePoolConfig({ PG_STATEMENT_TIMEOUT_MS: '30000', PG_APP_NAME: 'huh' });
  assert.match(config.options, /statement_timeout=30000/);
  assert.match(config.options, /lock_timeout=2000/);
  assert.equal(config.application_name, 'huh-migrate');
  assert.equal(buildPoolConfig({ PG_APP_NAME: 'huh' }).application_name, 'huh', 'the server keeps its own name');
});
