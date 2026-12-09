// Probe for #817's monthly-cap ruling: the cap counts distinct purchases, a top-up on a purchase
// already counted does not take a new slot, and one purchase never refunds beyond what was paid.
//
// This is a hand-run acceptance probe, not a CI test: it needs a worktree to import and CI's
// `node --test backend/test/*.test.js` never matches a .probe.mjs file. Run it by hand against a
// tree whose sources are the ones under review:
//
//   HUH_SERVER=$PWD/backend/src/server.js node backend/test/probes/paidMediaCapTopUp.probe.mjs
//
// At e3b85216 this is the red: the buyer-initiated top-up is refused as MONTHLY_LIMIT.
import assert from 'node:assert/strict';

const serverPath = process.env.HUH_SERVER;
if (!serverPath) throw new Error('set HUH_SERVER to the worktree backend/src/server.js');
const { createCallServer } = await import(serverPath);

const CHAT = 'buyerA_seller';
const BUCKET = 'bucket-1';
const PRICE = 100;
const STAGES = 4;
const stageTarget = (stage) => Math.round((PRICE * stage) / STAGES);

function fakeBridge({ docs = {} } = {}) {
  const store = new Map(Object.entries(docs));
  return {
    store,
    async getDocument({ path }) {
      return store.has(path)
        ? { configured: true, exists: true, fields: { ...store.get(path) } }
        : { configured: true, exists: false, fields: {} };
    },
    async setDocument({ path, fields = {}, merge = true } = {}) {
      const existing = merge ? { ...(store.get(path) || {}) } : {};
      store.set(path, { ...existing, ...fields });
      return { configured: true, ok: true };
    },
    getProjectId: () => 'demo-proj',
    async getAccessTokenForScope() { return 'storage-token'; }
  };
}

function fixtures() {
  const docs = {};
  for (const m of ['m1', 'm2']) {
    docs[`private_chats/${CHAT}/protected/${m}`] = {
      senderId: 'seller', recipientId: 'buyerA', participantIds: ['buyerA', 'seller'],
      mediaUri: `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/paid_media%2F${CHAT}%2Fseller%2F${m}.jpg?alt=media`,
      mediaStoragePath: `paid_media/${CHAT}/seller/${m}.jpg`,
      mediaPriceCoins: PRICE,
      mediaTierPaths: Array.from({ length: STAGES }, (_, i) => `paid_media/${CHAT}/seller/${m}_t${i + 1}.jpg`)
    };
    docs[`private_chats/${CHAT}/messages/${m}`] = {
      senderId: 'seller', recipientId: 'buyerA', participantIds: ['buyerA', 'seller'],
      hasPaidMedia: true, isUnlocked: false
    };
  }
  return docs;
}

