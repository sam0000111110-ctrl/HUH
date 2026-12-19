// Matching quality: a short memory of the partners an account has just met, and wait-time aging.
//
// docs/VETERAN_PRACTICES_AUDIT.md item 11 is the finding this answers: the queue is first-come-first
// served with boosts ahead of it, so the same two accounts can be paired twice in a row - the
// single most common complaint about random-chat products - and an account that has waited a minute
// is treated exactly like one that arrived a second ago.
//
// Both live behind one switch, `MATCH_QUALITY_ENABLED`, off by default. What is proven here:
//
//   * off, the queue is the queue it was: the same pair is paired twice in a row, an account that
//     declared no gender is refused at any wait, and a boost still outranks everyone;
//   * on, a recent partner is skipped while another candidate fits, and the skip yields when none
//     does, so the memory can never leave two accounts waiting;
//   * on, the memory expires: a pair may meet again once the window has passed;
//   * on, waiting widens what an account accepts: after `relaxAfterMs` a gender filter stops
//     refusing a partner who never declared a gender, and the surcharge comes back through the
//     existing refund path, so the price of a match does not change;
//   * the queue order is not touched, so a paid boost keeps its place, and the 90 s queue expiry is
//     unchanged either way.
//
// What this file cannot prove: that users feel any of it. There is no measurement of rematch rate or
// of how many people leave a wait, because nothing here has a real population in it. The numbers are
// windows, not outcomes, and docs/FLAG_REGISTER.md says so in its own row.

// Balances are pinned in the last test, so the economy levers that move them run off.
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer, resolveFeatureFlags } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import {
  MATCH_COSTS,
  MATCH_FILTER_SURCHARGE_COINS,
  MATCH_QUALITY_DEFAULTS,
  RealtimeBroadcastAndMatchEngine
} from '../src/realtimeEngine.js';

const T0 = 1_760_000_000_000;

/** An engine on a clock the test moves by hand. */
function engineAt(quality) {
  let nowMs = T0;
  const engine = new RealtimeBroadcastAndMatchEngine({ nowProvider: () => nowMs });
  if (quality) engine.setMatchQuality(quality);
  return {
    engine,
    advance: (ms) => {
      nowMs += ms;
    },
    join: (uid, extra = {}) =>
      engine.joinMatchQueue({ uid, displayName: uid, age: 25, chatType: 'TEXT', ...extra })
  };
}

/** Ends whatever the pair is in, so both may join again. */
async function part(engine, uid) {
  await engine.leaveMatchQueueOrSession({ uid });
}

// ---------------------------------------------------------------------------------------------
// Off is the queue it was
// ---------------------------------------------------------------------------------------------

test('off, the same two accounts are paired twice in a row - the defect this work answers', async () => {
  const { engine, join } = engineAt(null);
  assert.equal(join('a').status, 'WAITING');
  const first = join('b');
  assert.equal(first.status, 'MATCHED');
  assert.equal(first.partnerUid, 'a');

  await part(engine, 'a');
  await part(engine, 'b');

  assert.equal(join('a').status, 'WAITING');
  const second = join('b');
  assert.equal(second.status, 'MATCHED');
  assert.equal(second.partnerUid, 'a', 'off, nothing remembers that these two just met');
  assert.equal(engine.recentPartners.size, 0, 'and nothing is written to remember them');
});

test('off, an account that declared no gender is refused a filtered deck however long it waits', () => {
  const { engine, advance, join } = engineAt(null);
  assert.equal(join('filtered', { genderFilter: 'FEMALE' }).status, 'WAITING');
  // An entry expires after 90 s without a poll, so a two-minute wait is two windows and a poll - the
  // cadence the app itself produces.
  advance(60_000);
  assert.equal(engine.pollMatchQueue('filtered').status, 'WAITING', 'still in the queue at a minute');
  advance(60_000);
  assert.equal(engine.pollMatchQueue('filtered').status, 'WAITING', 'and at two minutes');
  assert.equal(join('undeclared').status, 'WAITING', 'the filter is a promise the queue keeps, off');
  assert.equal(engine.getActiveMatch('undeclared'), null);
});

test('off, a boost outranks an account that has waited two minutes', () => {
  const { engine, advance, join } = engineAt(null);
  join('waiter', { blockedUids: ['boosted'] });
  advance(120_000);
  engine.pollMatchQueue('waiter');
  join('boosted', { blockedUids: ['waiter'], boostedUntilMs: T0 + 600_000 });
  const result = join('caller');
  assert.equal(result.status, 'MATCHED');
  assert.equal(result.partnerUid, 'boosted', 'off, waiting ages nothing and the boost stays absolute');
});

