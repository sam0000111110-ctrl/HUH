// PUT /api/admin/calls/config changes the numbers that decide what a minute of a call costs and
// when calls stop, and until now it wrote nothing at all: no audit row, no log line. A mistyped
// rate was invisible and "who set the video rate to X" had no answer in the trail.
//
// The store test pins the row (actor, action, both values, only the fields that moved). The wiring
// test reads the route in server.js, because a store that can write the row is worth nothing if the
// route stops calling it - that is the failure this file exists for, and a test that only exercises
// the store would stay green through it.
//
// The Postgres half runs only when AUDIT_PG_URL or DATABASE_URL is set, so a plain `npm test`
// prints SKIP for it: the postgres-money job is what exercises it.

process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { MemoryLedgerStore, createLedgerStore } from '../src/ledgerStore.js';
import { AuthoritativeCallEngine } from '../src/callEngine.js';

// The admin routes moved out of `server.js` into `src/routes/adminRoutes.js`, and a reader pinned to
// one hardcoded path broke on the move - the second refactor in a row to break one of these. The
// reader takes every file an admin route can be registered in and insists the marker is in exactly
// one of them, so a route left behind in the old file fails here instead of passing as a hit on the
// first file that happens to contain the string.
const ROUTE_SOURCES = [
  new globalThis.URL('../src/server.js', import.meta.url),
  new globalThis.URL('../src/routes/adminRoutes.js', import.meta.url)
].map((url) => ({ file: url.pathname.split('/src/')[1], text: fs.readFileSync(url, 'utf8') }));

function routeSource(marker) {
  const found = ROUTE_SOURCES.filter((source) => source.text.includes(marker));
  assert.equal(
    found.length,
    1,
    `the route must be registered in exactly one file: ${marker} (found in ${found.map((source) => source.file).join(', ') || 'none'})`
  );
  return found[0].text.slice(found[0].text.indexOf(marker));
}

const URL = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL ? false : 'no Postgres configured (set AUDIT_PG_URL)';
const env = { ...process.env, DATABASE_URL: URL, BANK_ENCRYPTION_KEY: 'call-config-key' };

async function rowsFor(store) {
  return store.getAuditLogs({ action: 'UPDATE_CALL_CONFIG', targetId: 'call_config' });
}

// The two calls the route makes, on the real engine, rather than hand-written previous/next
// literals. `getConfig()` copies `exemptUserIds` and `blockedUserIds` into new arrays every time, so
// a test that builds its own snapshots cannot see the copying behaviour that made every save look
// like it moved both lists.
function saveThroughEngine(engine, patch) {
  const previous = engine.getConfig();
  const next = engine.updateConfig(patch);
  return { previous, next };
}

test('memory: a call config change records the actor and both values of every field that moved', async () => {
  const store = new MemoryLedgerStore({ env });
  const engine = new AuthoritativeCallEngine({});
  const before = engine.getConfig().videoCostPerParticipantMinute;
  const { previous, next } = saveThroughEngine(engine, { videoCostPerParticipantMinute: before + 7 });
  await store.recordCallConfigChange({ actorUid: 'admin_1', previous, next });

  const rows = await rowsFor(store);
  assert.equal(rows.length, 1, 'one change, one row');
  assert.equal(rows[0].actorUid, 'admin_1', 'the row names who changed the rate');
  const changed = rows[0].details.changed;
  assert.deepEqual(Object.keys(changed), ['videoCostPerParticipantMinute'], 'only the field that moved is on the row');
  assert.deepEqual(changed.videoCostPerParticipantMinute, { from: before, to: before + 7 }, 'the row says what the rate was and what it became');
});

test('memory: saving the same config writes no row, though the engine copies its lists on every read', async () => {
  const store = new MemoryLedgerStore({ env });
  const engine = new AuthoritativeCallEngine({});
  const { previous, next } = saveThroughEngine(engine, {});
  assert.notEqual(previous.exemptUserIds, next.exemptUserIds, 'the engine hands back a new array each time - that is why identity comparison was wrong');
  const result = await store.recordCallConfigChange({ actorUid: 'admin_1', previous, next });
  assert.deepEqual(result.changed, [], 'nothing moved, so nothing is written');
  assert.equal((await rowsFor(store)).length, 0, 'a trail full of no-op rows saying [] moved to [] hides the changes that matter');
});

test('memory: a real edit to a list is still recorded, with both values', async () => {
  const store = new MemoryLedgerStore({ env });
  const engine = new AuthoritativeCallEngine({});
  const { previous, next } = saveThroughEngine(engine, { exemptUserIds: ['uid_exempt_1'] });
  const result = await store.recordCallConfigChange({ actorUid: 'admin_1', previous, next });
  assert.deepEqual(result.changed, ['exemptUserIds'], 'a list that really changed is still a change');
  const rows = await rowsFor(store);
  assert.deepEqual(rows[0].details.changed.exemptUserIds, { from: [], to: ['uid_exempt_1'] }, 'with both sides on the row');
});

test('the route that changes the config calls the audit writer with the operator', async () => {
  const block = routeSource("pathname === '/api/admin/calls/config'");
  const put = block.slice(block.indexOf("method === 'PUT'"));
  const body = put.slice(0, put.indexOf('return sendJson'));
  // The call, not the route block: the block also carries an actorUid on the warn line below, so an
  // assertion over the whole block stays green when the call itself stops naming the operator -
  // which is the defect this head exists to fix.
  const callStart = body.indexOf('recordCallConfigChange({');
  assert.ok(callStart >= 0, 'the PUT route must write the audit row');
  const call = body.slice(callStart, body.indexOf('});', callStart) + 3);
  assert.ok(call.includes('actorUid: user.uid'), 'and name the operator, not the account whose rates moved');
  assert.ok(call.includes('previous: previousConfig'), 'and carry the values from before the update');
  assert.ok(call.includes('next: updated'), 'and the values it became');
  assert.ok(body.indexOf('getConfig()') < body.indexOf('updateConfig('), 'read before updateConfig, so `previous` is really previous');
  // The row goes before the save. A saved config with no row is the failure this head is about, so
  // a transient failure on the audit write must fail the request while the rates are still only in
  // memory, not leave them persisted and unattributed.
  assert.ok(body.indexOf('recordCallConfigChange') < body.indexOf('persistCallMutation'), 'write the row before the config is saved');
});

test('postgres: a call config change records the actor and both values', { skip }, async () => {
  const store = await createLedgerStore(env);
  const engine = new AuthoritativeCallEngine({});
  const before = engine.getConfig().videoCostPerParticipantMinute;
  const { previous, next } = saveThroughEngine(engine, { videoCostPerParticipantMinute: before + 5 });
  await store.recordCallConfigChange({ actorUid: 'admin_pg_1', previous, next });
  const rows = await rowsFor(store);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].actorUid, 'admin_pg_1');
  assert.deepEqual(rows[0].details.changed.videoCostPerParticipantMinute, { from: before, to: before + 5 });
});

test('postgres: saving the same config writes no row', { skip }, async () => {
  const store = await createLedgerStore(env);
  const engine = new AuthoritativeCallEngine({});
  const { previous, next } = saveThroughEngine(engine, {});
  const result = await store.recordCallConfigChange({ actorUid: 'admin_pg_1', previous, next });
  assert.deepEqual(result.changed, [], 'the Postgres store compares by content too');
});
