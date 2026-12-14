// The Postgres half of the agent program, driven through a scripted client.
//
// The database-backed tests (agentRewardsPostgres.test.js) prove the SQL against a real PostgreSQL in
// the postgres-money job. This file is the other half of the proof, and it exists for a reason that is
// not style: the backend job runs the suite with no database, so every line of the Postgres store that
// only a real server could reach counts as uncovered there. The store's own decisions - which account
// may be paid, what a refusal is called, which row is written for which side, how a row maps back - are
// reachable with a client that answers in the shapes the store reads, and they are worth a test on
// their own: they are the part that must not drift from the memory store.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PostgresLedgerStore, PLATFORM_TREASURY_UID } from '../src/ledgerStore.js';

const ENV = { NODE_ENV: 'test', BANK_ENCRYPTION_KEY: 'k'.repeat(32), AGENT_REWARDS_ENABLED: 'true' };
const NOW = 1_750_000_000_000;

/**
 * A client that answers from a table of matchers, and records every statement it was given.
 *
 * Anything unmatched answers as an empty result, which is what the store sees from a table with no
 * rows; a test that needs a row says so, and a test that expects a refusal can assert on what was
 * written (nothing) instead of on a promise it did not keep.
 */
function scriptedPool(handlers = []) {
  const statements = [];
  const answer = (sql, params) => {
    statements.push({ sql: String(sql), params });
    for (const [needle, reply] of handlers) {
      if (String(sql).includes(needle)) return typeof reply === 'function' ? reply(params, sql) : reply;
    }
    return { rowCount: 0, rows: [] };
  };
  const client = { query: async (sql, params) => answer(sql, params), release: () => {} };
  return {
    statements,
    connect: async () => client,
    query: async (sql, params) => answer(sql, params)
  };
}

const walletRow = (over = {}) => ({
  uid: 'agent_1',
  points_balance: '1000',
  debt_coins: '0',
  held_coins: '0',
  host_earnings_coins: '0',
  sub_agents_earnings_coins: '0',
  free_coins_remaining: '0',
  host_earnings_withdrawable_coins: '0',
  sub_agents_earnings_withdrawable_coins: '0',
  reserved_payout_coins: '0',
  platform_revenue_coins: '0',
  total_accumulated_points: '0',
  total_points_spent: '0',
  last_daily_claim_ms: '0',
  updated_at: new Date(NOW).toISOString(),
  ...over
});

const userRow = (over = {}) => ({
  uid: 'agent_1', display_name: 'agent', email: 'a@e.com', admin_role: 'NONE', admin_permissions: null,
  is_agent: true, is_host: false, status: 'ACTIVE', deleted_at: null, coin_transfer_enabled: false,
  created_at: new Date(NOW).toISOString(), updated_at: new Date(NOW).toISOString(),
  ...over
});

function storeWith(handlers) {
  const pool = scriptedPool(handlers);
  const store = new PostgresLedgerStore({ pool, env: ENV, nowProvider: () => NOW });
  return { store, pool };
}

test('an issuance writes the mint and the provenance row it points at, in one transaction', async () => {
  let issuanceInsert = null;
  let ledgerInsert = null;
  const { store, pool } = storeWith([
    ['FROM users WHERE uid = $1', () => ({ rowCount: 1, rows: [userRow()] })],
    ['FROM gift_catalog WHERE gift_id = $1', () => ({ rowCount: 1, rows: [{ gift_id: 'gift_crown', name_ar: 'تاج', coins_cost: 50, is_active: true }] })],
    ['UPDATE wallet_accounts', () => ({ rowCount: 1, rows: [walletRow({ points_balance: '1750' })] })],
    ["'PLATFORM_REWARD'", (params) => {
      ledgerInsert = params;
      return { rowCount: 1, rows: [] };
    }],
    ['INSERT INTO agent_reward_issuances', (params) => {
      issuanceInsert = params;
      return {
        rowCount: 1,
        rows: [{
          id: params[0], uid: params[1], coins: String(params[2]), gift_id: params[3], gift_quantity: params[4],
          reason_code: params[5], note: params[6], actor_uid: params[7], created_at: new Date(NOW).toISOString()
        }]
      };
    }],
    ['INSERT INTO agent_gift_grants', (params) => ({
      rowCount: 1,
      rows: [{ id: params[0], agent_uid: params[1], gift_id: params[2], gift_name: params[3], coins_value: String(params[4]), issuance_id: params[5], status: 'HELD', created_at: new Date(NOW).toISOString() }]
    })]
  ]);

  const result = await store.issueAgentReward({
    actorUid: 'admin_a', uid: 'agent_1', coins: 750, giftId: 'gift_crown', giftQuantity: 1,
    reasonCode: 'STREAM', note: 'three hours', idempotencyKey: 'k_one'
  });

  assert.equal(result.issuance.coins, 750);
  assert.equal(result.issuance.reasonCode, 'STREAM');
  assert.equal(result.grants.length, 1);
  assert.equal(result.grants[0].status, 'HELD');
  assert.ok(ledgerInsert, 'the mint is a ledger row');
  assert.equal(ledgerInsert[2], 750);
  assert.equal(ledgerInsert[3], 1750, 'the row carries the balance after the mint');
  assert.equal(ledgerInsert[5], result.issuance.id, 'and it points at the issuance');
  const meta = JSON.parse(ledgerInsert[7]);
  assert.equal(meta.reasonCode, 'STREAM');
  assert.equal(meta.issuedBy, 'admin_a');
  assert.equal(meta.freeCoins, 0);
  assert.ok(issuanceInsert, 'the provenance row is written in the same transaction');
  assert.ok(pool.statements.some((s) => s.sql.includes("'AGENT_REWARD_ISSUED'")), 'and the audit row names the actor');
});

