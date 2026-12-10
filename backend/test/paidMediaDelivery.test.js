import test from 'node:test';
import { JPEG_1X1, fetchServingBytes } from './helpers/paidMediaBytes.js';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { buildMinimalMp4 } from './helpers/paidMediaBytes.js';
import { CallEngineError } from '../src/callEngine.js';
import {
  parseStorageDownloadUrl,
  buildStorageDownloadUrl,
  deliverPaidMediaToChat,
  assertVideoDeliverableByRange,
  PAID_MEDIA_PREFIX,
  DELIVERED_MEDIA_PREFIX
} from '../src/paidMediaDelivery.js';

// This file pins exact purchase balances, so the new economy levers stay off.
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const BUCKET_URL = 'https://firebasestorage.googleapis.com/v0/b/huh-test.appspot.com/o/';

// A real 1x1 baseline JPEG, and the same file with an EXIF segment carrying a payload - the shape
// a metadata block takes on the way through, and the thing the rebuild removes.
const CLEAN_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwcJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==',
  'base64'
);
const EXIF_MARKER = 'EXIF-PAYLOAD-THAT-MUST-NOT-TRAVEL';
const DIRTY_JPEG = (() => {
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), Buffer.from(EXIF_MARKER, 'latin1')]);
  const header = Buffer.alloc(4);
  header[0] = 0xff;
  header[1] = 0xe1;
  header.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([CLEAN_JPEG.subarray(0, 2), header, payload, CLEAN_JPEG.subarray(2)]);
})();
// A whole, well-formed container. A header-only stub used to be enough here; now the delivery walks
// the boxes before it copies a rendition, so a stub that declares more bytes than it holds is a
// truncated video and is refused.
const MP4_BYTES = buildMinimalMp4();

test('download URL parse/build round-trips bucket and object path', () => {
  const parsed = parseStorageDownloadUrl(`${BUCKET_URL}paid_media%2Fc1%2Fu1%2Fm1.jpg?alt=media&token=tok1`);
  assert.deepEqual(parsed, { bucket: 'huh-test.appspot.com', objectPath: 'paid_media/c1/u1/m1.jpg' });
  assert.equal(
    buildStorageDownloadUrl(parsed.bucket, parsed.objectPath, 'tok2'),
    `${BUCKET_URL}paid_media%2Fc1%2Fu1%2Fm1.jpg?alt=media&token=tok2`
  );
  assert.equal(parseStorageDownloadUrl('data:image/jpeg;base64,AAA'), null);
  assert.equal(parseStorageDownloadUrl('https://example.com/x'), null);
});

test('inline data URIs are returned untouched with no storage calls', async () => {
  let fetchCalls = 0;
  const result = await deliverPaidMediaToChat({
    adminBridge: { getAccessTokenForScope: async () => 'tok' },
    fetchImpl: async () => { fetchCalls += 1; return { ok: true }; },
    mediaUri: 'data:image/jpeg;base64,AAA',
    chatId: 'c1', sellerUid: 'u1', messageId: 'm1'
  });
  assert.deepEqual(result, { delivered: false, mediaUri: 'data:image/jpeg;base64,AAA' });
  assert.equal(fetchCalls, 0);
});

test('legacy chat-path objects are returned untouched (nothing to move)', async () => {
  let fetchCalls = 0;
  const legacy = `${BUCKET_URL}private_chats%2Fc1%2Fu1%2Fm1.jpg?alt=media&token=old`;
  const result = await deliverPaidMediaToChat({
    adminBridge: { getAccessTokenForScope: async () => 'tok' },
    fetchImpl: async () => { fetchCalls += 1; return { ok: true }; },
    mediaUri: legacy,
    chatId: 'c1', sellerUid: 'u1', messageId: 'm1'
  });
  assert.deepEqual(result, { delivered: false, mediaUri: legacy });
  assert.equal(fetchCalls, 0);
});

