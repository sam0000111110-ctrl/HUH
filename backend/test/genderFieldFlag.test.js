import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer, resolveFeatureFlags } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

// GENDER_FIELD_ENABLED / featureFlags.genderFieldEnabled gates one thing: the profile control
// that lets a person declare a gender. It does not gate the engine's rule. realtimeEngine
// already narrows a gender filter only when the other side declared a value, and already
// refunds the surcharge (H146, reason GENDER_FILTER_UNAVAILABLE) when it could not. This file
// proves the flag-off path is main: the same balances, the same refund row, the same reason,
// with the variable unset and set to anything other than true.
//
// This header is the flag's explanation, because resolveFeatureFlags has none for it: the flag
// is declared on the existing property's line so that no line below it moves and the 93 distinct
// doc citation addresses to server.js below that point keep pointing where they say. That is a
// deliberate trade, not an oversight.
//
// The two amounts are literals on purpose. Importing the engine's constants would let this file
// pass with a surcharge of 0, because the charge and the refund would move together and the
// balance would still come out even. Pinned as read at f6549474.

const CALLER = 'flag_caller';
const PARTNER = 'flag_partner';
const START_COINS = 100;
// MATCH_COSTS.VOICE and the surcharge as they read at commit f6549474, the base of this branch.
// If either changes, this file has to be told so in a commit, not silently follow it.
const BASE = 2;
const SURCHARGE = 2;

process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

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

async function boot(extraEnv = {}) {
  const ledger = await fundedLedger();
  const { server } = createCallServer({
    env: {
      LIVEKIT_URL: 'wss://t.local',
      LIVEKIT_API_KEY: 'k',
      LIVEKIT_API_SECRET: 's-12345678901234567890',
      ...extraEnv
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
  const post = async (path, token, payload = {}) => {
    const r = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload)
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  const get = async (path) => {
    const r = await fetch(base + path);
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  return { ledger, post, get, close: () => new Promise((r) => server.close(r)) };
}

const balance = async (ledger, uid) => (await ledger.getWalletSummary(uid, 20)).wallet.pointsBalance;
const refundRows = async (ledger, uid) =>
  (await ledger.getWalletSummary(uid, 20)).transactions.filter((t) => t.entryType === 'MATCH_REFUND');

test('the flag is off unless the environment says true, and turning it on moves no other flag', () => {
  const withoutKey = (flags) => {
    const { genderFieldEnabled, ...rest } = flags;
    return rest;
  };

  assert.equal(resolveFeatureFlags({}).genderFieldEnabled, false, 'unset means off');
  assert.equal(resolveFeatureFlags({ GENDER_FIELD_ENABLED: '' }).genderFieldEnabled, false, 'empty means off');
  assert.equal(resolveFeatureFlags({ GENDER_FIELD_ENABLED: 'false' }).genderFieldEnabled, false);
  assert.equal(resolveFeatureFlags({ GENDER_FIELD_ENABLED: 'yes' }).genderFieldEnabled, false, 'only true is true');
  assert.equal(resolveFeatureFlags({ GENDER_FIELD_ENABLED: 'true' }).genderFieldEnabled, true);

  assert.deepEqual(
    withoutKey(resolveFeatureFlags({})),
    withoutKey(resolveFeatureFlags({ GENDER_FIELD_ENABLED: 'true' })),
    'the new variable changes this flag and nothing else'
  );
});

test('the flags endpoint reports it, false when off and true when on', async () => {
  const off = await boot();
  try {
    const res = await off.get('/api/config/flags');
    assert.equal(res.status, 200);
    assert.equal(res.body.genderFieldEnabled, false);
  } finally {
    await off.close();
  }

  const on = await boot({ GENDER_FIELD_ENABLED: 'true' });
  try {
    const res = await on.get('/api/config/flags');
    assert.equal(res.status, 200);
    assert.equal(res.body.genderFieldEnabled, true);
  } finally {
    await on.close();
  }
});

test('flag off: a filtered match against a partner who declared no gender still refunds the surcharge', async () => {
  const s = await boot();
  try {
    const waiting = await s.post('/api/match/join', 'tok_partner', { chatType: 'VOICE' });
    assert.equal(waiting.status, 200);
    assert.equal(waiting.body.status, 'WAITING');

    const matched = await s.post('/api/match/join', 'tok_caller', {
      chatType: 'VOICE',
      genderFilter: 'FEMALE',
      userGender: 'MALE'
    });
    assert.equal(matched.status, 200);
    assert.equal(matched.body.status, 'MATCHED');
    assert.equal(matched.body.genderFilterApplied, false, 'the engine skips the filter, as main does');

    const cost = BASE + SURCHARGE;
    assert.equal(matched.body.costCoins, cost);
    assert.equal(await balance(s.ledger, CALLER), START_COINS - cost + SURCHARGE);
    assert.equal(await balance(s.ledger, PARTNER), START_COINS - BASE);
    assert.deepEqual(matched.body.filterRefunds, [
      { uid: CALLER, coins: SURCHARGE, duplicate: false }
    ]);

    const refunds = await refundRows(s.ledger, CALLER);
    assert.equal(refunds.length, 1);
    assert.equal(refunds[0].metadata?.reason, 'GENDER_FILTER_UNAVAILABLE');
  } finally {
    await s.close();
  }
});

test('flag off: a partner who did declare a gender is filtered and charged, as main does', async () => {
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
    assert.equal(matched.body.genderFilterApplied, true);

    const cost = BASE + SURCHARGE;
    assert.equal(await balance(s.ledger, CALLER), START_COINS - cost);
    assert.equal(await balance(s.ledger, PARTNER), START_COINS - BASE);
    assert.equal(matched.body.filterRefunds, undefined);
    assert.equal((await refundRows(s.ledger, CALLER)).length, 0);
  } finally {
    await s.close();
  }
});