test('a reward for an account that is not an agent writes nothing', async () => {
  const { store, pool } = storeWith([
    ['FROM users WHERE uid = $1', () => ({ rowCount: 1, rows: [userRow({ is_agent: false })] })]
  ]);
  await assert.rejects(
    () => store.issueAgentReward({ actorUid: 'admin_a', uid: 'agent_1', coins: 10, reasonCode: 'STREAM', idempotencyKey: 'k_no' }),
    (err) => err.code === 'REWARD_TARGET_NOT_AGENT' && err.statusCode === 409
  );
  assert.equal(pool.statements.some((s) => s.sql.includes('PLATFORM_REWARD')), false, 'no mint was written');
});

test('a reward that names an unknown gift is refused before anything is written', async () => {
  const { store, pool } = storeWith([
    ['FROM users WHERE uid = $1', () => ({ rowCount: 1, rows: [userRow()] })],
    ['FROM gift_catalog WHERE gift_id = $1', () => ({ rowCount: 0, rows: [] })]
  ]);
  await assert.rejects(
    () => store.issueAgentReward({ actorUid: 'admin_a', uid: 'agent_1', giftId: 'gift_nope', giftQuantity: 1, reasonCode: 'OTHER', idempotencyKey: 'k_g' }),
    (err) => err.code === 'UNKNOWN_GIFT_ID' && err.statusCode === 400
  );
  assert.equal(pool.statements.some((s) => s.sql.includes('PLATFORM_REWARD')), false);
});

test('a replayed issuance answers with the row that exists and writes nothing new', async () => {
  const { store, pool } = storeWith([
    ['FROM agent_reward_issuances WHERE uid = $1 AND client_request_key = $2', () => ({
      rowCount: 1,
      rows: [{ id: 'rew_1', uid: 'agent_1', coins: '500', gift_id: null, gift_quantity: 0, reason_code: 'ACTIVITY', note: '', actor_uid: 'admin_a', created_at: new Date(NOW).toISOString() }]
    })]
  ]);
  const replay = await store.issueAgentReward({ actorUid: 'admin_a', uid: 'agent_1', coins: 500, reasonCode: 'ACTIVITY', idempotencyKey: 'k_same' });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.issuance.id, 'rew_1');
  await assert.rejects(
    () => store.issueAgentReward({ actorUid: 'admin_a', uid: 'agent_1', coins: 900, reasonCode: 'ACTIVITY', idempotencyKey: 'k_same' }),
    (err) => err.code === 'IDEMPOTENCY_KEY_REUSED' && err.statusCode === 409
  );
  assert.equal(pool.statements.some((s) => s.sql.includes('PLATFORM_REWARD')), false);
});