// ---------------------------------------------------------------------------------------------
// On: the recent-partner memory
// ---------------------------------------------------------------------------------------------

test('on, a partner this account just met is skipped while another candidate fits', async () => {
  // Two waiters who block each other stay in the queue together, so the caller has a choice, and the
  // clock separates them: without the separation the queue order alone would decide the test, and it
  // would pass with the memory switched off.
  const { engine, advance, join } = engineAt({ enabled: true });
  assert.equal(join('a', { blockedUids: ['c'] }).status, 'WAITING');
  advance(1_000);
  assert.equal(join('c', { blockedUids: ['a'] }).status, 'WAITING');
  advance(1_000);
  const first = join('b');
  assert.equal(first.status, 'MATCHED');
  assert.equal(first.partnerUid, 'a', 'first come first served, nobody met anybody yet');

  await part(engine, 'a');
  await part(engine, 'b');

  advance(1_000);
  assert.equal(join('a', { blockedUids: ['c'] }).status, 'WAITING');
  advance(1_000);
  assert.equal(join('c', { blockedUids: ['a'] }).status, 'WAITING');
  advance(1_000);
  const second = join('b');
  assert.equal(second.status, 'MATCHED');
  assert.equal(second.partnerUid, 'c', 'a is first in the queue but was just met, so the queue takes c');
});

test('on, the exclusion yields rather than starving a user when the queue is thin', async () => {
  const { engine, join } = engineAt({ enabled: true });
  assert.equal(join('a').status, 'WAITING');
  const first = join('b');
  assert.equal(first.partnerUid, 'a');

  await part(engine, 'a');
  await part(engine, 'b');

  assert.equal(join('a').status, 'WAITING');
  const second = join('b');
  assert.equal(second.status, 'MATCHED', 'nobody else is waiting, so the memory yields');
  assert.equal(second.partnerUid, 'a');
});

test('on, the memory expires: the same pair may meet again after the window', async () => {
  const { engine, advance, join } = engineAt({ enabled: true, recentPartnerTtlMs: 1_000 });
  assert.equal(join('a').status, 'WAITING');
  assert.equal(join('b').partnerUid, 'a');
  await part(engine, 'a');
  await part(engine, 'b');

  assert.equal(join('a').status, 'WAITING');
  advance(1_500);
  assert.equal(engine.pollMatchQueue('a').status, 'WAITING', 'the waiter is still there, past the window');
  const second = join('b');
  assert.equal(second.status, 'MATCHED');
  assert.equal(second.partnerUid, 'a', 'the window has passed, so the memory no longer skips');
});

test('on, the memory is bounded: only the last few partners are remembered', () => {
  const { engine } = engineAt({ enabled: true, recentPartnerLimit: 2 });
  engine._recordPartners('a', 'p1');
  engine._recordPartners('a', 'p2');
  engine._recordPartners('a', 'p3');
  assert.deepEqual(engine.recentPartners.get('a').map((entry) => entry.partnerUid), ['p3', 'p2']);
  assert.deepEqual([...engine._recentPartnerUids('a')].sort(), ['p2', 'p3']);
});

// ---------------------------------------------------------------------------------------------
// On: wait-time aging
// ---------------------------------------------------------------------------------------------

test('on, waiting widens acceptance: a filtered account takes an undeclared partner after the window', () => {
  const { engine, advance, join } = engineAt({ enabled: true });
  assert.equal(join('filtered', { genderFilter: 'FEMALE', userGender: 'MALE' }).status, 'WAITING');

  // At five seconds the filter still refuses the pair, exactly as it does today.
  advance(5_000);
  engine.pollMatchQueue('filtered');
  assert.equal(join('undeclared_early').status, 'WAITING', 'five seconds is not long enough to age');

  advance(55_000); // 60 s total, the default relaxAfterMs
  engine.pollMatchQueue('filtered');
  const aged = join('undeclared_late');
  assert.equal(aged.status, 'MATCHED', 'a minute of waiting buys a partner the filter would have refused');
  assert.equal(aged.partnerUid, 'filtered');
  assert.equal(aged.partnerGenderFilterApplied, false, 'the filter could not be met, so it is not reported applied');
  assert.equal(aged.partnerFilterRefundCoins, MATCH_FILTER_SURCHARGE_COINS, 'and its surcharge is owed back');
});

