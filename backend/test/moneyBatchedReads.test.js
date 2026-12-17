// A gift made about a dozen separate reads before it decided anything, and every one of them is a
// network round trip once the database is on its own host. These pin the two that were collapsed, and
// pin that the batched read returns what the separate reads returned: same rows, same shape, same
// fallback, no extra lock, nothing reordered.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PostgresLedgerStore } from '../src/ledger/postgresLedgerStore.js';
import { DEFAULT_RANK_TIERS } from '../src/ranks.js';

const store = (env) => new PostgresLedgerStore({ pool: {}, env });

function client(handler) {
  const queries = [];
  return {
    queries,
    async query(sql, params) {
      queries.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), params });
      return handler(String(sql), params);
    }
  };
}

test('the flag is off unless it is set', () => {
  assert.equal(store({})._batchedMoneyReadsEnabled(), false);
  assert.equal(store({ MONEY_BATCHED_GIFT_READS: 'true' })._batchedMoneyReadsEnabled(), true);
  assert.equal(store({ MONEY_BATCHED_GIFT_READS: 'yes' })._batchedMoneyReadsEnabled(), false);
});

test('flag off: the gift still takes the discount path it always took', () => {
  const text = readFileSync(new URL('../src/ledger/postgresLedgerStore.js', import.meta.url), 'utf8');
  const gift = text.slice(text.indexOf('async sendGiftAtomic('), text.indexOf('\n  async ', text.indexOf('async sendGiftAtomic(')));
  assert.ok(gift.includes('await this._giftDiscountPercentTx(c, senderUid)'), 'the old path is still there, chosen when the flag is off');
  assert.ok(gift.includes('await this._giftDiscountPercentBatchedTx(c, senderUid)'), 'and the batched one only when it is on');
});

test('rank inputs and tiers come back in one statement, with the same arithmetic', async () => {
  const c = client(() => ({
    rowCount: 1,
    rows: [{
      packs: '500',
      grants: '50',
      total_accumulated_points: '900',
      total_points_spent: '120',
      activity: { GIFT_SENT: '7', GIFT_RECEIVED: '3', MATCH_COMPLETED: '2', STREAM_WATCHED: '9' },
      tiers: [
        { tier: 'bronze', name_ar: 'برونزي', name_en: 'Bronze', min_score: 0 },
        { tier: 'gold', name_ar: 'ذهبي', name_en: 'Gold', min_score: 500 }
      ]
    }]
  }));
  const s = store({});
  const { inputs, tiers } = await s._rankInputsAndTiersTx(c, 'u1');
  assert.equal(c.queries.length, 1, 'one round trip');
  assert.equal(inputs.purchasedCoins, 550);
  assert.equal(inputs.spentCoins, 120);
  assert.equal(inputs.giftsSent, 7);
  assert.equal(inputs.giftsReceived, 3);
  assert.equal(inputs.callsCompleted, 2);
  assert.deepEqual(tiers, [
    { tier: 'bronze', name: 'برونزي', nameEn: 'Bronze', minScore: 0 },
    { tier: 'gold', name: 'ذهبي', nameEn: 'Gold', minScore: 500 }
  ], 'the shape _getRankTiersTx returns, so resolveRankTier sees the same thing');
});

test('an empty tier table falls back to the built-in tiers, as the separate read did', async () => {
  const c = client(() => ({ rowCount: 1, rows: [{ packs: 0, grants: 0, total_accumulated_points: 0, total_points_spent: 0, activity: {}, tiers: [] }] }));
  const { tiers } = await store({})._rankInputsAndTiersTx(c, 'u1');
  assert.deepEqual(tiers, DEFAULT_RANK_TIERS.map((t) => ({ ...t })));
});

test('the discount is the same number from the batched read as from the separate one', async () => {
  const rows = [{
    packs: '1000', grants: '0', total_accumulated_points: '0', total_points_spent: '0',
    activity: { GIFT_SENT: '40' }, tiers: [{ tier: 'gold', name_ar: 'g', name_en: 'g', min_score: 0 }]
  }];
  const batched = store({ MONEY_BATCHED_GIFT_READS: 'true' });
  const viaBatch = await batched._giftDiscountPercentBatchedTx(client(() => ({ rowCount: 1, rows })), 'u1');

  const separate = store({});
  separate.rankGiftDiscountEnabled = batched.rankGiftDiscountEnabled;
  separate.rankWeights = batched.rankWeights;
  const separateClient = client((sql) => {
    if (/FROM iap_transactions/.test(sql)) return { rowCount: 1, rows: [{ packs: '1000', grants: '0' }] };
    if (/total_accumulated_points/.test(sql)) return { rowCount: 1, rows: [{ total_accumulated_points: '0', total_points_spent: '0' }] };
    if (/daily_activity_counters/.test(sql)) return { rowCount: 1, rows: [{ activity_type: 'GIFT_SENT', total: '40' }] };
    return { rowCount: 1, rows: [{ tier: 'gold', name_ar: 'g', name_en: 'g', min_score: 0 }] };
  });
  const viaSeparate = await separate._giftDiscountPercentTx(separateClient, 'u1');
  assert.equal(viaBatch, viaSeparate);
  assert.ok(separateClient.queries.length >= 4, 'the old path really did take four reads');
});

