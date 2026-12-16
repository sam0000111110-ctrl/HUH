// Every reason a refund can end in must have a sentence: the route sends `message` straight to the
// buyer, and a reason the map lacks would go out as nothing. BUYER_DELETED was the one that did not.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PAID_MEDIA_REFUND_MESSAGES } from '../src/paidMediaRefund.js';

const memorySrc = fs.readFileSync(new URL('../src/ledgerStore.js', import.meta.url), 'utf8');
const postgresSrc = fs.readFileSync(new URL('../src/ledger/postgresLedgerStore.js', import.meta.url), 'utf8');

function body(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  assert.ok(a >= 0, 'start marker found: ' + startMarker);
  const b = src.indexOf(endMarker, a + startMarker.length);
  assert.ok(b > a, 'end marker found: ' + endMarker);
  return src.slice(a, b);
}

test('every reason the one-buyer refund can return has a buyer-facing sentence, in both stores', () => {
  // The path is two functions per store - the target arithmetic, then the money - so the scan runs
  // from the first to the next purchase read, which covers both.
  const memory = body(memorySrc, '  _refundOneBuyerSync({', '  _paidMediaPurchaseSync({ buyerUid, messageId, sellerUid = null }) {');
  const eligibility = fs.readFileSync(new URL('../src/paidMediaRefund.js', import.meta.url), 'utf8');
  const postgres = body(postgresSrc, '  async _refundOneBuyerTx(c, {', '  async _paidMediaPurchaseTx(c, { buyerUid, messageId, sellerUid = null }) {');
  const reasons = new Set();
  for (const text of [memory, postgres]) {
    for (const m of text.matchAll(/ok:\s*false,\s*reason:\s*'([A-Z_]+)'/g)) reasons.add(m[1]);
  }
  // refundEligibility's own verdicts go out the same way: the route sends the map's sentence.
  const verdictFn = eligibility.slice(eligibility.indexOf('export function refundEligibility'));
  const verdictBody = verdictFn.slice(0, verdictFn.indexOf('\n}\n'));
  for (const line of verdictBody.split('\n').filter((l) => l.includes('reason:'))) {
    for (const m of line.slice(line.indexOf('reason:')).matchAll(/'([A-Z_]+)'/g)) reasons.add(m[1]);
  }
  assert.ok(['WINDOW_CLOSED', 'MONTHLY_LIMIT', 'NEEDS_REVIEW'].every((r) => reasons.has(r)), 'refundEligibility reasons were scanned');
  assert.ok(reasons.size >= 4, 'found the reasons in the source: ' + [...reasons].join(','));
  assert.ok(reasons.has('BUYER_DELETED'), 'the reason this test exists for is still returned');
  for (const r of reasons) {
    assert.equal(typeof PAID_MEDIA_REFUND_MESSAGES[r], 'string', r + ' has a sentence');
    assert.ok(PAID_MEDIA_REFUND_MESSAGES[r].length > 0, r + ' sentence is not empty');
  }
});