test('a paid image is read, rebuilt without its metadata, uploaded, and re-tokened', async () => {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', body: opts.body });
    if (opts.method === undefined || opts.method === 'GET') {
      // The object as the seller uploaded it: a JPEG with an EXIF segment carrying a payload.
      return { ok: true, arrayBuffer: async () => DIRTY_JPEG };
    }
    return { ok: true, json: async () => ({}) };
  };
  const sellerUrl = `${BUCKET_URL}paid_media%2Fc1%2Fu1%2Fm1.jpg?alt=media&token=sellerTok`;
  const result = await deliverPaidMediaToChat({
    adminBridge: { getAccessTokenForScope: async (scope) => `scoped:${scope}` },
    fetchImpl,
    mediaUri: sellerUrl,
    chatId: 'c1', sellerUid: 'u1', messageId: 'm1'
  });
  assert.equal(result.delivered, true);
  const delivered = parseStorageDownloadUrl(result.mediaUri);
  assert.equal(delivered.bucket, 'huh-test.appspot.com');
  assert.equal(delivered.objectPath, `${DELIVERED_MEDIA_PREFIX}c1/m1.jpg`);
  assert.match(result.mediaUri, /token=[0-9a-f-]{36}$/);
  // Read the bytes, upload what survives the rebuild, then a metadata PATCH for the token.
  assert.equal(calls.length, 3);
  assert.equal(calls[0].method, 'GET');
  assert.match(calls[0].url, /paid_media%2Fc1%2Fu1%2Fm1\.jpg\?alt=media$/);
  assert.equal(calls[1].method, 'POST');
  assert.match(calls[1].url, /storage\.googleapis\.com\/upload\/storage\/v1\/b\/huh-test\.appspot\.com\/o\?uploadType=media&name=delivered_paid%2Fc1%2Fm1\.jpg$/);
  // What is uploaded is the rebuilt file: the EXIF payload is not in it.
  assert.equal(Buffer.from(calls[1].body).includes(Buffer.from(EXIF_MARKER, 'latin1')), false);
  assert.equal(Buffer.from(calls[1].body).subarray(-2).toString('hex'), 'ffd9');
  assert.equal(calls[2].method, 'PATCH');
  assert.match(calls[2].body, /firebaseStorageDownloadTokens/);
});

// The metadata call is where the generation comes from, so a metadata answer without one is the
// moment the pin is lost: the check would be approving an object it cannot name again, and the copy
// would take whatever is at the path. Refusing here is what makes the refusal cost the buyer
// nothing - the gate runs before the charge, so a failed read is a retryable answer and not a
// charged stage recorded as owed.
test('a metadata answer with no generation is a failed read, not an object to copy', async () => {
  const calls = [];
  await assert.rejects(
    assertVideoDeliverableByRange({
      adminBridge: { getAccessTokenForScope: async () => 'tok', getProjectId: () => 'huh-test' },
      fetchImpl: async (url, opts = {}) => {
        calls.push({ url, method: opts.method || 'GET' });
        // A length, a content type, and no version: everything the walk needs except the thing the
        // copy has to name.
        return { ok: true, json: async () => ({ size: '2048', contentType: 'video/mp4' }) };
      },
      bucket: 'huh-test.appspot.com',
      objectPath: `${PAID_MEDIA_PREFIX}c1/u1/m2.mp4`
    }),
    (err) => err.code === 'MEDIA_DELIVERY_FAILED'
  );
  assert.equal(calls.filter((c) => String(c.url).includes('/copyTo/')).length, 0, 'nothing may be copied');
  assert.equal(calls.filter((c) => String(c.url).includes('alt=media')).length, 0, 'the object is not read either');
});

// A rendition is delivered by a server-side copy, and the copy reads the path again: between the
// check and the copy the seller's own write to `paid_media/...` can replace the bytes that were
// approved. So the copy names the generation the check read, and a delivery with no generation to
// name refuses rather than copying whatever is at the path now.
const renditionPrefetched = (over = {}) => ({
  checked: true, mediaType: 'mp4', structureOnly: true, objectPath: `${PAID_MEDIA_PREFIX}c1/u1/m2.mp4`,
  generation: '17', ...over
});

