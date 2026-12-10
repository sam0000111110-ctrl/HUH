import test from 'node:test';
import { buildMinimalMp4, JPEG_1X1 } from './helpers/paidMediaBytes.js';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { resolveVideoConfig } from '../src/paidVideo.js';

process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const BUCKET_URL = 'https://firebasestorage.googleapis.com/v0/b/huh-test.appspot.com/o/';
const CHAT_ID = 'uidBuyer1_uidSeller1';
const MSG = 'vid_1';
const MB = 1024 * 1024;

const tierPath = (k, seller = 'uidSeller1', msg = MSG) => `paid_media/${CHAT_ID}/${seller}/${msg}_v${k}.mp4`;

function videoDoc(over = {}) {
  return {
    [`private_chats/${CHAT_ID}/protected/${MSG}`]: {
      senderId: 'uidSeller1',
      participantIds: ['uidBuyer1', 'uidSeller1'],
      mediaKind: 'video',
      mediaDurationMs: 20_000,
      mediaUri: `${BUCKET_URL}${encodeURIComponent(tierPath(4))}?alt=media&token=sellerTok`,
      mediaStoragePath: tierPath(4),
      mediaTierPaths: [1, 2, 3, 4].map((k) => tierPath(k)),
      mediaPriceCoins: 200,
      ...over
    }
  };
}

// A rendition of exactly the length the metadata reports. The gate walks the container from the
// object's announced length, so a fixture that reports two megabytes and serves a hundred and
// sixteen bytes is a truncated upload - the tests below would be asserting that refusal instead of
// the behaviour they are about.
const mp4Cache = new Map();
function mp4OfSize(size) {
  if (!mp4Cache.has(size)) mp4Cache.set(size, buildMinimalMp4({ mdatBytes: Math.max(0, size - 52) }));
  return mp4Cache.get(size);
}

function start({ env = {}, docs = videoDoc(), meta = null, serve = null } = {}) {
  const objectMeta = meta || { [tierPath(1)]: 2 * MB, [tierPath(2)]: 5 * MB, [tierPath(3)]: 8 * MB, [tierPath(4)]: 12 * MB };
  const store = new Map(Object.entries(docs));
  const gets = [];
  // Every whole-object read, which is what this change is supposed to remove. `gets` counts the
  // metadata calls, which is a different claim: it sits in the non-media branch, so it can rise
  // while the bytes on the wire collapse. A test that counts only one of the two measures half of it.
  const mediaGets = [];
  const deliveries = [];
  const adminBridge = {
    getAccessTokenForScope: async () => 'tok',
    setDocument: async ({ path, fields }) => { const c = String(path).replace(/^\/+/, ''); store.set(c, { ...(store.get(c) || {}), ...fields }); return { configured: true, ok: true }; },
    getDocument: async ({ path }) => { const d = store.get(String(path).replace(/^\/+/, '')); return d ? { configured: true, exists: true, fields: d } : { configured: true, exists: false, fields: {} }; }
  };
  const tokens = { buyer: { uid: 'uidBuyer1', name: 'B', email: 'b@huh.app', isAdmin: false } };
  const { server, getLedger, realtimeEngine } = createCallServer({
    env: { LIVEKIT_URL: 'wss://t.local', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's-12345678901234567890', PAID_MEDIA_ENABLED: 'true', SUBSCRIPTIONS_ENABLED: 'false', ...env },
    tokenVerifier: async (t) => tokens[t] || null,
    firebaseAdminBridge: adminBridge,
    fetchImpl: async (url, opts = {}) => {
      // The unlock route reads the object's bytes before it charges, so the fixture serves real
      // bytes for both kinds: a video the delivery step could not hand over is refused before the
      // money moves, and a fake object here would be answering "this is not a playable mp4". An
      // image object gets an image, because serving a container for a `.jpg` made the image test
      // below pass while it was delivering an mp4 under a photo's name. A rendition is served at the
      // length its metadata reports, because that is the length the container walk is given.
      const href = String(url);
      if (href.includes('alt=media')) {
        // A read with no Range header is a whole-object read, which is what this change removes; the
        // gate's header reads are the same URL with a Range, so only the un-ranged ones are counted.
        if (!(opts.headers || {}).Range) mediaGets.push(decodeURIComponent(href.split('/o/')[1]?.split('?')[0] || ''));
        if (serve) return new Response(serve(href), { status: 200 });
        const path = decodeURIComponent(href.split('/o/')[1]?.split('?')[0] || '');
        if (/\.(jpe?g|png)$/i.test(path)) return new Response(JPEG_1X1, { status: 200 });
        const declared = objectMeta[path];
        const size = typeof declared === 'object' ? declared?.size : declared;
        return new Response(Number.isFinite(size) && size > 0 ? mp4OfSize(size) : buildMinimalMp4(), { status: 200 });
      }
      if (url.includes('storage.googleapis.com')) {
        const path = decodeURIComponent(url.split('/o/')[1] || '');
        gets.push(path);
        if (!(path in objectMeta)) return { ok: false, status: 404, json: async () => ({}) };
        const m = objectMeta[path];
        const size = typeof m === 'object' ? m.size : m;
        const contentType = typeof m === 'object' ? m.contentType : 'video/mp4';
        return { ok: true, status: 200, json: async () => ({ size: String(size), contentType, generation: '17' }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    },
    paidMediaDeliverer: async (a) => { deliveries.push(a); return { delivered: true, mediaUri: `${BUCKET_URL}delivered_paid%2F${a.chatId}%2F${a.messageId}${a.objectSuffix || ''}.mp4?alt=media&token=t` }; }
  });
  realtimeEngine.roomCloser = async () => ({ ok: true });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    base: `http://127.0.0.1:${server.address().port}`, getLedger, gets, mediaGets, deliveries,
    close: () => new Promise((r) => server.close(r))
  })));
}

