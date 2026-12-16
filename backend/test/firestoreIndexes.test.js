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
  // Every `.js` under backend/src, subdirectories included. It used to read the top level only, which
  // was complete until the admin routes moved into `src/routes/adminRoutes.js`: a `collectionId:` in a
  // subdirectory was then not audited at all, and the guard's own count could not tell that apart from
  // "nothing to see". Recursing is what keeps the closed-list rule below honest, because an exception
  // can only be stale if the site it names was seen.
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.js')) out.push({ file: path.slice(repo.length + 1), text: readFileSync(path, 'utf8') });
    }
  };
  walk(join(repo, 'backend', 'src'));
  return out;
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
 * A value written as a literal in any of the three quoting styles, or as a CONSTANT name.
 *
 * One fragment for every field, so no field can be left single-quote-only: `orderByFieldPath` and
 * `orderDirection` were, and a double-quoted pair then read as a two-field query that matched the
 * single-field index - a green guard over a query that would answer FAILED_PRECONDITION.
 *
 * Four capture groups per value: single, double, template literal, then the constant name. The
 * backreference form the first version used tied the second literal's quote to the first one's, so
 * mixed quoting inside one call did not parse at all.
 */
const valuePattern = (constantSuffix) => `(?:'([^']*)'|"([^"]*)"|\`([^\`]*)\`|([A-Z][A-Z0-9_]*${constantSuffix}))`;

/** The literal or the constant's value, or null when a constant name is not declared anywhere. */
function valueOf(m, base, constants) {
  const literal = m[base] ?? m[base + 1] ?? m[base + 2];
  if (literal !== undefined) return literal;
  const constant = m[base + 3];
  return constant ? constants.get(constant) : null;
}

/**
 * Every collection-group query in the given sources, with the file and line it came from.
 * A `collectionId`/`fieldPath` pair handed to querySubcollectionPaths is skipped: it reads one
 * account's own subcollection, which Firestore serves from the automatic indexes.
 */
function backendCollectionGroupQueries(sources = backendSources()) {
  const texts = sources.map((s) => s.text);
  const collections = constantMap(texts, /const\s+([A-Z][A-Z0-9_]*_COLLECTION)\s*=\s*'([^']+)'/g);
  const fields = constantMap(texts, /const\s+([A-Z][A-Z0-9_]*_FIELD)\s*=\s*'([^']+)'/g);
  const pair = new RegExp(
    `collectionId:\\s*${valuePattern('_COLLECTION')}\\s*,\\s*fieldPath:\\s*${valuePattern('_FIELD')}`,
    'g'
  );
  const orderBy = new RegExp(`orderByFieldPath:\\s*${valuePattern('_FIELD')}`);
  const direction = new RegExp(`orderDirection:\\s*${valuePattern('')}`);
  const out = [];
  for (const { file, text } of sources) {
    const lineOf = (index) => text.slice(0, index).split('\n').length;
    const subcollection = subcollectionRanges(text);
    for (const m of text.matchAll(pair)) {
      const where = `${file}:${lineOf(m.index)}`;
      const collectionName = m[4];
      const fieldName = m[8];
      const collection = valueOf(m, 1, collections);
      const field = valueOf(m, 5, fields);
      assert.ok(collection, `unknown collection constant ${collectionName} in ${where}`);
      assert.ok(field, `unknown field constant ${fieldName} in ${where}`);
      // The pair is a subcollection read only when it sits inside a querySubcollectionPaths(...)
      // call, so the call's own argument list is what is checked, not a window of characters
      // around it: an unrelated call in the same window used to skip a real collection-group query.
      if (subcollection.some(([start, end]) => m.index >= start && m.index < end)) continue;
      // The order belongs to the same call, so the window stops at the next pair rather than after
      // a fixed number of characters: a fixed window reached into the call below and hid a missing
      // composite index by reading its neighbour's order.
      const nextPair = text.indexOf('collectionId:', m.index + 1);
      const after = text.slice(m.index, nextPair === -1 ? text.length : nextPair);
      const orderMatch = after.match(orderBy);
      const orderValue = orderMatch ? valueOf(orderMatch, 1, fields) : null;
      if (orderMatch && !orderValue) {
        assert.fail(`unknown order constant ${orderMatch[4]} in ${where}`);
      }
      const directionMatch = after.match(direction);
      const directionValue = directionMatch ? valueOf(directionMatch, 1, new Map()) : null;
      out.push({
        collection,
        collectionGroup: collection,
        field,
        order: orderValue,
        direction: directionValue ? String(directionValue).toUpperCase() : 'ASCENDING',
        scope: 'COLLECTION_GROUP',
        where
      });
    }
  }
  return out;
}

/**
 * Every `collectionId:` in backend/src, matched or not.
 *
 * The parser can only fail on a shape it understands. A query written in a style it does not
 * understand is not reported at all, so the count is what makes the guard fail closed: every
 * occurrence must either be parsed as a query or be one of the named exceptions below. A new style
 * then fails as "unparsed" instead of passing as "nothing to see".
 */
