// A custom Play verifier answers for Google, so its answer is held to the same bar as Google's:
// the real API path refuses a purchase that is not in state 0 or that is already consumed. Before
// this, a custom verifier that reported a canceled purchase still credited the coins.
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

function boot(verifierResult) {
  const ledger = new MemoryLedgerStore();
  const env = {
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    ANDROID_PACKAGE_NAME: 'com.aistudio.ayer.live',
    ADMIN_UIDS: 'admin_1'
  };
  const { server } = createCallServer({
    env,
    ledger,
    tokenVerifier: async (token) => (token.startsWith('u:')
      ? { uid: token.slice(2), name: token.slice(2), email: `${token.slice(2)}@example.com` }
      : null),
    playBillingVerifier: async ({ expectedObfuscatedAccountId }) => ({
      orderId: 'GPA.custom.1',
      acknowledged: true,
      obfuscatedExternalAccountId: expectedObfuscatedAccountId,
      ...verifierResult
    })
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      baseUrl: `http://127.0.0.1:${server.address().port}`,
      ledger,
      close: () => new Promise((r) => server.close(r))
    }));
  });
}

function verify(baseUrl, uid) {
  return fetch(`${baseUrl}/api/billing/verify-play-purchase`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer u:${uid}` },
    body: JSON.stringify({ packageName: 'com.aistudio.ayer.live', productId: 'ayer_coins_100', purchaseToken: `pt_${uid}` })
  }).then(async (r) => ({ status: r.status, json: await r.json() }));
}

test('a custom verifier cannot pass a canceled purchase', async () => {
  const s = await boot({ purchaseState: 1 });
  try {
    const r = await verify(s.baseUrl, 'buyer_canceled');
    assert.equal(r.status, 402);
    assert.equal(r.json.error, 'PLAY_PURCHASE_NOT_COMPLETED');
    const { wallet } = await s.ledger.ensureUser({ uid: 'buyer_canceled' });
    assert.equal(wallet.pointsBalance, 0);
  } finally { await s.close(); }
});

test('a custom verifier cannot pass a pending purchase', async () => {
  const s = await boot({ purchaseState: 2 });
  try {
    const r = await verify(s.baseUrl, 'buyer_pending');
    assert.equal(r.status, 402);
    assert.equal(r.json.error, 'PLAY_PURCHASE_NOT_COMPLETED');
  } finally { await s.close(); }
});

test('a custom verifier cannot pass a purchase that was already consumed', async () => {
  const s = await boot({ purchaseState: 0, consumptionState: 1 });
  try {
    const r = await verify(s.baseUrl, 'buyer_consumed');
    assert.equal(r.status, 409);
    assert.equal(r.json.error, 'PLAY_PURCHASE_ALREADY_CONSUMED');
    const { wallet } = await s.ledger.ensureUser({ uid: 'buyer_consumed' });
    assert.equal(wallet.pointsBalance, 0);
  } finally { await s.close(); }
});

test('a custom verifier reporting a completed purchase still credits', async () => {
  const s = await boot({ purchaseState: 0, consumptionState: 0 });
  try {
    const r = await verify(s.baseUrl, 'buyer_ok');
    assert.equal(r.status, 200);
    assert.equal(r.json.creditedCoins, 110);
  } finally { await s.close(); }
});

test('a custom verifier that omits the purchase state is refused, not treated as completed', async () => {
  const s = await boot({});
  try {
    const r = await verify(s.baseUrl, 'buyer_nostate');
    assert.equal(r.status, 402);
    assert.equal(r.json.error, 'PLAY_PURCHASE_NOT_COMPLETED');
    const { wallet } = await s.ledger.ensureUser({ uid: 'buyer_nostate' });
    assert.equal(wallet.pointsBalance, 0);
  } finally { await s.close(); }
});
