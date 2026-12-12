import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { MATCH_FILTER_SURCHARGE_COINS, MATCH_COSTS } from '../src/realtimeEngine.js';

// H146: a gender filter used to be skipped when the other side never declared a gender, the match
// completed, and the surcharge came back through the route's GENDER_FILTER_UNAVAILABLE refund. The
// engine now refuses that pair instead (realtimeEngine.js `_areCompatible`), so the route's refund
// loop cannot fire: `filterRefundCoins` is 0 by construction. What is left to prove here is that a
// refused pair moves no money, that a pair which does match keeps its charge, and that the ledger
// primitive the loop called still cannot pay the same match twice for rows already written.
//
// Balances are pinned, so the economy levers that move them run off.
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const CALLER = 'match_caller';
const PARTNER = 'match_partner';
const START_COINS = 100;
const BASE = MATCH_COSTS.VOICE;

async function fundedLedger() {
  const ledger = new MemoryLedgerStore({});
  for (const uid of [CALLER, PARTNER]) {
    await ledger.creditPlayPurchase({
      uid,
      packageId: 'pkg_100',
      productId: 'ayer_coins_100',
      coinsCredited: START_COINS,
      priceUsd: 0.99,
      purchaseToken: `ptok_${uid}`
    });
    await ledger.submitAgeVerification({
      uid,
      displayName: uid,
      email: `${uid}@huh.app`,
      dob: '1995-03-15',
      acceptedTermsAt: 1000,
      acceptedPrivacyAt: 1000
    });
    await ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: uid, decision: 'APPROVED' });
  }
  return ledger;
}

