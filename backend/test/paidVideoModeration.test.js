// A paid video is not sellable while chat-media moderation is on.
//
// The flag's whole meaning is "these bytes were scored". Nothing scores a video: the provider
// scores one image, and the seller's video send uploads four renditions nobody inspects. The unlock
// gate used to ask a video for a `media_cleared` document it could never have, so every video unlock
// answered MEDIA_NOT_CLEARED for ever and the buyer was told the content was under review. Worse, the
// verify route would score an mp4 as if it were a picture and write a real clearance for it, which
// made the gate's token mean nothing at all.
//
// So with the flag on, a video is refused as what it is - not moderated - before anything is
// charged; a purchase that already started is finished, so a flag flip cannot strand coins already
// taken; and the verify route refuses a video so no clearance can exist for one. With the flag off
// nothing changes, which is the first test.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { buildMinimalMp4, JPEG_1X1 } from './helpers/paidMediaBytes.js';
import { createCallServer } from '../src/server.js';

const CHAT = 'buyerA_seller';
const BUCKET = 'huh-test.appspot.com';
const BUCKET_URL = `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/`;
const MSG = 'vid_1';
const IMG = 'img_1';
const PRICE = 200;
const STAGE_1 = 50;
const STAGE_2 = 50;
const MB = 1024 * 1024;

const tier = (k) => `paid_media/${CHAT}/seller/${MSG}_v${k}.mp4`;
const imagePath = `paid_media/${CHAT}/seller/${IMG}.jpg`;
const PRIVATE_KEY = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });

function videoDoc(over = {}) {
  return {
    senderId: 'seller',
    recipientId: 'buyerA',
    participantIds: ['buyerA', 'seller'],
    mediaKind: 'video',
    mediaDurationMs: 20_000,
    mediaUri: `${BUCKET_URL}${encodeURIComponent(tier(4))}?alt=media&token=t`,
    mediaStoragePath: tier(4),
    mediaTierPaths: [1, 2, 3, 4].map(tier),
    mediaPriceCoins: PRICE,
    ...over
  };
}

function imageDoc() {
  return {
    senderId: 'seller',
    recipientId: 'buyerA',
    participantIds: ['buyerA', 'seller'],
    mediaUri: `${BUCKET_URL}${encodeURIComponent(imagePath)}?alt=media&token=t`,
    mediaStoragePath: imagePath,
    mediaPriceCoins: 100
  };
}

const mp4Cache = new Map();
function mp4OfSize(size) {
  if (!mp4Cache.has(size)) mp4Cache.set(size, buildMinimalMp4({ mdatBytes: Math.max(0, size - 52) }));
  return mp4Cache.get(size);
}

