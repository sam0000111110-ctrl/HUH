// The app must show the price the server will charge. These tests pin the public price list
// to the same functions that charge, so a display price cannot drift from a real one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore, SERVER_GIFT_CATALOG } from '../src/ledgerStore.js';
import { DEFAULT_GIFT_CATALOG } from '../src/gifts.js';
import { calculateMatchCost, MATCH_COSTS } from '../src/realtimeEngine.js';
import {
  MATCH_CHAT_TYPES,
  MATCH_FILTER_SURCHARGE,
  buildMatchPriceTable,
  buildPricingView
} from '../src/pricingCatalog.js';

function startTestServer(envOverrides = {}) {
  const ledger = new MemoryLedgerStore();
  const env = {
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    ANDROID_PACKAGE_NAME: 'com.aistudio.ayer.live',
    ADMIN_UIDS: 'admin_1',
    BANK_ENCRYPTION_KEY: 'a'.repeat(64),
    ...envOverrides
  };
  const { server } = createCallServer({ env, ledger, tokenVerifier: async () => null });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        ledger,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

test('every published match price is the price the server charges', () => {
  const table = buildMatchPriceTable();
  assert.equal(table.length, MATCH_CHAT_TYPES.length * 4);
  for (const row of table) {
    assert.equal(
      row.amount,
      calculateMatchCost({ chatType: row.chatType, genderFilter: row.genderFilter, countryFilter: row.countryFilter }),
      `${row.chatType}/${row.genderFilter}/${row.countryFilter}`
    );
    assert.ok(row.amount > 0);
  }
  // Every type and every filter combination is present exactly once.
  const seen = new Set(table.map((r) => `${r.chatType}:${r.genderFilter}:${r.countryFilter}`));
  assert.equal(seen.size, table.length);
  for (const chatType of MATCH_CHAT_TYPES) {
    for (const g of ['ANY', 'SET']) {
      for (const c of ['ANY', 'SET']) {
        assert.ok(seen.has(`${chatType}:${g}:${c}`), `missing ${chatType}/${g}/${c}`);
      }
    }
  }
});

test('the filter surcharge in the price list is the surcharge the server applies', () => {
  for (const chatType of MATCH_CHAT_TYPES) {
    const base = calculateMatchCost({ chatType, genderFilter: 'ANY', countryFilter: 'ANY' });
    assert.equal(base, MATCH_COSTS[chatType]);
    assert.equal(calculateMatchCost({ chatType, genderFilter: 'SET', countryFilter: 'ANY' }), base + MATCH_FILTER_SURCHARGE);
    assert.equal(calculateMatchCost({ chatType, genderFilter: 'ANY', countryFilter: 'SET' }), base + MATCH_FILTER_SURCHARGE);
    assert.equal(
      calculateMatchCost({ chatType, genderFilter: 'SET', countryFilter: 'SET' }),
      base + MATCH_FILTER_SURCHARGE * 2
    );
  }
});

test('the price view carries the live economy numbers, not hardcoded ones', () => {
  const view = buildPricingView({
    callCoinsPerMinute: 7,
    dailyBonusCoins: 10,
    coinsPerUsd: 250,
    economyConfig: {
      hostCommissionPercent: 55,
      agentCommissionPercent: 20,
      platformCommissionPercent: 25,
      minPlatformPercent: 15,
      dailyFreeRewardCapCoins: 25,
      minPayoutCoins: 500
    }
  });
  assert.equal(view.callCoinsPerMinute, 7);
  assert.equal(view.coinsPerUsd, 250);
  assert.equal(view.dailyBonusCoins, 10);
  assert.equal(view.minPayoutCoins, 500);
  assert.equal(view.commissions.hostCommissionPercent, 55);
  assert.equal(view.matchCosts.VIDEO, MATCH_COSTS.VIDEO);
});

test('GET /api/pricing is public and returns the server call price', async () => {
  const srv = await startTestServer({ CALL_MINUTE_COINS: '9' });
  try {
    const res = await fetch(`${srv.baseUrl}/api/pricing`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.callCoinsPerMinute, 9);
    assert.equal(body.matchPriceTable.length, MATCH_CHAT_TYPES.length * 4);
    assert.equal(body.coinsPerUsd, 250);
    for (const row of body.matchPriceTable) {
      assert.equal(row.amount, calculateMatchCost(row));
    }
    assert.ok(body.dailyFreeRewardCapCoins > 0);
    assert.equal(body.dailyBonusCoins, 10, 'the daily bonus must not be published as 0');
    assert.ok(body.minPayoutCoins >= 1);
    assert.ok(body.commissions.minPlatformPercent >= 15);
  } finally {
    await srv.close();
  }
});

test('the price view publishes the minimum supported version, and 0 means no floor', () => {
  assert.equal(buildPricingView({}).minSupportedVersionCode, 0, 'nothing published means no gate');
  assert.equal(buildPricingView({ minSupportedVersionCode: '123' }).minSupportedVersionCode, 123);
  // The economy config is not a second lever: a value there is not published, because the column
  // and the admin field it would need do not exist. One lever that works beats two where one lies.
  assert.equal(buildPricingView({ economyConfig: { minSupportedVersionCode: 456 } }).minSupportedVersionCode, 0);
  // Anything that is not a usable version code publishes as 0, never as a number a client could
  // compare against by accident.
  for (const junk of [null, undefined, 0, -5, 'abc', NaN, 1.5e309]) {
    assert.equal(buildPricingView({ minSupportedVersionCode: junk }).minSupportedVersionCode, 0, String(junk));
  }
});

test('GET /api/pricing carries the minimum supported version, and 0 means no gate', async () => {
  // The payload is the half that was missing: without this key the client parsed 0 on every launch
  // and the blocking screen could never appear, whatever the comparison said.
  const plain = await startTestServer({});
  try {
    const res = await fetch(`${plain.baseUrl}/api/pricing`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(Object.prototype.hasOwnProperty.call(body, 'minSupportedVersionCode'), 'the key is in the payload');
    assert.equal(body.minSupportedVersionCode, 0, 'unset publishes 0, which the client reads as no gate');
  } finally {
    await plain.close();
  }
  const set = await startTestServer({ MIN_SUPPORTED_VERSION_CODE: '1000100' });
  try {
    const body = await (await fetch(`${set.baseUrl}/api/pricing`)).json();
    assert.equal(body.minSupportedVersionCode, 1000100);
  } finally {
    await set.close();
  }
});

test('the seeded gift catalog still charges the prices the app shipped with', () => {
  for (const [giftId, legacy] of Object.entries(SERVER_GIFT_CATALOG)) {
    const seeded = DEFAULT_GIFT_CATALOG.find((g) => g.giftId === giftId);
    assert.ok(seeded, `gift ${giftId} missing from the seeded catalog`);
    assert.equal(seeded.coinsCost, legacy.coinsCost, `gift ${giftId} changed price without a migration`);
  }
  assert.equal(DEFAULT_GIFT_CATALOG.length, Object.keys(SERVER_GIFT_CATALOG).length);
});