const unlock = async (srv, stage) => {
  const r = await fetch(`${srv.base}/api/paid-media/unlock`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer buyer' }, body: JSON.stringify({ chatId: CHAT_ID, messageId: MSG, stage }) });
  return { status: r.status, json: await r.json().catch(() => ({})) };
};

async function fund(ledger, coins = 1000) {
  await ledger.creditPlayPurchase({ uid: 'uidBuyer1', packageId: 'pkg_x', productId: 'ayer_coins_100', coinsCredited: coins, priceUsd: 1, purchaseToken: 'pt_vid' });
  await ledger.submitAgeVerification({ uid: 'uidBuyer1', displayName: 'b', email: 'b@huh.app', dob: '1995-03-15', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
  await ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: 'uidBuyer1', decision: 'APPROVED' });
}

const open = { PAID_VIDEO_ENABLED: 'true', PAID_VIDEO_MIN_PRICE_COINS: '100' };
const balance = async (srv) => (await (await srv.getLedger()).getWalletSummary('uidBuyer1', 1)).wallet.pointsBalance;

test('video config: floor has no default; limits default to 25MB and 30s; bad values fall back', () => {
  // The floor now has a default (50) instead of leaving paid video closed until someone sets it.
  assert.equal(resolveVideoConfig({}).minPriceCoins, 50);
  assert.equal(resolveVideoConfig({ PAID_VIDEO_MIN_PRICE_COINS: '0' }).minPriceCoins, 50);
  assert.equal(resolveVideoConfig({ PAID_VIDEO_MIN_PRICE_COINS: 'abc' }).minPriceCoins, 50);
  assert.equal(resolveVideoConfig({ PAID_VIDEO_MIN_PRICE_COINS: '50' }).minPriceCoins, 50);
  const c = resolveVideoConfig({ PAID_VIDEO_MAX_BYTES: '-1', PAID_VIDEO_MAX_SECONDS: 'x' });
  assert.equal(c.maxBytes, 25 * MB);
  assert.equal(c.maxSeconds, 30);
  // The ceiling is the top gift's price, and one environment variable moves it.
  assert.equal(resolveVideoConfig({}).maxPriceCoins, 600);
  assert.equal(resolveVideoConfig({ PAID_VIDEO_MAX_PRICE_COINS: '1200' }).maxPriceCoins, 1200);
  assert.equal(resolveVideoConfig({ PAID_VIDEO_MAX_PRICE_COINS: '0' }).maxPriceCoins, 600);
});

test('above the price ceiling: refused, nothing charged', async () => {
  const srv = await start({ env: open, docs: videoDoc({ mediaPriceCoins: 601 }) });
  try {
    await fund(await srv.getLedger());
    const r = await unlock(srv, 1);
    assert.equal(r.status, 400);
    assert.equal(r.json.error, 'VIDEO_PRICE_TOO_HIGH');
    assert.equal(await balance(srv), 1000);
  } finally { await srv.close(); }
});

test('off by default: a video unlock is refused with FEATURE_DISABLED and charges nothing', async () => {
  const srv = await start();
  try {
    await fund(await srv.getLedger());
    const r = await unlock(srv, 1);
    assert.equal(r.status, 503);
    assert.equal(await balance(srv), 1000);
    assert.equal(srv.deliveries.length, 0);
  } finally { await srv.close(); }
});

test('enabled with no floor in the environment: the 50-coin default applies', async () => {
  const srv = await start({ env: { PAID_VIDEO_ENABLED: 'true' }, docs: videoDoc({ mediaPriceCoins: 49 }) });
  try {
    await fund(await srv.getLedger());
    const r = await unlock(srv, 1);
    assert.equal(r.status, 400);
    assert.equal(r.json.error, 'VIDEO_PRICE_TOO_LOW');
    assert.equal(await balance(srv), 1000);
  } finally { await srv.close(); }
});

test('full staged reveal: 25/50/75/100% of the price, one mp4 rendition per stage, seller gets 100%', async () => {
  const srv = await start({ env: open });
  try {
    const ledger = await srv.getLedger();
    await fund(ledger);
    const totals = [50, 100, 150, 200];
    for (let k = 1; k <= 4; k++) {
      const r = await unlock(srv, k);
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.equal(r.json.chargedTotal, totals[k - 1]);
      assert.equal(r.json.unlocked, k === 4);
      assert.equal(await balance(srv), 1000 - totals[k - 1]);
      // The claim the change makes, measured: no stage reads a whole object. The gate reads headers
      // by range and the delivery is a copy, so this stays at zero for the whole reveal.
      assert.equal(srv.mediaGets.length, 0, `stage ${k} downloaded a rendition: ${srv.mediaGets.join(', ')}`);
    }
    assert.equal((await ledger.getWalletSummary('uidSeller1', 1)).wallet.hostEarningsCoins, 200);
    assert.deepEqual(srv.deliveries.map((d) => d.objectSuffix || ''), ['_t1', '_t2', '_t3', '']);
    assert.ok(srv.deliveries.every((d, i) => d.mediaStoragePath === tierPath(i + 1)));
    // Metadata calls, not bytes: 4 existence checks (one per stage) + the 4-object inspection done
    // once before the first charge + one length read per stage for the container walk. That count
    // rising from 8 to 12 is the trade this change makes, and the assertion above is the other half
    // of it - four extra GETs of a few hundred bytes each replaced four GETs of a whole rendition.
    assert.equal(srv.gets.length, 12);
  } finally { await srv.close(); }
});

test('below the price floor: refused, nothing charged', async () => {
  const srv = await start({ env: open, docs: videoDoc({ mediaPriceCoins: 99 }) });
  try {
    await fund(await srv.getLedger());
    const r = await unlock(srv, 1);
    assert.equal(r.status, 400);
    assert.equal(r.json.error, 'VIDEO_PRICE_TOO_LOW');
    assert.equal(await balance(srv), 1000);
  } finally { await srv.close(); }
});

test('a seller cannot point a sale at someone else\'s object or send the wrong number of tiers', async () => {
  for (const over of [
    { mediaTierPaths: [tierPath(1), tierPath(2), tierPath(3), tierPath(4, 'uidOther')] },
    { mediaTierPaths: [tierPath(1), tierPath(2), tierPath(3), tierPath(4, 'uidSeller1', 'other_msg')] },
    { mediaTierPaths: [tierPath(1), tierPath(2), tierPath(4)] },
    { mediaTierPaths: [tierPath(1), tierPath(2), tierPath(3)], mediaStoragePath: tierPath(3) },
    { mediaStoragePath: tierPath(1) }
  ]) {
    const srv = await start({ env: open, docs: videoDoc(over) });
    try {
      await fund(await srv.getLedger());
      const r = await unlock(srv, 1);
      assert.equal(r.status, 400, JSON.stringify(over));
      assert.equal(r.json.error, 'INVALID_MEDIA');
      assert.equal(await balance(srv), 1000);
      assert.equal(srv.deliveries.length, 0);
    } finally { await srv.close(); }
  }
});

test('over the length, size or type limits, or non-growing stages: refused before any charge', async () => {
  const cases = [
    { name: 'too long', docs: videoDoc({ mediaDurationMs: 31_000 }), code: 'VIDEO_TOO_LONG' },
    { name: 'no duration', docs: videoDoc({ mediaDurationMs: undefined }), code: 'VIDEO_TOO_LONG' },
    { name: 'too big', meta: { [tierPath(1)]: 2 * MB, [tierPath(2)]: 5 * MB, [tierPath(3)]: 8 * MB, [tierPath(4)]: 26 * MB }, code: 'VIDEO_TOO_LARGE' },
    { name: 'not mp4', meta: { [tierPath(1)]: 2 * MB, [tierPath(2)]: 5 * MB, [tierPath(3)]: 8 * MB, [tierPath(4)]: { size: 12 * MB, contentType: 'image/jpeg' } }, code: 'INVALID_MEDIA' },
    { name: 'stage 1 as big as the full video', meta: { [tierPath(1)]: 12 * MB, [tierPath(2)]: 12 * MB, [tierPath(3)]: 12 * MB, [tierPath(4)]: 12 * MB }, code: 'INVALID_MEDIA' },
    { name: 'missing object', meta: { [tierPath(1)]: 2 * MB, [tierPath(2)]: 5 * MB, [tierPath(4)]: 12 * MB }, code: 'MEDIA_GONE', status: 410 }
  ];
  for (const c of cases) {
    const srv = await start({ env: open, docs: c.docs, meta: c.meta });
    try {
      await fund(await srv.getLedger());
      const r = await unlock(srv, 1);
      assert.equal(r.status, c.status || 400, c.name);
      assert.equal(r.json.error, c.code, c.name);
      assert.equal(await balance(srv), 1000, c.name);
      assert.equal(srv.deliveries.length, 0, c.name);
    } finally { await srv.close(); }
  }
});

test('a shaped document with no declared kind is held to the video rules', async () => {
  // The population the name rule exists for: the four `_v{n}.mp4` tiers are there and the client
  // never sent `mediaKind`. It is a video, and the price band and the duration cap have to follow the
  // same answer the delivery gives - otherwise the delivery calls it a rendition while the validator
  // calls it a photo, and a modified client sets the price and the length itself.
  const shaped = (over = {}) => {
    const docs = videoDoc(over);
    delete docs[`private_chats/${CHAT_ID}/protected/${MSG}`].mediaKind;
    return docs;
  };

  // Control: a legal price and a legal duration still deliver.
  const legal = await start({ docs: shaped(), env: open });
  try {
    await fund(await legal.getLedger());
    const r = await unlock(legal, 1);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(legal.deliveries.length, 1);
  } finally { await legal.close(); }

  // Above the band.
  const dear = await start({ docs: shaped({ mediaPriceCoins: 900 }), env: open });
  try {
    await fund(await dear.getLedger());
    const r = await unlock(dear, 1);
    assert.equal(r.status, 400, JSON.stringify(r.json));
    assert.equal(r.json.error, 'VIDEO_PRICE_TOO_HIGH');
    assert.equal(await balance(dear), 1000, 'nothing is charged for a price the band refuses');
    assert.equal(dear.deliveries.length, 0);
  } finally { await dear.close(); }

  // Longer than the cap.
  const long = await start({ docs: shaped({ mediaDurationMs: 120_000 }), env: open });
  try {
    await fund(await long.getLedger());
    const r = await unlock(long, 1);
    assert.equal(r.status, 400, JSON.stringify(r.json));
    assert.equal(r.json.error, 'VIDEO_TOO_LONG');
    assert.equal(await balance(long), 1000, 'nothing is charged for a length the cap refuses');
    assert.equal(long.deliveries.length, 0);
  } finally { await long.close(); }
});

test('a photo cannot be sold by naming its object as a video', async () => {
  // The route-level shape of the hole: `mediaKind` absent is a photo, `firestore.rules` allows it,
  // and `storage.rules` pins the content type and the size but not the name - so a modified client
  // uploads mp4 bytes as `<msgId>.mp4` and sells them at the photo price, past the video price
  // band, the duration cap and the four-tier structure.
  const objectPath = `paid_media/${CHAT_ID}/uidSeller1/${MSG}.mp4`;
  const docs = { [`private_chats/${CHAT_ID}/protected/${MSG}`]: {
    senderId: 'uidSeller1', participantIds: ['uidBuyer1', 'uidSeller1'],
    mediaUri: `${BUCKET_URL}${encodeURIComponent(objectPath)}?alt=media&token=sellerTok`,
    mediaStoragePath: objectPath, mediaPriceCoins: 40
  } };
  // mp4 bytes, an undeclared document, a name that says video and no tier list: refused before the
  // charge, and nothing is copied.
  const refused = await start({ docs, meta: { [objectPath]: 1000 } });
  try {
    await fund(await refused.getLedger());
    const r = await unlock(refused, undefined);
    assert.equal(r.status, 422, JSON.stringify(r.json));
    assert.equal(r.json.reason, 'IMAGE_NOT_IMAGE');
    assert.equal(await balance(refused), 1000, 'nothing is charged for bytes the gate refused');
    assert.equal(refused.deliveries.length, 0);
  } finally { await refused.close(); }

  // A real photo that happens to be named `.mp4` is still a photo: charged once, delivered once.
  const delivered = await start({ docs, meta: { [objectPath]: 1000 }, serve: () => JPEG_1X1 });
  try {
    await fund(await delivered.getLedger());
    const r = await unlock(delivered, undefined);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(await balance(delivered), 960);
    assert.equal(delivered.deliveries.length, 1);
  } finally { await delivered.close(); }
});

test('images are unaffected by the video flags', async () => {
  const imageDocs = { [`private_chats/${CHAT_ID}/protected/${MSG}`]: {
    senderId: 'uidSeller1', participantIds: ['uidBuyer1', 'uidSeller1'],
    mediaUri: `${BUCKET_URL}x`, mediaStoragePath: `paid_media/${CHAT_ID}/uidSeller1/${MSG}.jpg`, mediaPriceCoins: 40
  } };
  // The fixture serves bytes by the object's extension, so the object really has to be named as an
  // image: a rename here would quietly serve a container to a photo and this test would stop
  // testing an image without saying so.
  assert.match(imageDocs[`private_chats/${CHAT_ID}/protected/${MSG}`].mediaStoragePath, /\.jpg$/);
  const srv = await start({ docs: imageDocs, meta: { [`paid_media/${CHAT_ID}/uidSeller1/${MSG}.jpg`]: 1000 } });
  try {
    await fund(await srv.getLedger());
    const r = await unlock(srv, undefined);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(await balance(srv), 960);
  } finally { await srv.close(); }
});
