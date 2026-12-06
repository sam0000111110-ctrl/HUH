// A boost is 24 hours from the newest boost charge, so selling a second one inside the window
// would take 100 coins and hand back only the remainder of the first. This pins the refusal.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const env = (dataFile) => ({
  NODE_ENV: 'test',
  LIVEKIT_URL: 'wss://livekit.test.invalid',
  LIVEKIT_API_KEY: 'lk_key',
  LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
  ALLOW_DEV_AUTH: 'true',
  FIREBASE_PROJECT_ID: 'huh-test',
  MONEY_APP_CHECK_MODE: 'OFF',
  APP_CHECK_MODE: 'OFF',
  FIRST_PURCHASE_BONUS_PERCENT: '0',
  RANK_GIFT_DISCOUNT_ENABLED: 'false',
  DATA_FILE: dataFile
});

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'huh-boost-'));
  const ledger = new MemoryLedgerStore({ nowProvider: () => Date.now() });
  const srv = createCallServer({ env: env(path.join(dir, 'calls.json')), ledger });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${srv.server.address().port}`;
  const { user, wallet } = ledger._ensureUserSync({ uid: 'booster' });
  user.ageVerified = true;
  user.ageVerificationStatus = 'VERIFIED';
  wallet.pointsBalance = 1000;
  const spend = (key) =>
    fetch(`${base}/api/wallet/spend`, {
      method: 'POST',
      headers: { authorization: 'Bearer dev:booster', 'content-type': 'application/json' },
      body: JSON.stringify({ entryType: 'BOOST_PROFILE', idempotencyKey: key })
    }).then(async (r) => ({ status: r.status, body: await r.json() }));
  return { srv, ledger, spend };
}

test('a second boost inside the window is refused, not sold', async () => {
  const { srv, ledger, spend } = await boot();
  try {
    const first = await spend('boost_1');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.ok(first.body.boostedUntilMs > Date.now(), 'the first boost is active');
    const afterFirst = ledger._ensureUserSync({ uid: 'booster' }).wallet.pointsBalance;

    const second = await spend('boost_2');
    assert.equal(second.status, 409, `a second boost must be refused, got ${second.status}`);
    assert.equal(second.body.error, 'BOOST_ALREADY_ACTIVE');
    assert.ok(second.body.boostedUntilMs > Date.now(), 'the refusal says when the current boost ends');

    const afterSecond = ledger._ensureUserSync({ uid: 'booster' }).wallet.pointsBalance;
    assert.equal(afterSecond, afterFirst, 'the refused purchase took nothing');
  } finally {
    srv.server.close();
  }
});

test('the same boost request replayed with its own key charges once', async () => {
  const { srv, ledger, spend } = await boot();
  try {
    const first = await spend('same_key');
    assert.equal(first.status, 200);
    const balance = ledger._ensureUserSync({ uid: 'booster' }).wallet.pointsBalance;
    const replay = await spend('same_key');
    assert.ok(replay.status === 200 || replay.status === 409, `replay answers cleanly, got ${replay.status}`);
    assert.equal(ledger._ensureUserSync({ uid: 'booster' }).wallet.pointsBalance, balance, 'no second charge for the same key');
  } finally {
    srv.server.close();
  }
});

test('a boost granted by a subscription also blocks a paid one', async () => {
  const { srv, ledger, spend } = await boot();
  try {
    // The subscription grant appends its own entry type (ledgerStore.js:1119); both types count as
    // a boost, so a paid boost on top of a subscription boost is refused too.
    const wallet = ledger._ensureUserSync({ uid: 'booster' }).wallet;
    ledger._appendLedgerSync({
      uid: 'booster', entryType: 'SUBSCRIPTION_BOOST', bucket: 'POINTS', delta: 0,
      balanceAfter: wallet.pointsBalance, idempotencyKey: 'sub_boost_1', referenceId: 'order_1',
      description: 'boost within subscription', metadata: {}
    });
    const until = await ledger.getActiveBoostUntil('booster');
    assert.ok(until > Date.now(), 'the subscription boost is active');

    const paid = await spend('boost_after_sub');
    assert.equal(paid.status, 409, 'a paid boost on top of a subscription boost is refused');
    assert.equal(paid.body.error, 'BOOST_ALREADY_ACTIVE');
  } finally {
    srv.server.close();
  }
});