async function setup({ flag = null, docs = null, sizes = null, unlockProgress = null } = {}) {
  const store = new Map(Object.entries(docs || {
    [`private_chats/${CHAT}/protected/${MSG}`]: videoDoc(),
    [`private_chats/${CHAT}/messages/${MSG}`]: { senderId: 'seller', recipientId: 'buyerA', participantIds: ['buyerA', 'seller'], hasPaidMedia: true, isUnlocked: false }
  }));
  if (unlockProgress) store.set(`private_chats/${CHAT}/unlocks/${MSG}_buyerA`, unlockProgress);
  const objectSizes = sizes || { [tier(1)]: 2 * MB, [tier(2)]: 5 * MB, [tier(3)]: 8 * MB, [tier(4)]: 12 * MB, [imagePath]: 4096 };
  const objects = new Map(Object.entries(objectSizes).map(([path, size], i) => [path, { generation: String(10 + i), md5Hash: `md5-${i}`, size }]));
  const deliveries = [];
  const providerCalls = [];
  const faults = { throwOnUnlockRead: false };
  const bridge = {
    store,
    async getDocument({ path }) {
      if (faults.throwOnUnlockRead && String(path).includes('/unlocks/')) throw new Error('firestore unavailable');
      const d = store.get(path);
      return d ? { configured: true, exists: true, fields: { ...d } } : { configured: true, exists: false, fields: {} };
    },
    async setDocument({ path, fields = {} }) {
      store.set(path, { ...(store.get(path) || {}), ...fields });
      return { configured: true, ok: true };
    },
    getProjectId: () => 'huh-test',
    getStorageBucket: () => BUCKET,
    getStorageSigner: () => ({ clientEmail: 'signer@huh-test.iam.gserviceaccount.com', privateKey: PRIVATE_KEY }),
    async getAccessTokenForScope() { return 'storage-token'; }
  };
  const env = {
    LIVEKIT_URL: 'wss://t.local',
    LIVEKIT_API_KEY: 'k',
    LIVEKIT_API_SECRET: 's-12345678901234567890',
    PAID_MEDIA_ENABLED: 'true',
    PAID_VIDEO_ENABLED: 'true'
  };
  if (flag !== null) env.CHAT_MEDIA_MODERATION_ENABLED = flag;
  const { server, getLedger } = createCallServer({
    env,
    tokenVerifier: async (t) => ({
      'u:buyerA': { uid: 'buyerA', name: 'B', email: 'b@huh.app', isAdmin: false },
      'u:seller': { uid: 'seller', name: 'S', email: 's@huh.app', isAdmin: false }
    }[t] || null),
    firebaseAdminBridge: bridge,
    fetchImpl: async (url, init = {}) => {
      const href = String(url);
      if (href.includes('alt=media')) {
        const path = decodeURIComponent(href.split('/o/')[1]?.split('?')[0] || '');
        if (/\.jpe?g$/i.test(path)) return new Response(JPEG_1X1, { status: 200 });
        const meta = objects.get(path);
        return new Response(meta ? mp4OfSize(meta.size) : buildMinimalMp4(), { status: 200 });
      }
      if (init.method === 'DELETE') return new Response('', { status: 200 });
      const metaMatch = href.match(/\/storage\/v1\/b\/[^/]+\/o\/([^?]+)/);
      if (metaMatch) {
        const meta = objects.get(decodeURIComponent(metaMatch[1]));
        if (!meta) return new Response('not found', { status: 404 });
        return new Response(JSON.stringify({
          generation: meta.generation,
          md5Hash: meta.md5Hash,
          size: meta.size,
          contentType: /\.jpe?g$/i.test(decodeURIComponent(metaMatch[1])) ? 'image/jpeg' : 'video/mp4'
        }), { status: 200 });
      }
      return new Response('', { status: 200 });
    },
    moderationProvider: {
      name: 'fake_image_provider',
      estimatedCostPerSampleUsd: 0.0015,
      async inspect({ imageUrl }) {
        providerCalls.push(String(imageUrl));
        return { verdict: 'CLEAN', riskScore: 0.02, labels: [], details: 'FAKE_CLEAN' };
      }
    },
    paidMediaDeliverer: async (args) => {
      deliveries.push(args);
      return { delivered: true, mediaUri: `${BUCKET_URL}delivered%2F${args.messageId}${args.objectSuffix || ''}?alt=media&token=t` };
    }
  });
  const ledger = await getLedger();
  for (const uid of ['seller', 'buyerA']) {
    await ledger.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
    await ledger.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
  }
  await ledger.creditPlayPurchase({ uid: 'buyerA', packageId: 'pkg', productId: 'ayer_coins_100', coinsCredited: 1000, priceUsd: 1, purchaseToken: 'pt_buyerA' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, token, body) => fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body)
  });
  return {
    store, deliveries, providerCalls, ledger, faults,
    verify: (messageId = MSG) => post('/api/chat/media-verify', 'u:seller', { chatId: CHAT, messageId }),
    unlock: (messageId = MSG, stage) => post('/api/paid-media/unlock', 'u:buyerA', { chatId: CHAT, messageId, ...(stage ? { stage } : {}) }),
    balance: async () => (await (await getLedger()).getWalletSummary('buyerA', 1)).wallet.pointsBalance,
    close: () => new Promise((r) => server.close(r))
  };
}

test('with the flag off a paid video unlocks and is charged exactly as before', async () => {
  const s = await setup();
  try {
    const before = await s.balance();
    const res = await s.unlock(MSG, 1);
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(await s.balance(), before - STAGE_1, 'stage 1 of the video is charged as it always was');
    assert.equal(s.deliveries.length, 1, 'and its rendition is delivered');
    assert.equal(s.providerCalls.length, 0, 'with the flag off nothing is scored');
    assert.equal(s.store.has(`private_chats/${CHAT}/media_cleared/${MSG}`), false, 'and no clearance is consulted or written');
  } finally {
    await s.close();
  }
});