test('on, aging never matches a declared wrong gender - only an undeclared one', () => {
  const { engine, advance, join } = engineAt({ enabled: true });
  assert.equal(join('filtered', { genderFilter: 'FEMALE' }).status, 'WAITING');
  advance(120_000);
  engine.pollMatchQueue('filtered');
  const result = join('declared_male', { userGender: 'MALE' });
  assert.equal(result.status, 'WAITING', 'a partner who says he is male is refused at any age');
});

test('on, a boost is still absolute: aging widens acceptance, it does not reorder the queue', () => {
  // The boost is bought with coins and has no refund path, so a long waiter is not put ahead of it.
  // Among unboosted accounts the queue already serves the longest waiter first, and that is the whole
  // of aging's fairness claim; this test pins the limit so nobody reads it in later.
  const { engine, advance, join } = engineAt({ enabled: true });
  join('waiter', { blockedUids: ['boosted'] });
  advance(120_000);
  engine.pollMatchQueue('waiter');
  join('boosted', { blockedUids: ['waiter'], boostedUntilMs: T0 + 600_000 });

  const result = join('caller');
  assert.equal(result.status, 'MATCHED');
  assert.equal(result.partnerUid, 'boosted', 'a paid boost keeps its place ahead of a long waiter');
});

test('on, among unboosted accounts the longest waiter is still the one considered first', () => {
  const { engine, advance, join } = engineAt({ enabled: true });
  join('waiter', { blockedUids: ['newcomer'] });
  advance(45_000);
  engine.pollMatchQueue('waiter');
  join('newcomer', { blockedUids: ['waiter'] });
  const result = join('caller');
  assert.equal(result.partnerUid, 'waiter', 'first come, first served - the order aging leaves alone');
});

test('on, the queue still expires an entry that stops heartbeating, at 90 s', () => {
  const { advance, join } = engineAt({ enabled: true });
  assert.equal(join('silent').status, 'WAITING');
  advance(91_000);
  const result = join('caller');
  assert.equal(result.status, 'WAITING', 'the silent entry is gone, not paired');
  assert.deepEqual(result.expiredEntries.map((entry) => entry.uid), ['silent']);
});

// ---------------------------------------------------------------------------------------------
// The switch itself
// ---------------------------------------------------------------------------------------------

test('the switch is off unless the environment says true, and it moves no other flag', () => {
  const withoutKey = (flags) => {
    const copy = { ...flags };
    delete copy.matchQualityEnabled;
    return copy;
  };
  assert.equal(resolveFeatureFlags({}).matchQualityEnabled, false, 'unset means off');
  assert.equal(resolveFeatureFlags({ MATCH_QUALITY_ENABLED: '' }).matchQualityEnabled, false, 'empty means off');
  assert.equal(resolveFeatureFlags({ MATCH_QUALITY_ENABLED: 'false' }).matchQualityEnabled, false);
  assert.equal(resolveFeatureFlags({ MATCH_QUALITY_ENABLED: 'yes' }).matchQualityEnabled, false, 'only true is true');
  assert.equal(resolveFeatureFlags({ MATCH_QUALITY_ENABLED: ' TRUE ' }).matchQualityEnabled, true, 'trimmed and case-folded');
  assert.deepEqual(
    withoutKey(resolveFeatureFlags({})),
    withoutKey(resolveFeatureFlags({ MATCH_QUALITY_ENABLED: 'true' })),
    'the new variable changes this flag and nothing else'
  );
});

test('the window falls back to the default instead of being honoured as zero', () => {
  const engine = new RealtimeBroadcastAndMatchEngine({ nowProvider: () => T0 });
  assert.deepEqual(engine.matchQuality, { ...MATCH_QUALITY_DEFAULTS }, 'a fresh engine is off');
  assert.equal(engine.setMatchQuality({ enabled: true, relaxAfterMs: 0 }).relaxAfterMs, 60_000);
  assert.equal(engine.setMatchQuality({ enabled: true, relaxAfterMs: -5 }).relaxAfterMs, 60_000);
  assert.equal(engine.setMatchQuality({ enabled: true, relaxAfterMs: 'nonsense' }).relaxAfterMs, 60_000);
  assert.equal(engine.setMatchQuality({ enabled: true, relaxAfterMs: 5_000 }).relaxAfterMs, 5_000);
});