test('a rendition is copied at the generation the pre-charge check approved', async () => {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET' });
    return { ok: true, json: async () => ({}) };
  };
  const result = await deliverPaidMediaToChat({
    adminBridge: { getAccessTokenForScope: async () => 'tok', getProjectId: () => 'huh-test' },
    fetchImpl,
    mediaUri: '',
    mediaStoragePath: `${PAID_MEDIA_PREFIX}c1/u1/m2.mp4`,
    // A rendition carries its four tier paths, and `paidVideo.js` is what says so: the delivery is
    // told the answer, so the count lives in one file.
    hasRenditionTiers: true,
    prefetched: renditionPrefetched(),
    chatId: 'c1', sellerUid: 'u1', messageId: 'm2'
  });
  assert.equal(result.delivered, true);
  const copies = calls.filter((c) => c.url.includes('/copyTo/'));
  assert.equal(copies.length, 1);
  // The precondition is the whole fix: without it the copy is a second, unchecked read of the path.
  assert.match(copies[0].url, /\?ifSourceGenerationMatch=17$/);
  assert.equal(calls.filter((c) => c.url.includes('alt=media')).length, 0, 'the approved verdict is not a reason to read the object again');
});

test('an object replaced after the check fails the copy instead of being delivered', async () => {
  // 412 is what the storage API answers a copy whose source is no longer the generation it was
  // given, which is exactly the case the pin exists for: the object the walk approved is gone.
  const calls = [];
  await assert.rejects(
    deliverPaidMediaToChat({
      adminBridge: { getAccessTokenForScope: async () => 'tok', getProjectId: () => 'huh-test' },
      fetchImpl: async (url, opts = {}) => {
        calls.push({ url, method: opts.method || 'GET' });
        if (String(url).includes('/copyTo/')) return { ok: false, status: 412, json: async () => ({}) };
        return { ok: true, json: async () => ({}) };
      },
      mediaUri: '',
      mediaStoragePath: `${PAID_MEDIA_PREFIX}c1/u1/m2.mp4`,
      hasRenditionTiers: true,
      prefetched: renditionPrefetched(),
      chatId: 'c1', sellerUid: 'u1', messageId: 'm2'
    }),
    (err) => err.code === 'MEDIA_DELIVERY_FAILED'
  );
  assert.equal(calls.filter((c) => c.url.includes('/copyTo/')).length, 1);
  assert.equal(calls.filter((c) => c.url.includes('uploadType=media')).length, 0, 'a refused copy must not become an upload of something else');
});

test('a rendition with no generation to pin is refused rather than copied unpinned', async () => {
  // The bytes path reads the object itself and so has no version to name. Copying anyway is the
  // delivery this refuses: a copy whose bytes nobody inspected.
  const calls = [];
  await assert.rejects(
    deliverPaidMediaToChat({
      adminBridge: { getAccessTokenForScope: async () => 'tok', getProjectId: () => 'huh-test' },
      fetchImpl: async (url, opts = {}) => {
        calls.push({ url, method: opts.method || 'GET' });
        if ((opts.method || 'GET') === 'GET') return { ok: true, arrayBuffer: async () => MP4_BYTES };
        return { ok: true, json: async () => ({}) };
      },
      mediaUri: '',
      mediaStoragePath: `${PAID_MEDIA_PREFIX}c1/u1/m2.mp4`,
      hasRenditionTiers: true,
      chatId: 'c1', sellerUid: 'u1', messageId: 'm2'
    }),
    (err) => err.code === 'MEDIA_DELIVERY_FAILED'
  );
  assert.equal(calls.filter((c) => c.url.includes('/copyTo/')).length, 0, 'nothing may be copied without a generation to pin it to');
});

test('an object that is not an image is refused, not delivered unexamined', async () => {
  await assert.rejects(
    deliverPaidMediaToChat({
      adminBridge: { getAccessTokenForScope: async () => 'tok', getProjectId: () => 'huh-test' },
      fetchImpl: async (url, opts = {}) => {
        if ((opts.method || 'GET') === 'GET') return { ok: true, arrayBuffer: async () => Buffer.from('%PDF-1.7 not a picture') };
        return { ok: true, json: async () => ({}) };
      },
      mediaUri: '',
      mediaStoragePath: `${PAID_MEDIA_PREFIX}c1/u1/m3.jpg`,
      chatId: 'c1', sellerUid: 'u1', messageId: 'm3'
    }),
    (err) => err.code === 'MEDIA_NOT_DELIVERABLE'
  );
});

