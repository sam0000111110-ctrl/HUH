// A refunded purchase keeps its token, so the app can ask again with the same token after the coins
// were clawed back. Answering "already credited" there tells the buyer the opposite of what
// happened, and a wallet that did not change looks like a lost purchase.
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

async function boot() {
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
      orderId: 'GPA.void.1',
      purchaseState: 0,
      acknowledged: true,
      obfuscatedExternalAccountId: expectedObfuscatedAccountId
    })
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    ledger,
    close: () => new Promise((r) => server.close(r))
  };
}

function verify(baseUrl, uid, token) {
  return fetch(`${baseUrl}/api/billing/verify-play-purchase`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer u:${uid}` },
    body: JSON.stringify({ packageName: 'com.aistudio.ayer.live', productId: 'ayer_coins_100', purchaseToken: token })
  }).then(async (r) => ({ status: r.status, json: await r.json() }));
}

test('a refunded token is refused, not reported as already credited', async () => {
  const s = await boot();
  try {
    const first = await verify(s.baseUrl, 'buyer_void', 'pt_void_1');
    assert.equal(first.status, 200);
    assert.equal(first.json.creditedCoins, 110);

    const voided = await s.ledger.processVoidedPurchase({ purchaseToken: 'pt_void_1' });
    assert.equal(voided.duplicate, undefined);

    const again = await verify(s.baseUrl, 'buyer_void', 'pt_void_1');
    assert.equal(again.status, 409);
    assert.equal(again.json.error, 'PURCHASE_VOIDED');
    assert.equal(again.json.alreadyCredited, undefined);

    const { wallet } = await s.ledger.ensureUser({ uid: 'buyer_void' });
    assert.equal(wallet.pointsBalance, 0);
    assert.equal(wallet.debtCoins, 0);
  } finally { await s.close(); }
});
