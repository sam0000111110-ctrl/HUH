import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// One null field the server sends can take a whole response with it: a non-null Kotlin field
// parsed from an explicit null throws JsonDataException and nothing in that payload reaches the
// screen. H27's second failure was exactly that (EarningsAvailabilityDto.availableEarningsCoins,
// PR #506), and it survived review because a default of 0 looks like a value.
//
// This check is deliberately narrow, and its edges are the point:
//
//   * It matches by field name, because nothing here can tell which object a line belongs to.
//     To keep that from drowning in noise it only looks at DISTINCTIVE field names: a name that
//     exactly one non-null field of a response DTO uses. A name shared by two DTOs is skipped
//     rather than guessed at.
//   * It flags three forms only: a literal null, a `|| null` / `?? null` fallback, and the same
//     with undefined. A bare optional chain (`entry?.token`) can also yield undefined and is NOT
//     flagged, and neither is a value passed straight through from a column, because whether that
//     column can be null is a question this check does not ask.
//   * It says nothing about a key a producer omits entirely. A non-null field WITH a default
//     survives omission (moshi uses the default); a non-null field with NO default does not, and
//     that class is not checked here.
//
// So a green run means "no distinctive non-null response field is assigned a null-producing
// expression outside this allowlist". It is not proof that every payload parses.
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DTO_FILES = [
  'app/src/main/java/com/example/data/remote/BackendPlatformApi.kt',
  'app/src/main/java/com/example/data/remote/BackendPlatformDtos.kt'
];

const dtoTexts = DTO_FILES.map((file) => fs.readFileSync(path.join(repo, file), 'utf8'));

function parseDtos(texts) {
  const dtos = new Map();
  for (const text of texts) {
    for (const m of text.matchAll(/data class (\w+)\s*\(([\s\S]*?)\)\s*(?::|\{|\n)/g)) {
      const fields = [];
      for (const f of m[2].matchAll(/val (\w+):\s*([^=\n,]+?)\s*(?:=\s*([^,\n]+))?\s*(?:,|$)/gm)) {
        fields.push({ name: f[1], type: f[2].trim(), nullable: f[2].trim().endsWith('?') });
      }
      dtos.set(m[1], fields);
    }
  }
  return dtos;
}

const dtos = parseDtos(dtoTexts);

// Everything the app parses out of a response: each `Response<...>` root and the DTOs nested in it.
function reachableDtos() {
  const roots = new Set();
  for (const text of dtoTexts) {
    for (const m of text.matchAll(/Response<(\w+)>/g)) roots.add(m[1]);
  }
  const seen = new Set(roots);
  const queue = [...roots];
  while (queue.length) {
    for (const field of dtos.get(queue.pop()) || []) {
      const type = field.type.replace(/\?$/, '').replace(/^List</, '').replace(/>$/, '').trim();
      if (dtos.has(type) && !seen.has(type)) {
        seen.add(type);
        queue.push(type);
      }
    }
  }
  return seen;
}

const reachable = reachableDtos();
const ownersByField = new Map();
for (const dto of reachable) {
  for (const field of dtos.get(dto) || []) {
    if (field.nullable) continue;
    if (!ownersByField.has(field.name)) ownersByField.set(field.name, new Set());
    ownersByField.get(field.name).add(dto);
  }
}
// Only names one response DTO owns: a shared name would flag every unrelated object that happens
// to use the same key.
const distinctive = new Map();
for (const [name, owners] of ownersByField) {
  if (owners.size === 1) distinctive.set(name, [...owners][0]);
}

const NULL_PRODUCING = [
  { label: 'a literal null', test: (rhs) => /^null,?$/.test(rhs) },
  { label: 'a null fallback', test: (rhs) => /\|\|\s*null\b|\?\?\s*null\b/.test(rhs) },
  { label: 'an undefined fallback', test: (rhs) => /\|\|\s*undefined\b|\?\?\s*undefined\b/.test(rhs) }
];

// A field name whose one null-producing line belongs to a different object. Each entry names the
// file it is allowed in, so the same field going null somewhere new is still caught, and each one
// is re-checked below: an entry that no longer matches anything fails the build instead of
// sitting here as folklore.
const ALLOWED = new Map([
  [
    'ModerationSampleDto.actionTaken @ backend/src/ledgerStore.js',
    'the null values at :5063 and :5344 are newly created REPORT records, not ModerationSampleDto responses; the Memory sample mapper is separate'
  ],
  [
    'ModerationSampleDto.actionTaken @ backend/src/ledger/postgresLedgerStore.js',
    'the fallback at :395 is the Postgres moderation-report mapper, not a sample response; the sample mapper at :5627 sends r.action_taken || \'NONE\''
  ],
  [
    'AuditLogItemDto.actorUid @ backend/src/routes/adminRoutes.js',
    'the fallback at :547 builds the audit-log QUERY FILTER from searchParams, not a response item; this is the line that was server.js:2241 before the admin routes moved out of server.js'
  ],
  [
    'BackendUserDto.agencyName @ backend/src/ledgerStore.js',
    'the Memory fallback at :1002 is getAdminAccountSummary, whose DTO is AdminUserSummaryDto with nullable agencyName; users.agency_name is TEXT NOT NULL DEFAULT \'\''
  ],
  [
    'BackendUserDto.agencyName @ backend/src/ledger/postgresLedgerStore.js',
    'the fallback at :990 is Postgres getAdminAccountSummary, whose DTO is AdminUserSummaryDto with nullable agencyName; users.agency_name is TEXT NOT NULL DEFAULT \'\''
  ],
  [
    'BackendUserDto.agencyName @ backend/src/ledger/sharedLedgerHelpers.js',
    'the fallback at :21 is roleAuditSnapshot\'s before-state for an admin-role audit record, not a BackendUserDto response'
  ],
  [
    'BackendUserDto.agencyName @ backend/src/routes/streams.js',
    'the fallback at :37 is the active-user object handed to a route, not the user payload the app parses; it was server.js:1572 before the stream routes moved out of server.js'
  ],
  [
    'BackendUserDto.agencyName @ backend/src/realtimeEngine.js',
    'the fallback at :486 is the live-stream serialization, whose DTO field is nullable (LiveStreamDto.agencyName: String?)'
  ],
  [
    'AdminAgeVerificationItemDto.dob @ backend/src/ledgerStore.js',
    'the literal null at :603 is the new-user default object; _mapAgeVerification passes r.dob through and age_verifications.dob is TEXT NOT NULL (migrations/001:122)'
  ],
  [
    'StreamSessionResponseDto.token @ backend/src/routes/calls.js',
    'the fallback at :52 is the call-prewarm payload, which this DTO does not parse; the producers are realtimeEngine.js:513-520 and :716-720. It was server.js:1707 before the call routes moved out'
  ],
  [
    'StreamSessionResponseDto.livekitUrl @ backend/src/routes/calls.js',
    'the fallback at :53 is the call-prewarm payload; realtimeEngine sends the configured livekitUrl, which the engine defaults to \'\'. It was server.js:1708 before the call routes moved out'
  ],
  [
    'StreamSessionResponseDto.livekitUrl @ backend/src/callPrewarm.js',
    'the fallback at :62 is inside callPrewarm.issue, whose null return is what server.js:1708 then reports; nothing parses that payload with this DTO'
  ],
  [
    'ModerationReportDto.reason @ backend/src/ledgerStore.js',
    'the Memory hit at :4152 is reviewHostApplication audit details, not a ModerationReportDto response'
  ],
  [
    'ModerationReportDto.reason @ backend/src/ledger/postgresLedgerStore.js',
    'the Postgres hit at :4354 is reviewHostApplication audit details, not a ModerationReportDto response'
  ],
  [
    'ModerationReportDto.reason @ backend/src/ledger/ledgerRules.js',
    'the error details at :513 and :519 are not ModerationReportDto responses; host-application audit details at ledgerStore.js:4152 and postgresLedgerStore.js:4354 are separately allowlisted'
  ],
  [
    'ModerationReportDto.reason @ backend/src/server.js',
    'the fallbacks at :1473 and :1518 are the reason field of a stream-end audit details blob, not a report; dtoNullParity matches by field name alone and cannot see that these live inside `details`'
  ],
  [
    'ModerationReportDto.reason @ backend/src/routes/calls.js',
    'the fallbacks at :349 and :354 are the `reason` of a call-end request body (POST /api/calls/:id/end) and a failure reason on the result, not the report payload; the first was server.js:3469 before the call routes moved out'
  ],
  [
    'ModerationReportDto.reason @ backend/src/routes/account.js',
    'the fallback at :83 is the auth-deletion notice carried on a deletion response, not a report; it moved with DELETE /api/account out of server.js'
  ],
  [
    'ModerationReportDto.reason @ backend/src/routes/push.js',
    'the fallback at :145 is the reason a chat notification was not sent, not a report; it moved with POST /api/push/chat-notify out of server.js'
  ],
  [
    'ModerationReportDto.reason @ backend/src/routes/adminRoutes.js',
    'the fallbacks at :110, :166 and :349 are request and audit fields on admin actions (reviewAgeVerification, the coin-transfer switch, host-application review), not the report payload; they were server.js:3656, :3712 and :3895 before the admin routes moved out of server.js'
  ],
  [
    'ModerationReportDto.reason @ backend/src/playReconciliation.js',
    'the literal null at :86 is a reconciliation record, not a report'
  ]
]);

function sourceFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(p));
    else if (entry.name.endsWith('.js')) out.push(p);
  }
  return out;
}

