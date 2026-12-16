// What the public may see about a gift is one rule, and it lives in one place: `GIFT_EVENT_PUBLIC_SQL`
// for a Postgres query and `isPublicGiftEvent` for a row in memory. The feed and the stream totals were
// moved onto it first; the profile's own two answers were the last places that spelled the rule again,
// and a second spelling is the whole risk - it can drift from the first without any test noticing,
// because both were "is_public" the day they were written.
//
// So there are two guards here. The behavioural one pins what the profile answers: a private gift is in
// neither the recent list nor the count, in either store. The scan is the one that catches a re-spelling
// of the same rule, which no behavioural test can see.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { MemoryLedgerStore, PostgresLedgerStore } from '../src/ledgerStore.js';
import { runMigrations } from '../src/migrator.js';

const BASE_MS = Date.UTC(2026, 0, 10, 20, 0, 0);

function memoryStore() {
  const clock = { value: BASE_MS };
  const store = new MemoryLedgerStore({ nowProvider: () => clock.value });
  return { store, clock };
}

test('the profile counts and lists only public gifts, in the memory store', async () => {
  const { store, clock } = memoryStore();
  await store.ensureUser({ uid: 'fan_1', displayName: 'fan_1', email: 'fan_1@huh.app' });
  await store.ensureUser({ uid: 'host_1', displayName: 'host_1', email: 'host_1@huh.app' });
  clock.value = BASE_MS;
  store._recordGiftEventSync({
    senderUid: 'fan_1', recipientUid: 'host_1', giftId: 'gift_rose', giftName: 'وردة حمراء', coinsCost: 5,
    isPublic: true
  });
  clock.value = BASE_MS + 1000;
  store._recordGiftEventSync({
    senderUid: 'fan_1', recipientUid: 'host_1', giftId: 'gift_heart', giftName: 'قلب نيون',
    coinsCost: 15, isPublic: false
  });

  const profile = await store.getPublicProfile('host_1');
  assert.equal(profile.giftsReceivedCount, 1, 'the count is the public gifts only');
  assert.deepEqual(profile.recentGifts.map((g) => g.giftId), ['gift_rose'], 'and the list is the same one gift');
});

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skipPg = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

let sharedPool = null;
let schemaOnce = null;
function pgPool() {
  if (!sharedPool) sharedPool = new pg.Pool({ connectionString: URL_DB, max: 1 });
  return sharedPool;
}
function ensureSchema(pool) {
  if (!schemaOnce) schemaOnce = runMigrations(pool);
  return schemaOnce;
}
test.after(async () => {
  if (sharedPool) await sharedPool.end().catch(() => {});
});

test('the profile counts and lists only public gifts, in Postgres', { skip: skipPg, timeout: 180_000 }, async () => {
  const tag = Math.random().toString(36).slice(2, 8);
  const pool = pgPool();
  await ensureSchema(pool);
  const store = new PostgresLedgerStore({
    pool,
    env: { NODE_ENV: 'test', BANK_ENCRYPTION_KEY: 'k'.repeat(32), PAYOUT_SETTLEMENT_HOLD_HOURS: '0', FIRST_PURCHASE_BONUS_PERCENT: '0' }
  });
  const fan = `fan_pub_${tag}`;
  const host = `host_pub_${tag}`;
  await store.ensureUser({ uid: fan, displayName: fan, email: `${fan}@huh.app` });
  await store.ensureUser({ uid: host, displayName: host, email: `${host}@huh.app` });
  // Written straight into the table: nothing in the API can make a private gift yet, which is the
  // point of pinning the read before the write exists.
  await pool.query(
    `INSERT INTO gift_events (id, sender_uid, sender_name, recipient_uid, recipient_name, gift_id, gift_name, coins_cost, stream_id, is_public, created_at)
     VALUES ($1,$2,$2,$4,$4,'gift_rose','وردة حمراء',5,NULL,TRUE, NOW() - INTERVAL '1 second'),
            ($3,$2,$2,$4,$4,'gift_heart','قلب نيون',15,NULL,FALSE, NOW())`,
    [`pg_gift_pub_${tag}`, fan, `pg_gift_priv_${tag}`, host]
  );

  const profile = await store.getPublicProfile(host);
  assert.equal(profile.giftsReceivedCount, 1, 'the count is the public gifts only');
  assert.deepEqual(profile.recentGifts.map((g) => g.giftId), ['gift_rose'], 'and the list is the same one gift');

  await pool.query(`DELETE FROM gift_events WHERE recipient_uid = $1`, [host]);
});

