// The database schema is stated twice: backend/migrations/ is what a deploy applies, and
// backend/sql/schema.sql is the parity reference (docs/DEPLOY_RUNBOOK.md). Three tests compared the
// two by name - a table, a column, an index - and one compared a column's default and nullability.
// None of them compared a column's *type*. A migration that creates `coins INTEGER` where
// schema.sql says `coins BIGINT`, or `VARCHAR(64)` where it says `VARCHAR(255)`, passed every check
// in this suite: the column exists in both files, so it is not missing, and nothing read what it
// was declared as. On a fresh database that is the difference between a query that runs and one
// that fails, and no check would have said a word.
//
// This file compares what the two statements of the schema actually say, per table and per column:
// type (including length, precision and scale), nullability and default, in both directions - a
// column only one of the two files has is drift too. The migrations are replayed in filename order
// into a model of the final schema, so a column a later migration alters is compared as it ends up,
// not as it started: migration 048 widens four coin columns to BIGINT, and schema.sql describes the
// widened type.
//
// Two halves:
//   * the model comparison runs in the `backend` job on every pull request, with no database;
//   * the Postgres half builds both databases on a real server and compares what the server says,
//     which is the only way to see DDL a model cannot read (a DO block, a trigger) and the proof
//     that the model is not blind. It skips without AUDIT_PG_URL, like the other database tests.
//
// It found one disagreement the name-based checks could not see, and this change closes it rather
// than recording it: schema.sql declared economy_config.min_platform_percent without the CHECK
// migration 019 adds to it, so a database built from schema.sql could hold a commission floor the
// migrations' database refuses. The constraint is in schema.sql now, and KNOWN_GAPS below is empty.
// It stays as the mechanism for a difference somebody decides to live with, guarded so that an
// entry cannot land in it without saying why.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { columnDrift, migrationModel, normaliseDefault, normaliseType } from './helpers/schemaModel.js';
import { closePoolAndDropDatabase } from './helpers/pgTeardown.js';

const backend = fileURLToPath(new URL('..', import.meta.url));
const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

/**
 * Differences between the two files that are real and known, one entry per difference, each with
 * the direction it runs in and why it is here. Empty: the one difference this test found was a gap
 * in schema.sql - the CHECK migration 019 adds to economy_config.min_platform_percent - and it is
 * fixed in the same change that added this test.
 *
 * An entry is not an exemption. The test fails if the difference it names is gone (the gap was
 * fixed, so remove the entry), fails on any difference that is not listed, and fails on an entry
 * that does not say why it is there.
 */
const KNOWN_GAPS = [];

/** The entries in KNOWN_GAPS that do not say why the difference is acceptable. */
export function unexplainedGaps(gaps = KNOWN_GAPS) {
  return gaps
    .filter((gap) => typeof gap.note !== 'string' || gap.note.trim() === '')
    .map((gap) => `${gap.kind}|${gap.table}|${gap.name}`);
}

const cloneModel = (model) => structuredClone(model);

test('every column has the same type, nullability and default in both files', () => {
  const drift = columnDrift();
  assert.deepEqual(drift, [], `schema.sql disagrees with the migrations:\n  ${drift.join('\n  ')}`);
});

test('the comparison catches a changed type, a changed length, a nullability and a default', () => {
  // The comparison above is only worth its green when it can go red, and it has to go red on the
  // drift that motivated it - a type - and not only on the two it already knew about. Each case
  // mutates the real model of the migrations and requires the drift to be named exactly. The
  // reference side is a clone of the same model, so this test does not depend on schema.sql
  // matching today: it is about the comparison, not about the files.
  const reference = cloneModel(migrationModel());
  const cases = [
    {
      what: 'a column created with the wrong type',
      mutate: (model) => { model.get('users').get('uid').type = 'integer'; },
      expected: ['users.uid type: schema.sql=text migrations=integer']
    },
    {
      what: 'a numeric column with the wrong scale',
      mutate: (model) => { model.get('economy_config').get('coin_transfer_coins_per_usd').type = 'numeric(12,2)'; },
      expected: ['economy_config.coin_transfer_coins_per_usd type: schema.sql=integer migrations=numeric(12,2)']
    },
    {
      what: 'a NOT NULL dropped in one file',
      mutate: (model) => { model.get('users').get('display_name').notNull = false; },
      expected: ['users.display_name nullability: schema.sql=NOT NULL migrations=nullable']
    },
    {
      what: 'a default changed in one file',
      mutate: (model) => { model.get('economy_config').get('daily_free_reward_cap_coins').defaultValue = '25'; },
      expected: ['economy_config.daily_free_reward_cap_coins default: schema.sql=30 migrations=25']
    },
    {
      what: 'a column only one file has',
      mutate: (model) => { model.get('users').delete('dob'); },
      expected: ['users.dob: only schema.sql has it (text)']
    }
  ];
  for (const { what, mutate, expected } of cases) {
    const migrations = cloneModel(migrationModel());
    mutate(migrations);
    assert.deepEqual(columnDrift(cloneModel(reference), migrations), expected, `not caught: ${what}`);
  }
});