test('turning the switch off forgets what it remembered', () => {
  const engine = new RealtimeBroadcastAndMatchEngine({ nowProvider: () => T0 });
  engine.setMatchQuality({ enabled: true });
  engine._recordPartners('a', 'b');
  assert.equal(engine.recentPartners.size, 2, 'one entry per side of the pair');
  engine.setMatchQuality({ enabled: false });
  assert.equal(engine.recentPartners.size, 0);
  assert.equal(engine._recentPartnerUids('a'), null);
});

// ---------------------------------------------------------------------------------------------
// The money: a waived filter is refunded, and the price of a match does not move
// ---------------------------------------------------------------------------------------------

const CALLER = 'quality_caller';
const PARTNER = 'quality_partner';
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
  const post = async (path, token, body = {}) => {
    const r = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body)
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
const rows = async (ledger, uid, entryType) =>
  (await ledger.getWalletSummary(uid, 20)).transactions.filter((t) => t.entryType === entryType);

test('on, a filter waived by aging is refunded: the buyer pays the base price, not the surcharge', async () => {
  // One millisecond of aging, so the partner is past the window by the time the caller joins. The
  // clock is the only thing shortened here; the window itself is tested on the engine above.
  const s = await boot({ MATCH_QUALITY_ENABLED: 'true', MATCH_AGING_RELAX_AFTER_MS: '1' });
  try {
    const waiting = await s.post('/api/match/join', 'tok_partner', {
      chatType: 'VOICE',
      genderFilter: 'FEMALE',
      userGender: 'MALE'
    });
    assert.equal(waiting.body.status, 'WAITING');

    const matched = await s.post('/api/match/join', 'tok_caller', { chatType: 'VOICE' });
    assert.equal(matched.body.status, 'MATCHED');
    assert.equal(matched.body.partnerGenderFilterApplied, false, 'the aged filter could not be met');
    assert.equal(matched.body.partnerFilterRefundCoins, MATCH_FILTER_SURCHARGE_COINS);

    // The partner bought a 2-coin filter, the filter was waived, and the 2 coins came back. What the
    // partner paid for the match is the base price, which is what a match costs without a filter.
    assert.equal(await balance(s.ledger, PARTNER), START_COINS - BASE, 'the partner paid the base price');
    assert.equal(await balance(s.ledger, CALLER), START_COINS - BASE, 'and so did the caller');
    assert.equal((await rows(s.ledger, PARTNER, 'MATCH_REFUND')).length, 1, 'the surcharge came back as a refund row');
    assert.equal((await rows(s.ledger, PARTNER, 'MATCH_SPEND')).length, 1, 'and the match was charged once');
  } finally {
    await s.close();
  }
});

test('off, the same pair never matches, so nothing is charged and nothing is refunded', async () => {
  const s = await boot();
  try {
    const waiting = await s.post('/api/match/join', 'tok_partner', {
      chatType: 'VOICE',
      genderFilter: 'FEMALE',
      userGender: 'MALE'
    });
    assert.equal(waiting.body.status, 'WAITING');

    const refused = await s.post('/api/match/join', 'tok_caller', { chatType: 'VOICE' });
    assert.equal(refused.body.status, 'WAITING', 'off, the filter is kept and the pair is not made');

    const partnerCost = BASE + MATCH_FILTER_SURCHARGE_COINS;
    assert.equal(await balance(s.ledger, PARTNER), START_COINS - partnerCost, 'the partner still holds its charge');
    assert.equal(await balance(s.ledger, CALLER), START_COINS - BASE, 'and the caller holds its own');
    assert.equal((await rows(s.ledger, PARTNER, 'MATCH_SPEND')).length, 0, 'a hold is not a charge');
    assert.equal((await rows(s.ledger, PARTNER, 'MATCH_REFUND')).length, 0);
  } finally {
    await s.close();
  }
});

test('the flags endpoint and /health report the switch, so a deploy can check it', async () => {
  const off = await boot();
  try {
    assert.equal((await off.get('/api/config/flags')).body.matchQualityEnabled, false);
    assert.equal((await off.get('/health')).body.featureFlags.matchQualityEnabled, false);
  } finally {
    await off.close();
  }
  const on = await boot({ MATCH_QUALITY_ENABLED: 'true' });
  try {
    assert.equal((await on.get('/api/config/flags')).body.matchQualityEnabled, true);
    assert.equal((await on.get('/health')).body.featureFlags.matchQualityEnabled, true);
  } finally {
    await on.close();
  }
});