function scan() {
  const hits = [];
  for (const file of sourceFiles(path.join(repo, 'backend/src'))) {
    const rel = path.relative(repo, file).split(path.sep).join('/');
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      const m = line.match(/^\s*([A-Za-z_][\w]*)\s*:\s*(.+?),?\s*$/);
      if (!m) return;
      const [, field, rawRhs] = m;
      const dto = distinctive.get(field);
      if (!dto) return;
      const rhs = rawRhs.trim();
      const kind = NULL_PRODUCING.find((k) => k.test(rhs));
      if (!kind) return;
      hits.push({ key: `${dto}.${field} @ ${rel}`, where: `${rel}:${i + 1}`, rhs, kind: kind.label });
    });
  }
  return hits;
}

const hits = scan();

test('the DTO files still parse and contain response DTOs', () => {
  assert.ok(dtos.size > 40, `expected the response DTOs, parsed ${dtos.size} - did the DTO files move?`);
  assert.ok(distinctive.size > 100, `expected distinctive field names, got ${distinctive.size}`);
});

test('no distinctive non-null response field is assigned a null-producing expression', () => {
  const unexpected = hits.filter((h) => !ALLOWED.has(h.key));
  assert.deepEqual(
    unexpected.map((h) => `${h.key} - ${h.kind} at ${h.where}: ${h.rhs}`),
    [],
    'a field the app parses as non-null can be sent as null: make the DTO field nullable, make ' +
      'the server stop sending null, or allowlist the file here with the reason it is a different object'
  );
});

test('every allowlist entry still matches a real line', () => {
  const keys = new Set(hits.map((h) => h.key));
  const stale = [...ALLOWED.keys()].filter((k) => !keys.has(k));
  assert.deepEqual(stale, [], 'this allowlist entry no longer describes any line - delete it');
});