test('an entry in KNOWN_GAPS has to say why it is there', () => {
  // The list is empty today. An escape hatch with nothing in it is fine; one that takes an entry
  // without a reason is how a drift test turns into noise and gets ignored.
  assert.deepEqual(unexplainedGaps([]), []);
  assert.deepEqual(
    unexplainedGaps([{ kind: 'constraint', table: 't', name: 'c', onlyIn: 'migrations' }]),
    ['constraint|t|c']
  );
  assert.deepEqual(unexplainedGaps([{ kind: 'constraint', table: 't', name: 'c', note: '   ' }]), ['constraint|t|c']);
  assert.deepEqual(
    unexplainedGaps([{ kind: 'index', table: 't', name: 'i', onlyIn: 'schema', note: 'read by a report no migration owns' }]),
    []
  );
});

test('the migrations and schema.sql build the same schema on a real server', { skip, timeout: 180_000 }, async () => {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const stamp = `${process.pid}_${Date.now().toString(36)}`;
  const names = { migrations: `huh_parity_mig_${stamp}`, schema: `huh_parity_schema_${stamp}` };
  // The CI URL carries a host; a local one may be a unix socket with the database in the path, so
  // the name replaces the last path segment rather than going through the URL parser.
  const urlFor = (name) => {
    const [base, query] = URL_DB.split('?');
    const slash = base.lastIndexOf('/');
    const root = slash > base.indexOf('//') + 1 ? base.slice(0, slash + 1) : `${base}/`;
    return `${root}${name}${query ? `?${query}` : ''}`;
  };
  let migrationPool = null;
  let schemaClient = null;
  try {
    for (const name of Object.values(names)) {
      await admin.query(`DROP DATABASE IF EXISTS ${name}`);
      await admin.query(`CREATE DATABASE ${name}`);
    }
    await admin.end();

    // One database is what a deploy produces: the migration set, in order, and nothing else.
    const { runMigrations } = await import('../src/migrator.js');
    migrationPool = new pg.Pool({ connectionString: urlFor(names.migrations), max: 4 });
    const run = await runMigrations(migrationPool);
    assert.equal(run.skipped.length, 0, 'every migration applies to the empty database');

    // The other is what the reference file claims: schema.sql, on an empty database.
    schemaClient = new pg.Client({ connectionString: urlFor(names.schema) });
    await schemaClient.connect();
    await schemaClient.query(readFileSync(join(backend, 'sql', 'schema.sql'), 'utf8'));

    const columnsOf = async (client) => {
      const result = await client.query(`
        SELECT c.relname AS "table", a.attname AS "column",
               format_type(a.atttypid, a.atttypmod) AS "type",
               a.attnotnull AS "not_null",
               a.attgenerated AS "generated",
               pg_get_expr(d.adbin, d.adrelid) AS "default"
          FROM pg_attribute a
          JOIN pg_class c ON c.oid = a.attrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
          LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
         WHERE n.nspname = 'public' AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
           AND c.relname <> 'schema_migrations'
         ORDER BY 1, 2`);
      const model = new Map();
      for (const row of result.rows) {
        if (!model.has(row.table)) model.set(row.table, new Map());
        model.get(row.table).set(row.column, {
          type: normaliseType(row.type),
          notNull: row.not_null,
          // A generated column's expression is stored as its default; the files' GENERATED clause
          // is what the model records, so the expression is not compared as a default.
          defaultValue: row.generated ? null : row.default
        });
      }
      return model;
    };

    const objectsOf = async (client) => {
      // One client, so these run in order: pg's client is a single connection, and a concurrent
      // query on it is deprecated in pg 8 and removed in pg 9.
      const indexes = await client.query("SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'");
      const constraints = await client.query("SELECT conrelid::regclass::text AS tbl, conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE connamespace = 'public'::regnamespace");
      const triggers = await client.query('SELECT event_object_table, trigger_name, action_statement FROM information_schema.triggers');
      const map = new Map();
      for (const row of indexes.rows) map.set(`index|${row.tablename}|${row.indexname}`, row.indexdef);
      for (const row of constraints.rows) map.set(`constraint|${row.tbl}|${row.conname}`, row.def);
      for (const row of triggers.rows) map.set(`trigger|${row.event_object_table}|${row.trigger_name}`, row.action_statement);
      return map;
    };

    const migrationDb = await columnsOf(migrationPool);
    const schemaDb = await columnsOf(schemaClient);

    // 1. The two databases agree, column by column. This is the comparison the whole file exists
    //    for, and it is read from the server rather than from a model, so nothing in the DDL can
    //    hide from it.
    const columnDifferences = [];
    for (const table of [...new Set([...migrationDb.keys(), ...schemaDb.keys()])].sort()) {
      const fromMigrations = migrationDb.get(table);
      const fromSchema = schemaDb.get(table);
      if (!fromMigrations || !fromSchema) {
        columnDifferences.push(`table ${table}: migrations=${Boolean(fromMigrations)} schema.sql=${Boolean(fromSchema)}`);
        continue;
      }
      for (const column of [...new Set([...fromMigrations.keys(), ...fromSchema.keys()])].sort()) {
        const a = fromMigrations.get(column);
        const b = fromSchema.get(column);
        if (!a || !b) {
          columnDifferences.push(`${table}.${column}: ${a ? 'missing from schema.sql' : 'only schema.sql has it'}`);
          continue;
        }
        if (a.type !== b.type) columnDifferences.push(`${table}.${column} type: migrations=${a.type} schema.sql=${b.type}`);
        if (Boolean(a.notNull) !== Boolean(b.notNull)) {
          columnDifferences.push(`${table}.${column} nullability: migrations=${a.notNull} schema.sql=${b.notNull}`);
        }
        if (normaliseDefault(a.defaultValue) !== normaliseDefault(b.defaultValue)) {
          columnDifferences.push(`${table}.${column} default: migrations=${a.defaultValue} schema.sql=${b.defaultValue}`);
        }
      }
    }
    assert.deepEqual(columnDifferences, [], `the two databases differ:\n  ${columnDifferences.join('\n  ')}`);

    // 2. The model the every-pull-request half reads describes the same database the migrations
    //    build. Without this, a DDL form the model cannot read would make that half quietly compare
    //    fewer columns instead of failing, and a green run would mean less than it says.
    const modelDrift = [];
    const modelOfMigrations = migrationModel();
    for (const [table, columns] of migrationDb) {
      const modelled = modelOfMigrations.get(table);
      if (!modelled) {
        modelDrift.push(`table ${table}: in the database, not in the model`);
        continue;
      }
      for (const [column, facts] of columns) {
        const inModel = modelled.get(column);
        if (!inModel) {
          modelDrift.push(`${table}.${column}: in the database, not in the model`);
          continue;
        }
        if (inModel.type !== facts.type) modelDrift.push(`${table}.${column} type: model=${inModel.type} database=${facts.type}`);
        if (Boolean(inModel.notNull) !== Boolean(facts.notNull)) {
          modelDrift.push(`${table}.${column} nullability: model=${inModel.notNull} database=${facts.notNull}`);
        }
        if (normaliseDefault(inModel.defaultValue) !== normaliseDefault(facts.defaultValue)) {
          modelDrift.push(`${table}.${column} default: model=${inModel.defaultValue} database=${facts.defaultValue}`);
        }
      }
    }
    assert.deepEqual(modelDrift, [], `the model does not describe the migrations' database:\n  ${modelDrift.join('\n  ')}`);

    assert.deepEqual(unexplainedGaps(), [], 'a KNOWN_GAPS entry has to say why the difference is acceptable');

    // 3. Everything else the server builds - indexes, constraints, triggers - is compared the same
    //    way, with the differences named in KNOWN_GAPS instead of excused. The list is empty: the
    //    two databases carry the same 130 constraints.
    const migrationObjects = await objectsOf(migrationPool);
    const schemaObjects = await objectsOf(schemaClient);
    const differences = [];
    for (const key of [...new Set([...migrationObjects.keys(), ...schemaObjects.keys()])].sort()) {
      const inMigrations = migrationObjects.get(key);
      const inSchema = schemaObjects.get(key);
      if (inMigrations !== undefined && inSchema !== undefined) {
        if (inMigrations !== inSchema) differences.push({ key, onlyIn: null, note: `${inMigrations} vs ${inSchema}` });
        continue;
      }
      differences.push({ key, onlyIn: inMigrations !== undefined ? 'migrations' : 'schema' });
    }
    const unmatched = [...KNOWN_GAPS];
    const unexpected = [];
    for (const difference of differences) {
      const [, table, name] = difference.key.split('|');
      const known = unmatched.findIndex(
        (gap) => difference.key.startsWith(`${gap.kind}|`) && gap.table === table && gap.name === name
          && (difference.onlyIn === null || difference.onlyIn === gap.onlyIn)
      );
      if (known >= 0) unmatched.splice(known, 1);
      else unexpected.push(`${difference.key}${difference.onlyIn ? ` (only in ${difference.onlyIn})` : ''} ${difference.note || ''}`);
    }
    assert.deepEqual(unexpected, [], `schema.sql and the migrations build different objects:\n  ${unexpected.join('\n  ')}`);
    assert.deepEqual(
      unmatched.map((gap) => `${gap.kind}|${gap.table}|${gap.name}`),
      [],
      'these KNOWN_GAPS entries name a difference that no longer exists: the gap was fixed, so remove the entry'
    );
  } finally {
    // The admin connection was closed before the databases were used; reopen only to drop them.
    const cleanup = new pg.Client({ connectionString: URL_DB });
    await cleanup.connect().catch(() => {});
    await closePoolAndDropDatabase({ admin: cleanup, pool: migrationPool, name: names.migrations }).catch(() => {});
    if (schemaClient) await schemaClient.end().catch(() => {});
    await closePoolAndDropDatabase({ admin: cleanup, pool: null, name: names.schema }).catch(() => {});
    await cleanup.end().catch(() => {});
  }
});