test('the two accounts the charge decides about are locked in two statements, not two per account', async () => {
  const c = client((sql, params) => {
    if (/FROM users WHERE uid = ANY/.test(sql)) return { rowCount: params[0].length, rows: params[0].map((uid) => ({ uid, display_name: 'U', is_admin: false, admin_role: 'NONE' })) };
    return { rowCount: params[0].length, rows: params[0].map((uid) => ({ uid, points_balance: 5, platform_revenue_coins: 0 })) };
  });
  const s = store({ MONEY_BATCHED_GIFT_READS: 'true' });
  const byUid = await s._requireUsersTx(c, ['a', 'b']);
  assert.equal(c.queries.length, 2, 'users then wallets, once each');
  assert.match(c.queries[0].sql, /^SELECT \* FROM users WHERE uid = ANY\(\$1\) FOR UPDATE$/);
  assert.match(c.queries[1].sql, /^SELECT \* FROM wallet_accounts WHERE uid = ANY\(\$1\) FOR UPDATE$/);
  assert.equal(byUid.size, 2);
  assert.equal(byUid.get('a').wallet.pointsBalance, 5);

  // and the same transaction's later ensure of those accounts costs no query at all
  const before = c.queries.length;
  await s._requireUserTx(c, { uid: 'a' });
  assert.equal(c.queries.length, before, 'memoised by the batch');
});

test('the batch refuses a missing account rather than creating one', async () => {
  const c = client((sql) => (/FROM users WHERE uid = ANY/.test(sql)
    ? { rowCount: 1, rows: [{ uid: 'a', display_name: 'U', is_admin: false, admin_role: 'NONE' }] }
    : { rowCount: 1, rows: [{ uid: 'a', points_balance: 1 }] }));
  await assert.rejects(
    () => store({ MONEY_BATCHED_GIFT_READS: 'true' })._requireUsersTx(c, ['a', 'ghost']),
    (e) => e.code === 'ACCOUNT_NOT_FOUND' && e.statusCode === 409
  );
  assert.ok(!c.queries.some((q) => /^INSERT/.test(q.sql)), 'nothing written on the way out');
});

test('the batch refuses a user with no wallet row', async () => {
  const c = client((sql, params) => (/FROM users WHERE uid = ANY/.test(sql)
    ? { rowCount: params[0].length, rows: params[0].map((uid) => ({ uid, display_name: 'U', is_admin: false, admin_role: 'NONE' })) }
    : { rowCount: 1, rows: [{ uid: 'a', points_balance: 1 }] }));
  await assert.rejects(
    () => store({ MONEY_BATCHED_GIFT_READS: 'true' })._requireUsersTx(c, ['a', 'b']),
    (e) => e.code === 'WALLET_NOT_FOUND' && e.statusCode === 409
  );
});

test('flag off: the treasury is not locked by the batch, and its lock stays at the revenue credit', () => {
  const text = readFileSync(new URL('../src/ledger/postgresLedgerStore.js', import.meta.url), 'utf8');
  const gift = text.slice(text.indexOf('async sendGiftAtomic('), text.indexOf('\n  async ', text.indexOf('async sendGiftAtomic(')));
  assert.ok(gift.includes('this._requireUsersTx(c, [senderUid, recipientUid])'), 'sender and recipient in one statement');
  assert.ok(!gift.includes('this._requireUsersTx(c, [senderUid, recipientUid, PLATFORM_TREASURY_UID])'),
    'and the treasury is not in it: batching it moved the lock to the start of the transaction and held it for the whole charge, which made every gift serialise against every other gift');
  const credit = text.slice(text.indexOf('async _creditPlatformRevenueTx('), text.indexOf('async _creditPlatformRevenueTx(') + 1600);
  const flagOff = credit.slice(credit.indexOf("if (flag === 'true' || flag === '1') {"));
  assert.ok(flagOff.includes('this._moneyEnsure(client, { uid: PLATFORM_TREASURY_UID })'),
    'with the flag off the treasury is still locked exactly where the revenue credit takes it');
});

test('flag on: no statement in the charge path touches the treasury row at all', () => {
  // A stronger claim than the flag-off half: the row is not locked, not read and not written, so the
  // batch cannot hold it either. If the lock ever moves back into this path, the first test fails; if
  // the flagged path ever grows a treasury statement, this one does.
  const text = readFileSync(new URL('../src/ledger/postgresLedgerStore.js', import.meta.url), 'utf8');
  const credit = text.slice(text.indexOf('async _creditPlatformRevenueTx('), text.indexOf('async _creditPlatformRevenueTx(') + 1600);
  const flagged = credit.slice(credit.indexOf("if (flag === 'true' || flag === '1') {"), credit.indexOf('// The treasury is a single row every charge touches'));
  assert.ok(flagged.includes(',$3,NULL,'), 'the flagged row records no balance');
  assert.ok(!flagged.includes('_moneyEnsure'), 'and no account is ensured');
  assert.ok(!flagged.includes('wallet_accounts'), 'and no wallet row is read, locked or written');
});