// The scan. A behavioural test cannot see a second spelling of the same rule, so this reads the source
// and counts the spellings - every file under backend/src, not just the store, because the rule is a
// privacy boundary: a private gift reaching a public profile is the bug this head exists to prevent,
// and a route or a second store file that spelled it again would be invisible to a scan of one file.
//
// The expectation is an exact multiset of (file, line text, count), not a list of exceptions. A fourth
// occurrence reddens; so does a missing one, which is what makes deleting the definition a failure
// rather than a clean file. Counts carry the expectation rather than line numbers, so an unrelated edit
// above an entry cannot hide it, and a duplicate of an allowed line in another scope is a count of two.
//
// Both writes are here because the two stores do not write the column the same way. The memory writer
// names it (`isPublic: Boolean(isPublic)`), and the Postgres INSERT at postgresLedgerStore.js:3436 lists nine
// columns and does not name this one at all, so every gift that store writes takes the column's default
// from migration 008 - TRUE today. That default is load-bearing on the store that ships, which is why
// flipping it is its own head and not a comment in this one.
//
// The scan does not try to tell code from comments or from string literals. It reads every line as it
// is: an earlier draft stripped comments, and a `//` inside a quoted URL started a comment that ate the
// rest of the line, so a spelling appended to any of the 62 lines under backend/src that carry `//`
// inside a quote would have been invisible. Silence is the failure mode this scan exists to prevent,
// so the stripper is gone and the four lines above are the whole exception surface.
//
// What that costs, so nobody files it as a bug: the scan forbids the column's name in prose too. A
// comment anywhere under backend/src that says `is_public` reddens exactly as code does, because a prose
// exception would have to be kept in step with every reword and would go stale on the first one. There
// is no prose exception, and that is the trade.
//
// What it cannot do, which is the honest boundary of any source scan: a spelling assembled at runtime
// carries no token on any line. `row['is' + 'Public']` is invisible to this test and to every text scan
// of its kind; the multiset still catches every ordinary addition, deletion and duplication.
//
// Two directories under backend are out of scope, named rather than implied: backend/migrations and
// backend/sql. Both hold DDL, where the column's DEFAULT is a statement about the data model rather
// than a read predicate, and the same line lives in both of them (008_gift_catalog_and_ranks.sql:36 and
// sql/schema.sql:524). Neither is a re-spelling to catch here.
const BACKEND_SRC = fileURLToPath(new URL('../src/', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));

const EXPECTED_SPELLINGS = [
  { path: 'backend/src/ledger/ledgerRules.js', text: "const GIFT_EVENT_PUBLIC_SQL = 'is_public';", count: 1 },
  { path: 'backend/src/ledger/ledgerRules.js', text: 'const isPublicGiftEvent = (event) => Boolean(event?.isPublic);', count: 1 },
  {
    path: 'backend/src/ledgerStore.js',
    text: '_recordGiftEventSync({ senderUid, recipientUid, giftId, giftName, coinsCost, streamId = null, isPublic = false }) {',
    count: 1
  },
  { path: 'backend/src/ledgerStore.js', text: 'isPublic: Boolean(isPublic),', count: 2 },
  // The two writes name the column, so the token is on their lines by design: the memory gift path
  // says the gift is public rather than leaving it to a default that now leans private, and the
  // Postgres INSERT names the column in its list and passes the same TRUE.
  { path: 'backend/src/ledgerStore.js', text: 'isPublic: true', count: 1 },
  {
    path: 'backend/src/ledger/postgresLedgerStore.js',
    text: '`INSERT INTO gift_events (id, sender_uid, sender_name, recipient_uid, recipient_name, gift_id, gift_name, coins_cost, stream_id, is_public)',
    count: 1
  }
];

// The bare token, so `row["isPublic"]` is caught as surely as `row.isPublic`. A word boundary keeps the
// calls to `isPublicGiftEvent` - the definition and every use of it - out of the count.
const SPELLING = /\bis_public\b|\bisPublic\b/g;

// Every entry under the root, recursing into real directories only. A symlinked directory is not a
// directory to readdir, so it lands in this list and is reported as a file the scan did not read,
// rather than disappearing from the walk.
function allEntries(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...allEntries(full));
    else out.push(full);
  }
  return out;
}

function rel(full) {
  return path.relative(REPO_ROOT, full).split(path.sep).join('/');
}

test('nothing under backend/src spells the public-gift rule a second time', () => {
  const entries = allEntries(BACKEND_SRC);
  const read = entries.filter((full) => /\.(js|mjs)$/.test(full));
  const skipped = entries.filter((full) => !/\.(js|mjs)$/.test(full)).map(rel);
  assert.deepEqual(
    skipped,
    [],
    `${skipped.length} file(s) under backend/src are not read by this scan: ${skipped.join(', ')}. The `
    + 'walk reads .js and .mjs only, so a new extension or a symlinked directory would be invisible '
    + 'here instead of reddening. Either teach the walk to read it, or name it in the exclusions with '
    + 'the reason it cannot spell the rule.'
  );

  const actual = [];
  for (const full of read) {
    fs.readFileSync(full, 'utf8').split('\n').forEach((line, index) => {
      const matches = line.match(SPELLING);
      if (!matches) return;
      actual.push({ path: rel(full), line: index + 1, text: line.trim(), count: matches.length });
    });
  }

  const key = (pathName, text) => `${pathName}\u0000${text}`;
  const expected = new Map(EXPECTED_SPELLINGS.map((e) => [key(e.path, e.text), e]));
  const seen = new Map();
  for (const hit of actual) {
    const k = key(hit.path, hit.text);
    if (!seen.has(k)) seen.set(k, { ...hit, count: 0, lines: [] });
    const entry = seen.get(k);
    entry.count += hit.count;
    entry.lines.push(hit.line);
  }

  const problems = [];
  for (const [k, entry] of seen) {
    const want = expected.get(k);
    if (!want) {
      problems.push(`${entry.path}:${entry.lines.join(', ')} spells it outside the expected lines: ${entry.text}`);
    } else if (entry.count !== want.count) {
      problems.push(`${entry.path}:${entry.lines.join(', ')} has ${entry.count} occurrence(s), expected ${want.count}: ${entry.text}`);
    }
  }
  for (const [k, want] of expected) {
    if (!seen.has(k)) problems.push(`${want.path} no longer carries the expected line (${want.count} expected): ${want.text}`);
  }

  assert.deepEqual(
    problems,
    [],
    `${problems.length} problem(s) with the public-gift rule; the first is: ${problems[0] || 'none'}. `
    + 'The rule has one definition: call `isPublicGiftEvent(event)` for a row in the memory store, or '
    + 'read `${GIFT_EVENT_PUBLIC_SQL}` in a Postgres query, and do not spell `is_public` or `isPublic` '
    + 'anywhere else.'
  );
});
