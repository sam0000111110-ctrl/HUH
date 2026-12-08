import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { GENDER_FILTER_SURCHARGE_COINS, MATCH_COSTS } from '../src/realtimeEngine.js';

// H146: the gender filter is skipped when the other side never declared a gender, so the match
// completes - and the surcharge for a filter that was not applied used to stay charged. These
// tests drive the real routes: the partner joins the queue, the caller joins with a filter, and
// the balances afterwards say whether the 2 coins came back.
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
  const { server } = createCallServer({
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
  return { ledger, post, close: () => new Promise((r) => server.close(r)) };
}

const balance = async (ledger, uid) => (await ledger.getWalletSummary(uid, 20)).wallet.pointsBalance;
const refundRows = async (ledger, uid) =>
  (await ledger.getWalletSummary(uid, 20)).transactions.filter((t) => t.entryType === 'MATCH_REFUND');

test('a filtered match against a partner who declared no gender gives the surcharge back', async () => {
  const s = await boot();
  try {
    // The partner queues with no declared gender: userGender defaults to ANY.
    const waiting = await s.post('/api/match/join', 'tok_partner', { chatType: 'VOICE' });
    assert.equal(waiting.status, 200);
    assert.equal(waiting.body.status, 'WAITING');

    const matched = await s.post('/api/match/join', 'tok_caller', {
      chatType: 'VOICE',
      genderFilter: 'FEMALE',
      userGender: 'MALE'
    });
    assert.equal(matched.status, 200);
    assert.equal(matched.body.status, 'MATCHED', 'the match still happens: the filter is skipped, not the pair');
    assert.equal(matched.body.genderFilterApplied, false);

    const cost = BASE + GENDER_FILTER_SURCHARGE_COINS;
    assert.equal(matched.body.costCoins, cost, 'the caller was charged for the filter');
    assert.equal(await balance(s.ledger, CALLER), START_COINS - cost + GENDER_FILTER_SURCHARGE_COINS);
    assert.equal(await balance(s.ledger, PARTNER), START_COINS - BASE, 'the partner paid no surcharge and gets nothing back');
    assert.equal(matched.body.wallet.pointsBalance, START_COINS - cost + GENDER_FILTER_SURCHARGE_COINS, 'the wallet returned is the one after the refund');

    assert.deepEqual(matched.body.filterRefunds, [
      { uid: CALLER, coins: GENDER_FILTER_SURCHARGE_COINS, duplicate: false }
    ]);

    const refunds = await refundRows(s.ledger, CALLER);
    assert.equal(refunds.length, 1, 'the refund is a ledger row, not a silent balance edit');
    assert.equal(refunds[0].delta, GENDER_FILTER_SURCHARGE_COINS);
    assert.equal(refunds[0].metadata?.reason, 'GENDER_FILTER_UNAVAILABLE');
    assert.equal(refunds[0].referenceId, matched.body.matchId);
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

    const cost = BASE + GENDER_FILTER_SURCHARGE_COINS;
    assert.equal(await balance(s.ledger, CALLER), START_COINS - cost, 'the surcharge stays charged');
    assert.equal(await balance(s.ledger, PARTNER), START_COINS - BASE);
    assert.equal(matched.body.filterRefunds, undefined);
    assert.equal((await refundRows(s.ledger, CALLER)).length, 0);
  } finally {
    await s.close();
  }
});

test('the side that paid the surcharge is refunded even when it is the waiting partner', async () => {
  const s = await boot();
  try {
    // The partner queues with a filter of its own; the caller declares no gender.
    const waiting = await s.post('/api/match/join', 'tok_partner', {
      chatType: 'VOICE',
      genderFilter: 'MALE',
      userGender: 'FEMALE'
    });
    assert.equal(waiting.body.status, 'WAITING');

    const matched = await s.post('/api/match/join', 'tok_caller', { chatType: 'VOICE' });
    assert.equal(matched.body.status, 'MATCHED');
    assert.equal(matched.body.partnerGenderFilterApplied, false);

    const partnerCost = BASE + GENDER_FILTER_SURCHARGE_COINS;
    assert.equal(await balance(s.ledger, PARTNER), START_COINS - partnerCost + GENDER_FILTER_SURCHARGE_COINS);
    assert.equal(await balance(s.ledger, CALLER), START_COINS - BASE, 'the caller paid no surcharge');
    assert.deepEqual(matched.body.filterRefunds, [
      { uid: PARTNER, coins: GENDER_FILTER_SURCHARGE_COINS, duplicate: false }
    ]);
    assert.equal((await refundRows(s.ledger, PARTNER)).length, 1);
  } finally {
    await s.close();
  }
});

test('a retry cannot refund the same match twice', async () => {
  const s = await boot();
  try {
    await s.post('/api/match/join', 'tok_partner', { chatType: 'VOICE' });
    const matched = await s.post('/api/match/join', 'tok_caller', {
      chatType: 'VOICE',
      genderFilter: 'FEMALE',
      userGender: 'MALE',
      idempotencyKey: 'join-1'
    });
    const settled = await balance(s.ledger, CALLER);
    const cost = BASE + GENDER_FILTER_SURCHARGE_COINS;
    assert.equal(settled, START_COINS - cost + GENDER_FILTER_SURCHARGE_COINS);

    // The client retries the join with the same idempotency key: it gets the match it already
    // has, and no second charge or refund.
    const retried = await s.post('/api/match/join', 'tok_caller', {
      chatType: 'VOICE',
      genderFilter: 'FEMALE',
      userGender: 'MALE',
      idempotencyKey: 'join-1'
    });
    assert.equal(retried.status, 200);
    assert.equal(retried.body.matchId, matched.body.matchId);
    assert.equal(await balance(s.ledger, CALLER), settled, 'a retry moves no money');

    // And the refund itself is idempotent on the match, so a replayed call cannot pay twice.
    const replay = await s.ledger.refundMatchCapture({
      uid: CALLER,
      amount: GENDER_FILTER_SURCHARGE_COINS,
      matchId: matched.body.matchId,
      reason: 'GENDER_FILTER_UNAVAILABLE'
    });
    assert.equal(replay.duplicate, true);
    assert.equal(await balance(s.ledger, CALLER), settled);
    assert.equal((await refundRows(s.ledger, CALLER)).length, 1);
  } finally {
    await s.close();
  }
});