test('mediaStoragePath from the protected doc selects the gated object even without a URL', async () => {
  const calls = [];
  const result = await deliverPaidMediaToChat({
    adminBridge: {
      getAccessTokenForScope: async () => 'tok',
      getProjectId: () => 'huh-test'
    },
    fetchImpl: async (url, opts = {}) => {
      calls.push({ url, method: opts.method || 'GET' });
      if ((opts.method || 'GET') === 'GET') return { ok: true, arrayBuffer: async () => CLEAN_JPEG };
      return { ok: true };
    },
    mediaUri: '',
    mediaStoragePath: `${PAID_MEDIA_PREFIX}c1/u1/m9.jpg`,
    chatId: 'c1', sellerUid: 'u1', messageId: 'm9'
  });
  assert.equal(result.delivered, true);
  const delivered = parseStorageDownloadUrl(result.mediaUri);
  assert.equal(delivered.bucket, 'huh-test.appspot.com');
  assert.equal(delivered.objectPath, `${DELIVERED_MEDIA_PREFIX}c1/m9.jpg`);
  assert.equal(calls.length, 3);
});

test('a failed copy raises MEDIA_DELIVERY_FAILED so the client can retry the idempotent unlock', async () => {
  await assert.rejects(
    deliverPaidMediaToChat({
      adminBridge: { getAccessTokenForScope: async () => 'tok' },
      fetchImpl: async () => ({ ok: false, status: 500 }),
      mediaUri: `${BUCKET_URL}paid_media%2Fc1%2Fu1%2Fm1.jpg?alt=media&token=t`,
      chatId: 'c1', sellerUid: 'u1', messageId: 'm1'
    }),
    (err) => err.code === 'MEDIA_DELIVERY_FAILED'
  );
});

// ---- Route level: the unlock route hands delivery to the deliverer after charging. ----

function startTestServer({ protectedDocs = {}, deliverImpl } = {}) {
  const env = {
    LIVEKIT_URL: 'wss://test.livekit.local',
    LIVEKIT_API_KEY: 'lk_test_key',
    LIVEKIT_API_SECRET: 'lk-test',
    PAID_MEDIA_ENABLED: 'true',
    SUBSCRIPTIONS_ENABLED: 'false'
  };
  const documents = [];
  const deliverCalls = [];
  const adminBridge = {
    getAccessTokenForScope: async () => 'scoped_tok',
    setDocument: async (args) => { documents.push(args); return { configured: true, ok: true }; },
    getDocument: async ({ path }) => {
      const clean = String(path || '').replace(/^\/+/, '');
      const doc = protectedDocs[clean];
      if (!doc) return { configured: true, exists: false, fields: {} };
      return { configured: true, exists: true, fields: doc };
    }
  };
  const tokens = {
    buyer_tok: { uid: 'uidBuyer1', name: 'Buyer', email: 'buyer@huh.app', isAdmin: false },
    seller_tok: { uid: 'uidSeller1', name: 'Seller', email: 'seller@huh.app', isAdmin: false }
  };
  const { server, getLedger, realtimeEngine } = createCallServer({
    env,
    tokenVerifier: async (token) => tokens[token] || null,
    // The bytes read has to answer with a real image: the unlock route reads the seller's object
    // before it charges, and an empty body is a refusal, not a fixture.
    fetchImpl: async (url) => (String(url).includes('alt=media')
      ? new Response(JPEG_1X1, { status: 200 })
      : { ok: true, status: 200, json: async () => ({}) }),
    firebaseAdminBridge: adminBridge,
    paidMediaDeliverer: async (args) => {
      deliverCalls.push(args);
      if (deliverImpl) return deliverImpl(args);
      return { delivered: false, mediaUri: args.mediaUri };
    }
  });
  realtimeEngine.roomCloser = async () => ({ ok: true });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        getLedger,
        documents,
        deliverCalls,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

async function api(baseUrl, method, path, token, body = null) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

async function fundAdult(ledger, uid, coins = 100) {
  await ledger.creditPlayPurchase({
    uid, packageId: `pkg_${coins}`, productId: 'ayer_coins_100',
    coinsCredited: coins, priceUsd: 0.99, purchaseToken: `ptok_${uid}`
  });
  await ledger.submitAgeVerification({
    uid, displayName: uid, email: `${uid}@huh.app`, dob: '1995-03-15',
    acceptedTermsAt: 1000, acceptedPrivacyAt: 1000
  });
  await ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: uid, decision: 'APPROVED' });
}

