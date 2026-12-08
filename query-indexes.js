// Every Firestore query the app runs, and the index it needs.
//
// A missing index is invisible to every other check in this repo: the emulator builds indexes on
// demand, so a rules or integration test passes, and production answers the same read with
// FAILED_PRECONDITION, which the app shows as a screen that does not load. The private chat thread
// shipped that way once - the rule was right, the query was right, the index was missing.
//
// A query needs a composite index when it orders by a field it does not filter on, or combines an
// array-contains with an order. Firestore merges the automatic single-field indexes for plain
// equality filters, so two equality filters with no orderBy need no entry, and an orderBy alone is
// served by the single-field index on that field. An entry for either would be noise nobody can
// tell from a real requirement.
const fs = require("node:fs");
const path = require("node:path");

const SHAPES = [
  {
    label: "private chat thread (participantIds array-contains + timestamp order)",
    source: "FirestoreChatService.kt:809-815",
    collection: "private_chats/{chatId}/messages",
    collectionGroup: "messages",
    scope: "COLLECTION",
    filters: [{ field: "participantIds", kind: "CONTAINS" }],
    orderBy: [{ field: "timestamp", direction: "ASCENDING" }]
  },
  {
    label: "match chat window (timestamp order, no filter)",
    source: "FirestoreChatService.kt:249-253",
    collection: "matches/{matchId}/messages",
    collectionGroup: "messages",
    scope: "COLLECTION",
    filters: [],
    orderBy: [{ field: "timestamp", direction: "ASCENDING" }]
  },
  {
    label: "stream messages window (timestamp order, no filter)",
    source: "FirestoreChatService.kt:364-368",
    collection: "streams/{streamId}/messages",
    collectionGroup: "messages",
    scope: "COLLECTION",
    filters: [],
    orderBy: [{ field: "timestamp", direction: "ASCENDING" }]
  },
  {
    label: "own messages in one private chat (senderId equality, no order)",
    source: "FirestoreChatService.kt:1039-1043",
    collection: "private_chats/{chatId}/messages",
    collectionGroup: "messages",
    scope: "COLLECTION",
    filters: [{ field: "senderId", kind: "EQUALITY" }],
    orderBy: []
  },
  {
    label: "incoming call ring (calleeId and status equality, no order)",
    source: "FirestoreCallSignalingService.kt:120-124",
    collection: "calls",
    collectionGroup: "calls",
    scope: "COLLECTION",
    filters: [{ field: "calleeId", kind: "EQUALITY" }, { field: "status", kind: "EQUALITY" }],
    orderBy: []
  }
];

/** The composite index a shape needs, or null when the automatic single-field index serves it. */
function requiredIndex(shape) {
  if (!shape.orderBy || shape.orderBy.length === 0) return null;
  const filterFields = new Set((shape.filters || []).map((f) => f.field));
  const ordered = shape.orderBy.filter((o) => !filterFields.has(o.field));
  if (ordered.length === 0) return null;
  // With no filter at all, or with only equality filters and no order, Firestore needs nothing extra.
  if ((shape.filters || []).length === 0 && shape.orderBy.length === 1) return null;
  const fields = [];
  for (const filter of shape.filters || []) {
    fields.push({ fieldPath: filter.field, order: 'ASCENDING' });
  }
  for (const order of shape.orderBy) {
    fields.push({ fieldPath: order.field, order: order.direction });
  }
  return { collectionGroup: shape.collectionGroup, queryScope: shape.scope, fields };
}

function sameIndex(a, b) {
  if (!a || !b) return false;
  if (a.collectionGroup !== b.collectionGroup || a.queryScope !== b.queryScope) return false;
  if ((a.fields || []).length !== (b.fields || []).length) return false;
  return (a.fields || []).every((field, i) => {
    const other = b.fields[i];
    return field.fieldPath === other.fieldPath
      && (field.order || '') === (other.order || '')
      && (field.arrayConfig || '') === (other.arrayConfig || '');
  });
}

/** The entry as it has to appear in firestore.indexes.json, with an array-contains written the way the file writes it. */
function entryFor(index) {
  const fields = index.fields.map((field) => {
    const shape = SHAPES.flatMap((s) => s.filters || []).find((f) => f.field === field.fieldPath && f.kind === 'CONTAINS');
    return shape
      ? { fieldPath: field.fieldPath, arrayConfig: 'CONTAINS' }
      : { fieldPath: field.fieldPath, order: field.order };
  });
  return { collectionGroup: index.collectionGroup, queryScope: index.queryScope, fields };
}

function describe(entry) {
  const fields = (entry.fields || [])
    .map((f) => `${f.fieldPath} ${f.arrayConfig ? f.arrayConfig : f.order}`)
    .join(', ');
  return `${entry.collectionGroup} (${entry.queryScope}) [${fields}]`;
}

function main() {
  const root = path.join(__dirname);
  const file = path.join(root, 'firestore.indexes.json');
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  const entries = parsed.indexes || [];
  const problems = [];
  let needed = 0;

  for (const shape of SHAPES) {
    const index = requiredIndex(shape);
    if (!index) {
      console.log(`ok       ${shape.label} - automatic single-field index`);
      continue;
    }
    needed += 1;
    const wanted = entryFor(index);
    if (entries.some((entry) => sameIndex(entry, wanted))) {
      console.log(`ok       ${shape.label} - ${describe(wanted)}`);
    } else {
      console.log(`MISSING  ${shape.label} - ${describe(wanted)}`);
      problems.push({ shape, wanted });
    }
  }

  if (problems.length > 0) {
    console.log(`\n${problems.length} query shape(s) have no index in firestore.indexes.json:`);
    for (const { shape, wanted } of problems) {
      console.log(`  collection group: ${wanted.collectionGroup}`);
      console.log(`  scope:            ${wanted.queryScope}`);
      console.log(`  fields:           ${(wanted.fields || []).map((f) => `${f.fieldPath} ${f.arrayConfig || f.order}`).join(', ')}`);
      console.log(`  missing entry:    ${JSON.stringify(wanted)}`);
      console.log(`  query:            ${shape.collection} (${shape.source})`);
    }
    console.log('\nAdd the entry to firestore.indexes.json, or the query answers FAILED_PRECONDITION in production.');
    process.exitCode = 1;
    return;
  }

  console.log(`\n${SHAPES.length} query shapes, ${needed} needing a composite index, all present`);
}

if (require.main === module) main();

module.exports = { SHAPES, requiredIndex, sameIndex, entryFor, describe };