const COLLECTION_ID_EXCEPTIONS = [
  {
    where: 'backend/src/routes/adminRoutes.js',
    line: "collectionId: 'content_purge_queue',",
    why: 'listDocuments over the purge queue with a field mask and no fieldPath: a listing of one small operator collection, served by the automatic indexes. It was server.js:3935 before the admin routes moved out of server.js'
  },
  {
    where: 'backend/src/contentRetention.js',
    line: 'collectionId: failure.collectionId,',
    why: 'not a query: this writes the failed collection\'s name into a retry row so the scrub can finish later'
  },
  {
    where: 'backend/src/accountDocuments.js',
    line: 'collectionId: `users/${safeUid}/${sub}`,',
    why: 'listDocuments over one account\'s own subcollection: no fieldPath, served by the automatic indexes'
  },
  {
    where: 'backend/src/friendCleanup.js',
    line: 'collectionId: `users/${safeUid}/friends`,',
    why: 'listDocuments over one account\'s own subcollection: no fieldPath, served by the automatic indexes'
  },
  {
    where: 'backend/src/firebaseAdminBridge.js',
    line: "return this.customTransport('firestore:listDocuments', { collectionId: collection, fieldPaths, pageSize, pageToken });",
    why: 'the bridge\'s own listDocuments call, fieldPaths plural: a document listing, not a query'
  },
  {
    where: 'backend/src/identityScrub.js',
    line: 'collectionId: IDENTITY_SCRUB_COLLECTION,',
    why: 'the same listDocuments shape as the bridge call, fieldPaths plural'
  },
  {
    where: 'backend/src/firebaseAdminBridge.js',
    line: "from: [{ collectionId: 'messages' }],",
    why: 'a raw structuredQuery inside one chat document (COLLECTION scope), served by messages [senderId ASC, timestamp DESC]'
  },
  {
    where: 'backend/src/contentRetention.js',
    line: '*             queryFailures: Array<{ collectionId: string, fieldPath: string, reason: string, error: string }> }}',
    why: 'a JSDoc type, not a query'
  }
];

function collectionIdAudit(sources = backendSources()) {
  const texts = sources.map((s) => s.text);
  const pair = new RegExp(
    `collectionId:\\s*${valuePattern('_COLLECTION')}\\s*,\\s*fieldPath:\\s*${valuePattern('_FIELD')}`,
    'g'
  );
  const matched = [];
  const unparsed = [];
  for (const { file, text } of sources) {
    const lines = text.split('\n');
    const matchedLines = new Set([...text.matchAll(pair)].map((m) => text.slice(0, m.index).split('\n').length));
    for (const m of text.matchAll(/collectionId:/g)) {
      const line = text.slice(0, m.index).split('\n').length;
      if (matchedLines.has(line)) matched.push(`${file}:${line}`);
      else unparsed.push({ where: file, line: lines[line - 1].trim(), at: `${file}:${line}` });
    }
  }
  return { total: matched.length + unparsed.length, matched, unparsed };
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

test('every collectionId in backend/src is a parsed query or a named exception', () => {
  const audit = collectionIdAudit();
  assert.ok(audit.total >= 17, `expected to find the collectionId sites, found ${audit.total}`);
  const unexpected = audit.unparsed.filter(
    (site) => !COLLECTION_ID_EXCEPTIONS.some((exception) => exception.where === site.where && exception.line === site.line)
  );
  assert.deepEqual(
    unexpected.map((site) => `${site.at} ${site.line}`),
    [],
    'a collectionId the guard cannot read is a query it is not checking: parse it, or name it as an exception with the reason it needs no composite index'
  );
  // The exceptions are a closed list: one that no longer matches a real line is a stale reason, and
  // the next reader would trust it.
  for (const exception of COLLECTION_ID_EXCEPTIONS) {
    assert.ok(
      audit.unparsed.some((site) => site.where === exception.where && site.line === exception.line),
      `the exception for ${exception.where} no longer matches a line in the source`
    );
  }
});

test('the guard reads any quoting style, and fails closed on one it does not', () => {
  const sources = [{
    file: 'backend/src/probe.js',
    text: [
      'const PROBE_COLLECTION = \'unindexed\';',
      'const PROBE_FIELD = \'firstField\';',
      "queryCollectionGroup({ collectionId: 'unindexed', fieldPath: 'firstField', orderByFieldPath: 'createdAt', orderDirection: 'DESC' });",
      'queryCollectionGroup({ collectionId: "unindexed", fieldPath: "secondField", orderByFieldPath: "createdAt", orderDirection: "DESC" });',
      'queryCollectionGroup({ collectionId: `unindexed`, fieldPath: `thirdField`, orderByFieldPath: `createdAt`, orderDirection: `DESC` });'
    ].join('\n')
  }];
  const queries = backendCollectionGroupQueries(sources);
  assert.equal(queries.length, 3, 'all three quoting styles are read');
  assert.deepEqual(queries.map((q) => q.field), ['firstField', 'secondField', 'thirdField']);
  // A two-field query is not a one-field query: each of these needs a composite index that does not
  // exist, and the single-field index must not satisfy it.
  const missing = missingIndexes(queries);
  assert.equal(missing.length, 3, `every quoting style is checked against the index file: ${JSON.stringify(missing)}`);
  for (const query of queries) {
    assert.equal(query.order, 'createdAt');
    assert.equal(query.direction, 'DESC');
  }

  // A style the parser does not understand must be caught by the count, not pass as nothing to see.
  const withUnknown = [{
    file: 'backend/src/probe.js',
    text: `${sources[0].text}\nqueryCollectionGroup({ collectionId: someCollectionVariable, fieldPath: 'fourthField' });`
  }];
  const audit = collectionIdAudit(withUnknown);
  assert.equal(audit.total, 4);
  assert.equal(audit.unparsed.length, 1, 'the unparsed site is reported instead of being skipped');
  assert.match(audit.unparsed[0].line, /someCollectionVariable/);
});
