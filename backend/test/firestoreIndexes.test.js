import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// The retention, deletion and paid-media cleanup code reads across subcollections with
// collection-group queries. Firestore does not create collection-group indexes on its own: without
// one, the query fails on the real project with FAILED_PRECONDITION and the cleanup silently does
// nothing. This test reads the queries out of the source and fails when one of them has no index
// in firestore.indexes.json, so the file cannot drift away from the code.

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');
const sources = [
  'backend/src/contentRetention.js',
  'backend/src/contentPurge.js',
  'backend/src/paidMediaRetention.js',
  'backend/src/paidMediaRefundRevoke.js'
].map((rel) => ({ rel, text: readFileSync(join(repo, rel), 'utf8') }));

/** Collection-name constants declared in the retention code, e.g. MESSAGE_COLLECTION = 'messages'. */
function constants(text) {
  const out = new Map();
  for (const m of text.matchAll(/const\s+([A-Z][A-Z0-9_]*_COLLECTION)\s*=\s*'([^']+)'/g)) {
    out.set(m[1], m[2]);
  }
  return out;
}

/** Every (collection, field) pair the backend queries as a collection group. */
function queriedPairs() {
  const pairs = new Set();
  const names = new Map();
  for (const { text } of sources) for (const [k, v] of constants(text)) names.set(k, v);
  for (const { text } of sources) {
    for (const m of text.matchAll(/collectionId:\s*'([^']+)',\s*fieldPath:\s*'([^']+)'/g)) {
      pairs.add(`${m[1]}.${m[2]}`);
    }
    for (const m of text.matchAll(/collectionId:\s*([A-Z][A-Z0-9_]*_COLLECTION),\s*fieldPath:\s*'([^']+)'/g)) {
      const collection = names.get(m[1]);
      assert.ok(collection, `unknown collection constant ${m[1]}`);
      pairs.add(`${collection}.${m[2]}`);
    }
  }
  return pairs;
}

const indexes = JSON.parse(readFileSync(join(repo, 'firestore.indexes.json'), 'utf8'));
const collectionGroupFields = new Set(
  (indexes.indexes || [])
    .filter((i) => String(i.queryScope).toUpperCase() === 'COLLECTION_GROUP')
    .map((i) => `${i.collectionGroup}.${(i.fields || [])[0]?.fieldPath}`)
);

test('every collection-group query in the backend has an index to run on', () => {
  const pairs = queriedPairs();
  assert.ok(pairs.size >= 6, `expected to find the collection-group queries, found ${pairs.size}`);
  const missing = [...pairs].filter((p) => !collectionGroupFields.has(p)).sort();
  assert.deepEqual(missing, [], `firestore.indexes.json is missing: ${missing.join(', ')}`);
});

/** Every collection-group query that also asks for an order, with its field names resolved. */
function orderedQueries() {
  const text = readFileSync(join(repo, 'backend/src/paidMediaRefundRevoke.js'), 'utf8');
  const names = new Map();
  for (const m of text.matchAll(/const\s+([A-Z][A-Z0-9_]*_FIELD)\s*=\s*'([^']+)'/g)) names.set(m[1], m[2]);
  const out = [];
  for (const m of text.matchAll(/collectionId:\s*'([^']+)'[\s\S]{0,400}?fieldPath:\s*'([^']+)'[\s\S]{0,400}?orderByFieldPath:\s*(?:'([^']+)'|([A-Z][A-Z0-9_]*))/g)) {
    const order = m[3] || names.get(m[4]);
    assert.ok(order, `unknown order field constant ${m[4]}`);
    out.push({ collection: m[1], equality: m[2], order });
  }
  return out;
}

test('a collection-group query that orders has an index in the order it asks for', () => {
  // Firestore answers an equality-plus-order query only from a composite index with exactly those
  // fields in that order. A single-field entry is not enough, and the failure mode is
  // FAILED_PRECONDITION on the real project while every unit test passes.
  const queries = orderedQueries();
  assert.ok(queries.length >= 1, 'expected to find the ordered sweep query');
  for (const query of queries) {
    const match = (indexes.indexes || []).find((i) => String(i.queryScope).toUpperCase() === 'COLLECTION_GROUP'
      && i.collectionGroup === query.collection
      && (i.fields || [])[0]?.fieldPath === query.equality
      && (i.fields || [])[1]?.fieldPath === query.order);
    assert.ok(match, `firestore.indexes.json has no ${query.collection} collection-group index on (${query.equality}, ${query.order})`);
    assert.deepEqual(
      match.fields.map((f) => `${f.fieldPath}:${String(f.order).toUpperCase()}`),
      [`${query.equality}:ASCENDING`, `${query.order}:ASCENDING`],
      'the index fields are in the order the query asks for'
    );
  }
});

test('the indexes file is wired into firebase.json', () => {
  const firebase = JSON.parse(readFileSync(join(repo, 'firebase.json'), 'utf8'));
  const entry = (firebase.firestore || []).find((f) => f.database === '(default)') || (firebase.firestore || [])[0];
  assert.ok(entry, 'firebase.json has no firestore block');
  assert.equal(entry.indexes, 'firestore.indexes.json');
});