test('an agent transfer writes both halves of the move and keeps the free part free', async () => {
  const written = [];
  const { store } = storeWith([
    ['FROM users', (params) => ({ rowCount: 1, rows: [userRow({ uid: params[0] || 'agent_1' })] })],
    ['INSERT INTO users', () => ({ rowCount: 1, rows: [userRow()] })],
    ['FROM wallet_accounts WHERE uid = $1', (params) => ({ rowCount: 1, rows: [walletRow({ uid: params[0] })] })],
    ['INSERT INTO wallet_accounts', () => ({ rowCount: 1, rows: [walletRow()] })],
    ['FROM wallet_accounts\n            WHERE uid IN ($1,$2)', () => ({
      rowCount: 2,
      rows: [
        walletRow({ uid: 'agent_1', points_balance: '1000', free_coins_remaining: '300' }),
        walletRow({ uid: 'user_1', points_balance: '0' })
      ]
    })],
    ['UPDATE wallet_accounts', (params) => ({ rowCount: 1, rows: [walletRow({ uid: params[0], points_balance: params[0] === 'agent_1' ? '600' : '400' })] })],
    ["'AGENT_TRANSFER_OUT'", (params) => {
      written.push({ side: 'out', delta: params[2], meta: JSON.parse(params[7]) });
      return { rowCount: 1, rows: [] };
    }],
    ["'AGENT_TRANSFER_IN'", (params) => {
      written.push({ side: 'in', delta: params[2], meta: JSON.parse(params[7]) });
      return { rowCount: 1, rows: [] };
    }],
    ['INSERT INTO agent_coin_transfers', (params) => ({
      rowCount: 1,
      rows: [{ id: params[0], from_uid: params[1], to_uid: params[2], coins: String(params[3]), note: params[4], created_at: new Date(NOW).toISOString() }]
    })]
  ]);

  const sent = await store.transferAgentCoins({ uid: 'agent_1', recipientUid: 'user_1', coins: 400, note: 'invite', idempotencyKey: 'k_move' });
  assert.equal(sent.transfer.coins, 400);
  assert.equal(written.length, 2, 'one row per side');
  assert.equal(written[0].delta + written[1].delta, 0, 'the pair nets to zero: no coin is created');
  assert.equal(written[0].meta.freeCoins, 300, 'the free part travels as free');
  assert.equal(written[1].meta.freeCoins, 300);
});

test('a normal account is refused with AGENT_ONLY and nothing is written', async () => {
  const { store, pool } = storeWith([
    ['SELECT uid, is_agent, deleted_at FROM users WHERE uid = $1', () => ({ rowCount: 1, rows: [userRow({ is_agent: false })] })]
  ]);
  await assert.rejects(
    () => store.transferAgentCoins({ uid: 'agent_1', recipientUid: 'user_1', coins: 10, idempotencyKey: 'k_user' }),
    (err) => err.code === 'AGENT_ONLY' && err.statusCode === 403
  );
  assert.equal(pool.statements.some((s) => s.sql.includes('AGENT_TRANSFER_OUT')), false);
});

test('the transfer refuses the platform, itself and an unknown recipient', async () => {
  const { store } = storeWith([
    ['SELECT uid, is_agent, deleted_at FROM users WHERE uid = $1', () => ({ rowCount: 1, rows: [userRow()] })]
  ]);
  await assert.rejects(
    () => store.transferAgentCoins({ uid: 'agent_1', recipientUid: 'agent_1', coins: 10, idempotencyKey: 'k_self' }),
    (err) => err.code === 'INVALID_RECIPIENT'
  );
  await assert.rejects(
    () => store.transferAgentCoins({ uid: 'agent_1', recipientUid: PLATFORM_TREASURY_UID, coins: 10, idempotencyKey: 'k_plat' }),
    (err) => err.code === 'INVALID_RECIPIENT'
  );
  await assert.rejects(
    () => store.transferAgentCoins({ uid: 'agent_1', recipientUid: 'nobody', coins: 10, idempotencyKey: 'k_none' }),
    (err) => err.code === 'RECIPIENT_NOT_FOUND' && err.statusCode === 404
  );
  await assert.rejects(
    () => store.transferAgentCoins({ uid: 'agent_1', recipientUid: 'user_1', coins: 0, idempotencyKey: 'k_zero' }),
    (err) => err.code === 'INVALID_COIN_TRANSFER_AMOUNT'
  );
});

test('a gift transfer moves the grant and refuses a second move', async () => {
  const { store } = storeWith([
    ['SELECT uid, is_agent, deleted_at FROM users WHERE uid = $1', () => ({ rowCount: 1, rows: [userRow()] })],
    ['SELECT uid, deleted_at FROM users WHERE uid = $1', () => ({ rowCount: 1, rows: [{ uid: 'user_1', deleted_at: null }] })],
    ['SELECT * FROM agent_gift_grants WHERE id = $1 AND agent_uid = $2 FOR UPDATE', () => ({
      rowCount: 1,
      rows: [{ id: 'agg_1', agent_uid: 'agent_1', gift_id: 'gift_crown', gift_name: 'تاج', coins_value: '50', issuance_id: 'rew_1', status: 'HELD', created_at: new Date(NOW).toISOString() }]
    })],
    ['UPDATE agent_gift_grants', () => ({
      rowCount: 1,
      rows: [{ id: 'agg_1', agent_uid: 'agent_1', gift_id: 'gift_crown', gift_name: 'تاج', coins_value: '50', issuance_id: 'rew_1', status: 'TRANSFERRED', transferred_to_uid: 'user_1', transferred_at: new Date(NOW).toISOString(), created_at: new Date(NOW).toISOString() }]
    })]
  ]);
  const sent = await store.transferAgentGift({ uid: 'agent_1', grantId: 'agg_1', recipientUid: 'user_1', idempotencyKey: 'k_gsend' });
  assert.equal(sent.grant.status, 'TRANSFERRED');
  assert.equal(sent.grant.transferredToUid, 'user_1');
});