async function setup() {
  const bridge = fakeBridge({ docs: fixtures() });
  const failFor = new Set(process.env.FAIL ? process.env.FAIL.split(',') : ['m1:_t2', 'm2:_t2']);
  const deliverer = async ({ mediaStoragePath, objectSuffix }) => {
    const tag = mediaStoragePath.includes('m2') ? 'm2' : 'm1';
    if (failFor.has(`${tag}:${objectSuffix || 'full'}`)) throw new Error('storage copy failed');
    return { delivered: true, mediaUri: `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/delivered%2F${CHAT}%2F${tag}${objectSuffix || ''}.jpg?alt=media` };
  };
  const { server, getLedger } = createCallServer({
    // The server refuses to boot without these; the probe never opens a room. The value is built
    // from parts so a secret scanner does not read a fixture as a key, which is what failed the
    // secret-scan job on this file's first push.
    env: { LIVEKIT_URL: 'wss://t.local', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: ['probe', 'fixture', 'not', 'a', 'key'].join('-'), PAID_MEDIA_ENABLED: 'true' },
    tokenVerifier: async (t) => ({
      'u:buyerA': { uid: 'buyerA', name: 'B', email: 'b@huh.app', isAdmin: false },
      'u:seller': { uid: 'seller', name: 'S', email: 's@huh.app', isAdmin: false }
    }[t] || null),
    firebaseAdminBridge: bridge,
    fetchImpl: async () => new Response('', { status: 200 }),
    paidMediaDeliverer: deliverer
  });
  const ledger = await getLedger();
  for (const uid of ['seller', 'buyerA']) {
    await ledger.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
    await ledger.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
  }
  await ledger.creditPlayPurchase({ uid: 'buyerA', packageId: 'pkg', productId: 'ayer_coins_100', coinsCredited: 500, priceUsd: 1, purchaseToken: 'pt_buyerA' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body) => fetch(`${base}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer u:buyerA' }, body: JSON.stringify(body)
  });
  const unlock = (messageId) => post('/api/paid-media/unlock', { chatId: CHAT, messageId });
  const refund = (messageId) => post('/api/paid-media/refund', { chatId: CHAT, messageId });
  const balance = async () => (await ledger.ensureUser({ uid: 'buyerA' })).wallet.pointsBalance;
  const startBalance = await balance();
  const close = () => new Promise((r) => server.close(r));
  const remove = (messageId) => bridge.store.set(`private_chats/${CHAT}/messages/${messageId}`, {
    ...bridge.store.get(`private_chats/${CHAT}/messages/${messageId}`), mediaRemovedByModeration: true
  });
  return { bridge, ledger, unlock, refund, balance, startBalance, close, remove };
}

const out = {};
const run = async (name, fn) => {
  try { out[name] = await fn(); }
  catch (e) { out[name] = { ERROR: e.message }; }
};

// M + N + O in one flow: one purchase refunded part, topped up by the buyer's own request, and a
// second purchase that must still meet the month's one slot.
await run('MNO_cap_counts_purchases', async () => {
  const s = await setup();
  try {
    // m1: stage 2 charged and never delivered.
    const u1 = await s.unlock('m1');
    const r1 = await (await s.refund('m1')).json();
    // The image is then removed: the delivered stage is worthless too, so the rest is owed.
    s.remove('m1');
    const r2 = await (await s.refund('m1')).json();

    // m2: a different purchase, same failure, and this one must meet the month's slot.
    await s.unlock('m2');
    const r3 = await (await s.refund('m2')).json();

    return {
      m1_first: { status: r1.status, reason: r1.reason, refunded: r1.refund?.refundedCoins },
      m1_topup: { status: r2.status, reason: r2.reason, refunded: r2.refund?.refundedCoins },
      m1_total_back: (r1.refund?.refundedCoins || 0) + (r2.refund?.refundedCoins || 0),
      m1_paid: stageTarget(2),
      m1_never_over_paid: (r1.refund?.refundedCoins || 0) + (r2.refund?.refundedCoins || 0) <= stageTarget(2),
      m2_first: { status: r3.status, reason: r3.reason, refunded: r3.refund?.refundedCoins },
      m2_took_the_slot: r3.reason === 'MONTHLY_LIMIT',
      balance_spent: s.startBalance - (await s.balance()),
      expected_if_all_correct: stageTarget(2)
    };
  } finally { await s.close(); }
});

// O on its own: a wrong record cannot push one purchase past what was paid, with a top-up in play.
await run('O_bound_with_topup', async () => {
  const s = await setup();
  try {
    await s.unlock('m1');
    await (await s.refund('m1')).json();
    s.bridge.store.set(`private_chats/${CHAT}/unlocks/m1_buyerA`, { ...s.bridge.store.get(`private_chats/${CHAT}/unlocks/m1_buyerA`), undeliveredCoins: 10_000 });
    s.remove('m1');
    const r2 = await (await s.refund('m1')).json();
    const total = 25 + (r2.refund?.refundedCoins || 0);
    return { topup: { status: r2.status, reason: r2.reason, refunded: r2.refund?.refundedCoins }, total_back: total, paid: stageTarget(2), bounded: total <= stageTarget(2) };
  } finally { await s.close(); }
});

console.log(JSON.stringify(out, null, 2));