test('with the flag on a paid video cannot be bought, and nothing is charged', async () => {
  const s = await setup({ flag: 'true' });
  try {
    const before = await s.balance();
    const res = await s.unlock(MSG, 1);
    const body = await res.json();
    assert.equal(res.status, 409, JSON.stringify(body));
    // The defect this replaces: the gate asked a video for a clearance it could never have and said
    // the content was under review. The code below is what fails if that answer comes back.
    assert.equal(body.error, 'PAID_VIDEO_NOT_MODERATED', 'a video is refused as unmoderated, not as pending a review');
    assert.notEqual(body.error, 'MEDIA_NOT_CLEARED');
    assert.equal(await s.balance(), before, 'nothing is charged for a video the code cannot unlock');
    assert.equal(s.deliveries.length, 0, 'and nothing is delivered');
    assert.equal(s.providerCalls.length, 0, 'no provider budget is spent on a refusal');
  } finally {
    await s.close();
  }
});

test('with the flag on the verify route refuses to score a video, so no clearance can exist for one', async () => {
  const s = await setup({ flag: 'true' });
  try {
    const res = await s.verify(MSG);
    const body = await res.json();
    assert.equal(res.status, 409, JSON.stringify(body));
    assert.equal(body.error, 'CHAT_MEDIA_VIDEO_NOT_SCORED');
    assert.equal(s.providerCalls.length, 0, 'an mp4 is never handed to the image provider');
    assert.equal(s.store.has(`private_chats/${CHAT}/media_cleared/${MSG}`), false, 'and no clearance document is written');
    // And the unlock still refuses, so a client that asked anyway gains nothing.
    assert.equal((await s.unlock(MSG, 1)).status, 409);
  } finally {
    await s.close();
  }
});

test('with the flag on a video purchase that already started is finished, not stranded', async () => {
  // The flag was flipped while the buyer sat between stages 1 and 2. Refusing here would leave the
  // stage 1 coins with the seller: the refund route pays only for stages recorded as undelivered.
  const s = await setup({
    flag: 'true',
    unlockProgress: { buyerUid: 'buyerA', sellerUid: 'seller', messageId: MSG, chargedStages: 1, chargedTotal: STAGE_1, lockedPriceCoins: PRICE }
  });
  try {
    const before = await s.balance();
    const res = await s.unlock(MSG, 2);
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(await s.balance(), before - STAGE_2, 'the next stage is charged');
    assert.equal(s.deliveries.length, 1, 'and delivered');
  } finally {
    await s.close();
  }
});

test('with the flag on a progress read that throws refuses the purchase instead of failing it', async () => {
  // The in-flight check is a read on a money path. If it throws, the buyer must be refused as an
  // unmoderated video, not handed a 500: null means no stages paid, which is the safe side.
  const s = await setup({ flag: 'true' });
  try {
    s.faults.throwOnUnlockRead = true;
    const before = await s.balance();
    const res = await s.unlock(MSG, 1);
    const body = await res.json();
    assert.equal(res.status, 409, JSON.stringify(body));
    assert.equal(body.error, 'PAID_VIDEO_NOT_MODERATED');
    assert.equal(await s.balance(), before, 'nothing is charged');
  } finally {
    await s.close();
  }
});

test('with the flag on an image is still gated on its clearance, not refused as a video', async () => {
  const s = await setup({
    flag: 'true',
    docs: {
      [`private_chats/${CHAT}/protected/${IMG}`]: imageDoc(),
      [`private_chats/${CHAT}/messages/${IMG}`]: { senderId: 'seller', recipientId: 'buyerA', participantIds: ['buyerA', 'seller'], hasPaidMedia: true, isUnlocked: false }
    }
  });
  try {
    const before = await s.balance();
    const res = await s.unlock(IMG);
    const body = await res.json();
    assert.equal(res.status, 409, JSON.stringify(body));
    assert.equal(body.error, 'MEDIA_NOT_CLEARED', 'an unscored image keeps its own refusal');
    assert.equal(await s.balance(), before);
  } finally {
    await s.close();
  }
});