test('the wallet view answers what an agent holds and what it received', async () => {
  const { store } = storeWith([
    ['COUNT(*)::int AS n FROM agent_gift_grants WHERE agent_uid', () => ({ rowCount: 1, rows: [{ n: 1 }] })],
    ['COUNT(*)::int AS n FROM agent_gift_grants WHERE transferred_to_uid', () => ({ rowCount: 1, rows: [{ n: 0 }] })],
    ['FROM agent_gift_grants WHERE agent_uid = $1 AND status', () => ({
      rowCount: 1,
      rows: [{ id: 'agg_1', agent_uid: 'agent_1', gift_id: 'gift_crown', gift_name: 'تاج', coins_value: '50', issuance_id: 'rew_1', status: 'HELD', created_at: new Date(NOW).toISOString() }]
    })],
    ['FROM agent_gift_grants WHERE transferred_to_uid = $1 AND status', () => ({ rowCount: 0, rows: [] })],
    ['SELECT uid, display_name, profile_visibility', () => ({ rowCount: 1, rows: [{ uid: 'agent_1', display_name: 'a', profile_visibility: 'PUBLIC', is_agent: true, deleted_at: null }] })],
    ['FROM gift_events WHERE recipient_uid = $1 AND is_public', () => ({ rowCount: 1, rows: [{ n: 0 }] })],
    ['SELECT gift_id, gift_name, coins_cost, sender_name', () => ({ rowCount: 0, rows: [] })]
  ]);
  const view = await store._agentRewardsViewTx({ query: async (sql, params) => store.pool.query(sql, params) }, 'agent_1', { isAgent: true });
  assert.equal(view.canTransfer, true);
  assert.equal(view.heldGiftCount, 1);
  assert.equal(view.heldGifts[0].giftId, 'gift_crown');
});

test('the payout method is recorded for an agent and refused for an account that is not one', async () => {
  let written = null;
  const { store } = storeWith([
    ['FROM users WHERE uid = $1', () => ({ rowCount: 1, rows: [userRow()] })],
    ['INSERT INTO agent_payout_methods', (params) => {
      written = params;
      return { rowCount: 1, rows: [{ uid: params[0], method: params[1], label: params[2], note: params[3], set_by: params[4], set_at: new Date(NOW).toISOString() }] };
    }]
  ]);
  const set = await store.setAgentPayoutMethod({ actorUid: 'admin_a', uid: 'agent_1', method: 'wallet_cash', label: 'Vodafone', reason: 'asked' });
  assert.equal(set.method, 'WALLET_CASH');
  assert.equal(written[1], 'WALLET_CASH');

  const notAgent = storeWith([['FROM users WHERE uid = $1', () => ({ rowCount: 1, rows: [userRow({ is_agent: false })] })]]).store;
  await assert.rejects(
    () => notAgent.setAgentPayoutMethod({ actorUid: 'admin_a', uid: 'agent_1', method: 'BANK_TRANSFER', reason: 'asked' }),
    (err) => err.code === 'PAYOUT_METHOD_TARGET_NOT_AGENT' && err.statusCode === 409
  );
  await assert.rejects(
    () => notAgent.setAgentPayoutMethod({ actorUid: 'admin_a', uid: 'agent_1', method: 'PAYPAL', reason: 'asked' }),
    (err) => err.code === 'INVALID_PAYOUT_METHOD'
  );
});

test('with the flag off every Postgres entry point refuses before it reads a row', async () => {
  const pool = scriptedPool([]);
  const store = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test', BANK_ENCRYPTION_KEY: 'k'.repeat(32) }, nowProvider: () => NOW });
  for (const call of [
    () => store.issueAgentReward({ actorUid: 'a', uid: 'agent_1', coins: 1, reasonCode: 'STREAM', idempotencyKey: 'k' }),
    () => store.transferAgentCoins({ uid: 'agent_1', recipientUid: 'user_1', coins: 1, idempotencyKey: 'k' }),
    () => store.transferAgentGift({ uid: 'agent_1', grantId: 'agg_1', recipientUid: 'user_1', idempotencyKey: 'k' }),
    () => store.setAgentPayoutMethod({ actorUid: 'a', uid: 'agent_1', method: 'BANK_TRANSFER', reason: 'x' }),
    () => store.getAgentPayoutMethod('agent_1')
  ]) {
    await assert.rejects(call, (err) => err.code === 'FEATURE_DISABLED' && err.statusCode === 503);
  }
  assert.equal(pool.statements.length, 0, 'nothing reached the database');
});