async function boot() {
  const ledger = await fundedLedger();
  const { server, realtimeEngine } = createCallServer({
    env: {
      LIVEKIT_URL: 'wss://t.local',
      LIVEKIT_API_KEY: 'k',
      LIVEKIT_API_SECRET: 's-12345678901234567890'
    },
    ledger,
    tokenVerifier: async (t) => {
      if (t === 'tok_caller') return { uid: CALLER, name: 'C', email: 'c@huh.app', isAdmin: false };
      if (t === 'tok_partner') return { uid: PARTNER, name: 'P', email: 'p@huh.app', isAdmin: false };
      return null;
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, token, body = {}) => {
    const r = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body)
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  return { ledger, post, realtimeEngine, close: () => new Promise((r) => server.close(r)) };
}

const balance = async (ledger, uid) => (await ledger.getWalletSummary(uid, 20)).wallet.pointsBalance;
const refundRows = async (ledger, uid) =>
  (await ledger.getWalletSummary(uid, 20)).transactions.filter((t) => t.entryType === 'MATCH_REFUND');
const spendRows = async (ledger, uid) =>
  (await ledger.getWalletSummary(uid, 20)).transactions.filter((t) => t.entryType === 'MATCH_SPEND');

test('a filtered deck refuses a partner who declared no gender, so no surcharge is owed back', async () => {
  const s = await boot();
  try {
    // The partner queues with no declared gender: userGender defaults to ANY.
    const waiting = await s.post('/api/match/join', 'tok_partner', { chatType: 'VOICE' });
    assert.equal(waiting.status, 200);
    assert.equal(waiting.body.status, 'WAITING');

    const refused = await s.post('/api/match/join', 'tok_caller', {
      chatType: 'VOICE',
      genderFilter: 'FEMALE',
      userGender: 'MALE'
    });
    assert.equal(refused.status, 200);
    assert.equal(refused.body.status, 'WAITING', 'the pair is not made, so the filter is never skipped');
    assert.equal(refused.body.matchId, undefined);

    // Both sides hold their coins while they wait, and a hold is not a charge.
    const cost = BASE + MATCH_FILTER_SURCHARGE_COINS;
    assert.equal(await balance(s.ledger, CALLER), START_COINS - cost);
    assert.equal(await balance(s.ledger, PARTNER), START_COINS - BASE);
    assert.equal((await spendRows(s.ledger, CALLER)).length, 0, 'nothing was captured');
    assert.equal((await refundRows(s.ledger, CALLER)).length, 0, 'and nothing has to be given back');
  } finally {
    await s.close();
  }
});

test('a filtered match against a partner who declared a gender charges and stays charged', async () => {
  const s = await boot();
  try {
    const waiting = await s.post('/api/match/join', 'tok_partner', { chatType: 'VOICE', userGender: 'FEMALE' });
    assert.equal(waiting.body.status, 'WAITING');

    const matched = await s.post('/api/match/join', 'tok_caller', {
      chatType: 'VOICE',
      genderFilter: 'FEMALE',
      userGender: 'MALE'
    });
    assert.equal(matched.body.status, 'MATCHED');
    assert.equal(matched.body.genderFilterApplied, true, 'the filter could be applied here');

    const cost = BASE + MATCH_FILTER_SURCHARGE_COINS;
    assert.equal(await balance(s.ledger, CALLER), START_COINS - cost, 'the surcharge stays charged');
    assert.equal(await balance(s.ledger, PARTNER), START_COINS - BASE);
    assert.equal(matched.body.filterRefunds, undefined);
    assert.equal((await refundRows(s.ledger, CALLER)).length, 0);
  } finally {
    await s.close();
  }
});

test('the waiting partner who paid for a filter is refused the caller who declared no gender', async () => {
  const s = await boot();
  try {
    // The partner queues with a filter of its own; the caller declares no gender, so it arrives
    // as ANY and meets no filter.
    const waiting = await s.post('/api/match/join', 'tok_partner', {
      chatType: 'VOICE',
      genderFilter: 'MALE',
      userGender: 'FEMALE'
    });
    assert.equal(waiting.body.status, 'WAITING');

    const refused = await s.post('/api/match/join', 'tok_caller', { chatType: 'VOICE' });
    assert.equal(refused.body.status, 'WAITING', 'the partner paid for a filter that cannot be met, so no match');

    const partnerCost = BASE + MATCH_FILTER_SURCHARGE_COINS;
    assert.equal(await balance(s.ledger, PARTNER), START_COINS - partnerCost);
    assert.equal(await balance(s.ledger, CALLER), START_COINS - BASE);
    assert.equal((await refundRows(s.ledger, PARTNER)).length, 0, 'nothing captured, so nothing to refund');
    assert.equal((await spendRows(s.ledger, PARTNER)).length, 0);
  } finally {
    await s.close();
  }
});

test('a retry moves no money, and the refund primitive cannot pay the same match twice', async () => {
  const s = await boot();
  try {
    // A pair that does match: the partner declared a gender, so the filter can be applied.
    await s.post('/api/match/join', 'tok_partner', { chatType: 'VOICE', userGender: 'FEMALE' });
    const matched = await s.post('/api/match/join', 'tok_caller', {
      chatType: 'VOICE',
      genderFilter: 'FEMALE',
      userGender: 'MALE',
      idempotencyKey: 'join-1'
    });
    assert.equal(matched.body.status, 'MATCHED');
    const cost = BASE + MATCH_FILTER_SURCHARGE_COINS;
    const settled = await balance(s.ledger, CALLER);
    assert.equal(settled, START_COINS - cost, 'the surcharge is earned here and stays charged');

    // The client retries the join with the same idempotency key: it gets the match it already
    // has, and no second charge.
    const retried = await s.post('/api/match/join', 'tok_caller', {
      chatType: 'VOICE',
      genderFilter: 'FEMALE',
      userGender: 'MALE',
      idempotencyKey: 'join-1'
    });
    assert.equal(retried.status, 200);
    assert.equal(retried.body.matchId, matched.body.matchId);
    assert.equal(await balance(s.ledger, CALLER), settled, 'a retry moves no money');

    // The route's GENDER_FILTER_UNAVAILABLE loop can no longer fire, so the primitive it called is
    // pinned here: a refund written against a match already refunded cannot pay a second time.
    const first = await s.ledger.refundMatchCapture({
      uid: CALLER,
      amount: MATCH_FILTER_SURCHARGE_COINS,
      matchId: matched.body.matchId,
      reason: 'GENDER_FILTER_UNAVAILABLE'
    });
    assert.equal(Boolean(first.duplicate), false, 'the first row is a real refund');
    const replay = await s.ledger.refundMatchCapture({
      uid: CALLER,
      amount: MATCH_FILTER_SURCHARGE_COINS,
      matchId: matched.body.matchId,
      reason: 'GENDER_FILTER_UNAVAILABLE'
    });
    assert.equal(replay.duplicate, true, 'the replay is recognised and pays nothing');
    assert.equal(await balance(s.ledger, CALLER), settled + MATCH_FILTER_SURCHARGE_COINS, 'paid once');
    assert.equal((await refundRows(s.ledger, CALLER)).length, 1);
  } finally {
    await s.close();
  }
});

for (const failAt of ['caller capture', 'filter refund']) {
  test(`match money is all-or-nothing when ${failAt} fails`, async () => {
    const s = await boot();
    const append = s.ledger._appendLedgerSync.bind(s.ledger);
    const join = s.realtimeEngine.joinMatchQueue.bind(s.realtimeEngine);
    s.realtimeEngine.joinMatchQueue = (...args) => {
      const match = join(...args);
      if (failAt === 'filter refund' && match.status === 'MATCHED') match.filterRefundCoins = 1;
      return match;
    };
    s.ledger._appendLedgerSync = (row) => {
      if ((row.entryType === 'MATCH_REFUND') || (failAt === 'caller capture' && row.entryType === 'MATCH_SPEND' && row.uid === CALLER)) {
        throw new Error('synthetic wallet write outage');
      }
      return append(row);
    };
    try {
      const waiting = await s.post('/api/match/join', 'tok_partner', { chatType: 'VOICE' });
      assert.equal(waiting.body.status, 'WAITING');
      const failed = await s.post('/api/match/join', 'tok_caller', { chatType: 'VOICE' });
      assert.equal(failed.status, 500, 'a failed wallet settlement must not advertise a paid match');
      assert.equal(await balance(s.ledger, PARTNER), START_COINS, 'partner paid nothing for the aborted match');
      assert.equal(await balance(s.ledger, CALLER), START_COINS, 'caller hold returned');
      assert.equal((await spendRows(s.ledger, PARTNER)).length, 0);
      assert.equal((await spendRows(s.ledger, CALLER)).length, 0);
      assert.equal(s.realtimeEngine.getActiveMatch(PARTNER), null);
    } finally {
      await s.close();
    }
  });
}