const CHAT_ID = 'uidBuyer1_uidSeller1';

function gatedDoc(messageId = 'msg_paid_gated') {
  return {
    [`private_chats/${CHAT_ID}/protected/${messageId}`]: {
      senderId: 'uidSeller1',
      participantIds: ['uidBuyer1', 'uidSeller1'],
      mediaUri: `${BUCKET_URL}paid_media%2F${CHAT_ID}%2FuidSeller1%2F${messageId}.jpg?alt=media&token=sellerTok`,
      mediaStoragePath: `paid_media/${CHAT_ID}/uidSeller1/${messageId}.jpg`,
      mediaPriceCoins: 50
    }
  };
}

test('unlock writes the DELIVERED uri (not the gated one) onto the message', async () => {
  const srv = await startTestServer({
    protectedDocs: gatedDoc(),
    deliverImpl: async () => ({ delivered: true, mediaUri: `${BUCKET_URL}private_chats%2F${CHAT_ID}%2FuidSeller1%2Fmsg_paid_gated.jpg?alt=media&token=buyerTok` })
  });
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 200);
    const res = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: 'msg_paid_gated' });
    assert.equal(res.status, 200);
    assert.equal(srv.deliverCalls.length, 1);
    assert.equal(srv.deliverCalls[0].mediaStoragePath, `paid_media/${CHAT_ID}/uidSeller1/msg_paid_gated.jpg`);
    assert.equal(srv.deliverCalls[0].sellerUid, 'uidSeller1');
    const write = srv.documents.find((d) => d.path.includes('/messages/'));
    assert.ok(write);
    assert.match(write.fields.mediaUri, /token=buyerTok/);
    assert.equal(write.fields.isUnlocked, true);
  } finally {
    await srv.close();
  }
});

test('a failed delivery is retryable and the retry does not charge again', async () => {
  let fail = true;
  const srv = await startTestServer({
    protectedDocs: gatedDoc(),
    deliverImpl: async () => {
      if (fail) throw new CallEngineError('MEDIA_DELIVERY_FAILED', 'delivery failed', 502);
      return { delivered: true, mediaUri: `${BUCKET_URL}private_chats%2F${CHAT_ID}%2FuidSeller1%2Fmsg_paid_gated.jpg?alt=media&token=buyerTok` };
    }
  });
  try {
    const ledger = await srv.getLedger();
    await fundAdult(ledger, 'uidBuyer1', 200);
    const first = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: 'msg_paid_gated' });
    assert.equal(first.status, 502);
    const walletAfterFail = await ledger.getWalletSummary('uidBuyer1', 5);
    fail = false;
    const second = await api(srv.baseUrl, 'POST', '/api/paid-media/unlock', 'buyer_tok', { chatId: CHAT_ID, messageId: 'msg_paid_gated' });
    assert.equal(second.status, 200);
    assert.equal(second.json.duplicate, true);
    const walletAfterRetry = await ledger.getWalletSummary('uidBuyer1', 5);
    // Charged exactly once across the failure and the retry.
    assert.equal(walletAfterFail.wallet.pointsBalance, walletAfterRetry.wallet.pointsBalance);
    assert.equal(walletAfterRetry.wallet.pointsBalance, 150);
    assert.equal(srv.deliverCalls.length, 2);
    const write = srv.documents.find((d) => d.path.includes('/messages/'));
    assert.match(write.fields.mediaUri, /token=buyerTok/);
  } finally {
    await srv.close();
  }
});

test('a seller cannot point delivery at another chat\'s paid object', async () => {
  let copies = 0;
  const fetchImpl = async (url) => {
    if (String(url).includes('/copyTo/')) copies += 1;
    return { ok: true, json: async () => ({}) };
  };
  await assert.rejects(
    () => deliverPaidMediaToChat({
      adminBridge: { getAccessTokenForScope: async () => 'tok' },
      fetchImpl,
      mediaUri: `${BUCKET_URL}paid_media%2Fother_chat%2Fvictim%2Fm1.jpg?alt=media`,
      chatId: 'c1',
      sellerUid: 'u1',
      messageId: 'm1'
    }),
    (err) => err && err.code === 'MEDIA_PATH_NOT_IN_CHAT'
  );
  assert.equal(copies, 0, 'nothing was copied out of the other chat');
});
