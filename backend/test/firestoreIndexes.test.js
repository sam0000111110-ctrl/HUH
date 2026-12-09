import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

// A missing Firestore index is invisible to every other check in this repo: the emulator builds
// indexes on demand, so a rules or integration test passes, and production answers the same read
// with FAILED_PRECONDITION. The private chat thread shipped that way once, and the friend-request
// cap answered FAILED_PRECONDITION for so long that the caller read it as "no count available" and
// the ceiling silently did not exist. This test reads the queries out of the source and fails when
// one of them has no index in firestore.indexes.json, naming the query and the file and line it
// came from. There is no allowlist: a query that cannot be indexed is the thing to fix.
//
// Two kinds of query are read:
//   - backend/src/*.js: collection-group reads, which always need a composite index when they
//     filter on one field. A pair passed to querySubcollectionPaths is a read inside one account's
//     own subcollection and needs no composite index, so it is not a collection-group query.
//   - app/**/*.kt: the Android client's own queries. A query that both filters and orders needs a
//     composite index; two equality filters with no order do not (Firestore merges the automatic
//     single-field indexes), and an order alone does not either.

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');
const indexes = JSON.parse(readFileSync(join(repo, 'firestore.indexes.json'), 'utf8'));
const entries = indexes.indexes || [];

const scopeOf = (entry) => String(entry.queryScope || '').toUpperCase();
const fieldsOf = (entry) => entry.fields || [];
const orderOf = (field) => String(field.order || field.arrayConfig || '').toUpperCase();

/** `NAME = 'value'` constants, declared in one module and imported by another. */
function constantMap(texts, pattern) {
  const out = new Map();
  for (const text of texts) for (const m of text.matchAll(pattern)) out.set(m[1], m[2]);
  return out;
}

function backendSources() {
  const dir = join(repo, 'backend', 'src');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.js'))
    .sort()
    .map((file) => ({ file: `backend/src/${file}`, text: readFileSync(join(dir, file), 'utf8') }));
}

/** The argument-list ranges of every `querySubcollectionPaths(...)` call in one file. */
function subcollectionRanges(text) {
  const ranges = [];
  const needle = 'querySubcollectionPaths(';
  let from = 0;
  for (;;) {
    const at = text.indexOf(needle, from);
    if (at === -1) break;
    let depth = 1;
    let i = at + needle.length;
    for (; i < text.length && depth > 0; i += 1) {
      if (text[i] === '(') depth += 1;
      else if (text[i] === ')') depth -= 1;
    }
    ranges.push([at, i]);
    from = i;
  }
  return ranges;
}

/**
 * Every collection-group query in backend/src, with the file and line it came from.
 * A `collectionId`/`fieldPath` pair handed to querySubcollectionPaths is skipped: it reads one
 * account's own subcollection, which Firestore serves from the automatic indexes.
 */
function backendCollectionGroupQueries() {
  const sources = backendSources();
  const texts = sources.map((s) => s.text);
  const collections = constantMap(texts, /const\s+([A-Z][A-Z0-9_]*_COLLECTION)\s*=\s*'([^']+)'/g);
  const fields = constantMap(texts, /const\s+([A-Z][A-Z0-9_]*_FIELD)\s*=\s*'([^']+)'/g);
  // ', " and ` literals all count: lint is not a guard, and a collection name is a collection name
  // however it was quoted.
  const quoted = /(['"`])([^'"`]+)\1/;
  const pair = /collectionId:\s*(?:(['"`])([^'"`]+)\1|([A-Z][A-Z0-9_]*_COLLECTION))\s*,\s*fieldPath:\s*(?:(['"`])([^'"`]+)\1|([A-Z][A-Z0-9_]*_FIELD))/g;
  const out = [];
  for (const { file, text } of sources) {
    const lineOf = (index) => text.slice(0, index).split('\n').length;
    const subcollection = subcollectionRanges(text);
    for (const m of text.matchAll(pair)) {
      const where = `${file}:${lineOf(m.index)}`;
      const collection = m[2] || collections.get(m[3]);
      const field = m[5] || fields.get(m[6]);
      assert.ok(collection, `unknown collection constant ${m[3]} in ${where}`);
      assert.ok(field, `unknown field constant ${m[6]} in ${where}`);
      // The pair is a subcollection read only when it sits inside a querySubcollectionPaths(...)
      // call, so the call's own argument list is what is checked, not a window of characters
      // around it: an unrelated call in the same window used to skip a real collection-group query.
      if (subcollection.some(([start, end]) => m.index >= start && m.index < end)) continue;
      const after = text.slice(m.index, m.index + 500);
      const orderMatch = after.match(/orderByFieldPath:\s*(?:'([^']+)'|([A-Z][A-Z0-9_]*_FIELD))/);
      if (orderMatch && !orderMatch[1] && !fields.get(orderMatch[2])) {
        assert.fail(`unknown order constant ${orderMatch[2]} in ${where}`);
      }
      const directionMatch = after.match(/orderDirection:\s*'([A-Z]+)'/);
      out.push({
        collection,
        collectionGroup: collection,
        field,
        order: orderMatch ? orderMatch[1] || fields.get(orderMatch[2]) : null,
        direction: directionMatch ? directionMatch[1] : 'ASCENDING',
        scope: 'COLLECTION_GROUP',
        where
      });
    }
  }
  return out;
}

function kotlinFiles(dir = join(repo, 'app', 'src')) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...kotlinFiles(path));
    else if (name.endsWith('.kt')) out.push(path);
  }
  return out.sort();
}

