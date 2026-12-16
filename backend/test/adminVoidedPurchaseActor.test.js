// The audit row for a voided purchase named the buyer, because processVoidedPurchase wrote
// `tx.uid` into actor_uid and the admin route had no way to say who acted. An operator clawback
// therefore read as the buyer refunding themselves, and nothing in the trail named the operator -
// not the audit row, and not a warn line. These tests pin the actor, keep the buyer on the row as
// the subject, and leave the two automated paths (the Play webhook and the reconcile sweep) saying
// 'system', which is what they are.
//
// The Postgres half runs only when AUDIT_PG_URL or DATABASE_URL is set, so a plain `npm test`
// prints SKIP for it: the backend job alone does not exercise it, the `postgres-money` job does.

process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { MemoryLedgerStore, createLedgerStore } from '../src/ledgerStore.js';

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

const env = { ...process.env, DATABASE_URL: URL, BANK_ENCRYPTION_KEY: 'voided-actor-key' };
let seq = 0;
const uid = (p) => `${p}_${process.pid}_${Date.now().toString(36)}_${++seq}`;

async function buy(store, buyer, token) {
  await store.creditPlayPurchase({
    uid: buyer,
    packageId: 'p',
    productId: 'ayer_coins_100',
    coinsCredited: 100,
    priceUsd: 0.99,
    purchaseToken: token
  });
}

async function rowsFor(store, token) {
  return store.getAuditLogs({ action: 'IAP_PURCHASE_VOIDED', targetId: token });
}

function assertOperatorRow(row, buyer, operator) {
  assert.ok(row, 'the void must have written an audit row');
  assert.equal(row.actorUid, operator, 'the actor is the account that voided it, not the buyer');
  assert.equal(row.details.subjectUid, buyer, 'the buyer is still on the row, as the subject');
  assert.notEqual(row.actorUid, buyer, 'a row that names the buyer as the actor hides the operator');
}

test('memory: an operator void names the operator, and the buyer as the subject', async () => {
  const store = new MemoryLedgerStore({ env });
  const buyer = uid('buyer');
  const operator = uid('admin');
  const token = uid('pt');
  await buy(store, buyer, token);

  await store.processVoidedPurchase({ purchaseToken: token, reason: 'ADMIN_MANUAL_VOID', actorUid: operator });

  const rows = await rowsFor(store, token);
  assert.equal(rows.length, 1, 'one void, one row');
  assertOperatorRow(rows[0], buyer, operator);
});

test('memory: the automated paths keep the system actor', async () => {
  const store = new MemoryLedgerStore({ env });
  const buyer = uid('buyer');
  const token = uid('pt');
  await buy(store, buyer, token);

  // No actor: this is the Play webhook and the reconcile sweep, which have no person behind them.
  await store.processVoidedPurchase({ purchaseToken: token, reason: 'RTDN_VOIDED' });

  const rows = await rowsFor(store, token);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].actorUid, 'system', 'an automated void is not attributed to a person');
  assert.equal(rows[0].details.subjectUid, buyer);
});

test('the admin route passes the operator, and the automated callers pass nothing', async () => {
  // The store can name the operator and the route can still forget to tell it who that is - that is
  // exactly how the row came to name the buyer. This half reads the route.
  const block = routeSource("pathname === '/api/admin/billing/process-voided-purchase'");
  const route = block.slice(0, block.indexOf('return sendJson'));
  assert.ok(route.includes('actorUid: user.uid'), 'the admin route must pass the operator uid');
  assert.ok(route.includes('ADMIN_VOIDED_PURCHASE'), 'and write a warn line, so the trail has a second witness');

  // The Play webhook and the reconcile sweep must not: they have no person behind them, and an
  // actor invented there would be worse than 'system'.
  const sweep = fs.readFileSync(new globalThis.URL('../src/playReconciliation.js', import.meta.url), 'utf8');
  assert.ok(!sweep.includes('actorUid'), 'the reconcile sweep has no operator to name');
});

test('postgres: an operator void names the operator, and the buyer as the subject', { skip }, async () => {
  const store = await createLedgerStore(env);
  const buyer = uid('buyer');
  const operator = uid('admin');
  const token = uid('pt');
  await buy(store, buyer, token);

  await store.processVoidedPurchase({ purchaseToken: token, reason: 'ADMIN_MANUAL_VOID', actorUid: operator });

  const rows = await rowsFor(store, token);
  assert.equal(rows.length, 1, 'one void, one row');
  assertOperatorRow(rows[0], buyer, operator);
});