/**
 * Every Android query that filters and orders, read out of the client source. A fluent call chain
 * is joined back into one statement first, because the chain is written across lines.
 */
function appQueries() {
  const out = [];
  for (const path of kotlinFiles()) {
    const rel = path.slice(repo.length + 1);
    const lines = readFileSync(path, 'utf8').split('\n');
    const statements = [];
    let current = null;
    lines.forEach((line, i) => {
      if (/^\s*\./.test(line) && current) current.text += line;
      else {
        current = { text: line, line: i + 1 };
        statements.push(current);
      }
    });
    for (const statement of statements) {
      if (!/\.orderBy\(/.test(statement.text)) continue;
      const filters = [...statement.text.matchAll(/where(ArrayContains|EqualTo|In|GreaterThan|LessThan)\(\s*"([^"]+)"/g)];
      if (filters.length === 0) continue;
      const collections = [...statement.text.matchAll(/\.collection\(\s*"([^"]+)"/g)].map((m) => m[1]);
      assert.ok(collections.length > 0, `${rel}:${statement.line} filters and orders without naming a collection`);
      const order = statement.text.match(/\.orderBy\(\s*"([^"]+)"/);
      out.push({
        collectionGroup: collections[collections.length - 1],
        collectionPath: collections.join('/'),
        field: filters[0][2],
        arrayConfig: filters[0][1] === 'ArrayContains' ? 'CONTAINS' : null,
        extraFilters: filters.slice(1).map((m) => m[2]),
        order: order ? order[1] : null,
        direction: (/Query\.Direction\.(ASCENDING|DESCENDING)/.exec(statement.text) || [])[1] || 'ASCENDING',
        scope: 'COLLECTION',
        where: `${rel}:${statement.line}`
      });
    }
  }
  return out;
}

/** The index a query needs, as it has to appear in firestore.indexes.json. */
function wantedEntry(query) {
  const fields = [{ fieldPath: query.field }];
  if (query.arrayConfig) fields[0].arrayConfig = query.arrayConfig;
  else fields[0].order = 'ASCENDING';
  for (const extra of query.extraFilters || []) fields.push({ fieldPath: extra, order: 'ASCENDING' });
  if (query.order) fields.push({ fieldPath: query.order, order: query.direction });
  return { collectionGroup: query.collectionGroup, queryScope: query.scope, fields };
}

function describeEntry(entry) {
  const fields = fieldsOf(entry).map((f) => `${f.fieldPath} ${orderOf(f)}`).join(', ');
  return `${entry.collectionGroup} (${scopeOf(entry)}) [${fields}]`;
}

/** An entry that serves the query: same group and scope, and the query's fields as its prefix. */
function serves(entry, query) {
  if (entry.collectionGroup !== query.collectionGroup) return false;
  if (scopeOf(entry) !== query.scope) return false;
  const wanted = wantedEntry(query).fields;
  const have = fieldsOf(entry);
  if (have.length !== wanted.length) return false;
  return wanted.every((f, i) => have[i].fieldPath === f.fieldPath
    && orderOf(have[i]) === String(f.order || f.arrayConfig).toUpperCase());
}

function missingIndexes(queries) {
  const missing = [];
  for (const query of queries) {
    if (entries.some((entry) => serves(entry, query))) continue;
    const entry = wantedEntry(query);
    missing.push(`${query.where} ${query.collectionPath || query.collection} needs ${JSON.stringify(entry)}`);
  }
  return missing;
}

test('every collection-group query in the backend has an index to run on', () => {
  const queries = backendCollectionGroupQueries();
  assert.ok(queries.length >= 6, `expected to find the collection-group queries, found ${queries.length}`);
  assert.deepEqual(missingIndexes(queries), [], 'firestore.indexes.json is missing an index:');
});

test('every filtering, ordering query in the Android client has an index to run on', () => {
  const queries = appQueries();
  assert.ok(queries.length >= 1, `expected to find the client queries, found ${queries.length}`);
  assert.deepEqual(missingIndexes(queries), [], 'firestore.indexes.json is missing an index:');
});

test('the query catalogue the app ships with agrees with firestore.indexes.json', () => {
  const { SHAPES, requiredIndex, sameIndex, entryFor } = createRequire(import.meta.url)(join(repo, 'query-indexes.js'));
  const missing = SHAPES
    .map((shape) => ({ shape, index: requiredIndex(shape) }))
    .filter(({ index }) => index && !entries.some((entry) => sameIndex(entry, entryFor(index))))
    .map(({ shape, index }) => `${shape.label} (${shape.source}) needs ${JSON.stringify(entryFor(index))}`);
  assert.deepEqual(missing, [], 'query-indexes.js lists a query with no index:');
});

test('the indexes file is wired into firebase.json', () => {
  const firebase = JSON.parse(readFileSync(join(repo, 'firebase.json'), 'utf8'));
  const block = (firebase.firestore || []).find((f) => f.database === '(default)') || (firebase.firestore || [])[0];
  assert.ok(block, 'firebase.json has no firestore block');
  assert.equal(block.indexes, 'firestore.indexes.json');
});
