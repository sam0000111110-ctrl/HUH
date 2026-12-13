import { SERVER_GIFT_CATALOG } from '../ledgerStore.js';
import { CallEngineError } from '../callEngine.js';
import { resolveClientSpendPrice } from '../spendPricing.js';
import { BOOST_ENTRY_TYPE, BOOST_PRICE_COINS } from '../boost.js';
import { assertPaidMediaDeliverable, paidMediaObjectExists, paidMediaDeliveryFailed, paidMediaUndeliveredCoins, paidTierObjectPath, parseStorageDownloadUrl, sellerMediaObjectPath } from '../paidMediaDelivery.js';
import { revokeRefundedPaidMedia } from '../paidMediaRefundRevoke.js';
import { isVideoDoc, hasVideoRenditionTiers, resolveVideoConfig, validateVideoDocument, inspectVideoTiers } from '../paidVideo.js';
import { verifyChatMediaClearance } from '../chatMediaClearance.js';

// A paid image reveals in this many paid steps (25/50/75/100%).
const PAID_MEDIA_STAGES = 4;

// Client-chosen idempotency keys live in one namespace per account. The ledger keeps a single
// global key set, and the server builds predictable keys of its own (unlock_{msg}_{uid}_s{k},
// mission_{uid}_{day}_{id}, daily_...). Without a prefix a user could file a cheap spend under
// such a key and turn the real charge into a "replay" that moves no coins.
export const clientKey = (uid, key) => `c:${uid}:${String(key).trim()}`;

// The app sends a sha256 of the device id: 64 hex characters. Every free-coin device cap is guarded
// by this value, so a request without it used to skip the device ceiling entirely, and one client
// could farm the daily bonus across accounts. Presence and a plausible shape are required, and
// nothing here depends on what the id is made of or where the client got it.
const DEVICE_ID_PATTERN = /^[0-9a-f]{16,128}$/i;

/**
 * What a failed delivery still owes the buyer, stage by stage.
 *
 * `undeliveredStages` names the stages that were charged and never arrived, and `undeliveredCoins`
 * is the sum of what those stages actually took - not the cumulative charge through the last one.
 * The difference is money. A stage-1-delivered, stage-2-failed purchase used to record
 * `stageTarget(2)`, the total charged through stage 2, and the automatic refund is that number, so
 * the buyer was handed back stage 1's coins for an image they already had.
 */
function undeliveredRecord(fields = {}) {
  const stages = Array.isArray(fields.undeliveredStages)
    ? fields.undeliveredStages.map((s) => Number(s)).filter((s) => Number.isInteger(s) && s >= 0)
    : [];
  const coins = Number(fields.undeliveredCoins || 0);
  return { stages, coins: Number.isFinite(coins) && coins > 0 ? coins : 0 };
}

/**
 * Records one charged-but-undelivered stage, added to whatever is already owed.
 *
 * A second failure must not erase the first: the refund reads this record, and a single overwrite
 * kept only the last stage that broke. A stage recorded twice is not owed twice - the retry that
 * failed again charged nothing - so its coins are not added a second time.
 */
async function recordUndeliveredStage({ adminBridge, path, fields = {}, stage, coins, chatId = '' }) {
  // A stage that took nothing is owed nothing: recording it would add a zero to the owed total and
  // name a stage the buyer is not out of pocket for.
  if (!(Number(coins) > 0)) return;
  const doc = await adminBridge.getDocument({ path }).catch(() => null);
  const before = undeliveredRecord(doc?.exists ? doc.fields : {});
  const already = before.stages.includes(stage);
  await adminBridge.setDocument({
    path,
    fields: {
      ...fields,
      undeliveredStage: stage,
      undeliveredStages: already ? before.stages : [...before.stages, stage],
      undeliveredAtMs: Date.now(),
      undeliveredCoins: already ? before.coins : before.coins + Math.max(0, Number(coins) || 0)
    }
  }).catch(() => {});
  // The seller's own record moves once per stage, not once per attempt: a stage this buyer was
  // already owed is the same failure retried, and a retry that fails again charged nothing.
  if (!already) {
    await recordSellerDeliveryFailure({ adminBridge, chatId, messageId: fields.messageId });
  }
}

/**
 * One delivery failure on the seller's record: a count and when it last happened.
 *
 * The write is buyer-triggered, so it is bounded by the unit the buyer's own document already
 * dedupes on - the stage. It moves only when `recordUndeliveredStage` adds a stage the buyer was not
 * already owed, which is at most four times per purchase for a staged reveal and once for a
 * whole-price unlock, however many times a buyer retries a stage that keeps failing.
 *
 * Nothing per buyer travels with it: no uid, no stage, no timestamp of a particular attempt. The
 * detail of which stage a particular buyer is owed lives on their own unlock document, which only
 * they can read. This is a count and a clock, so the seller learns their file is not reaching buyers
 * without learning who tried to buy it or how often one of them tried.
 */
async function recordSellerDeliveryFailure({ adminBridge, chatId, messageId }) {
  if (!chatId || !messageId) return;
  const path = `private_chats/${chatId}/protected/${messageId}`;
  const doc = await adminBridge.getDocument({ path }).catch(() => null);
  // A document that is gone is not a record to move: a deleted or taken-down listing has no seller
  // screen to show this on, and inventing the document here would re-create it with only these two
  // fields, which is a paid payload with no media in it.
  if (!doc?.exists) return;
  const before = Number(doc.fields?.deliveryFailureCount);
  const count = (Number.isFinite(before) && before > 0 ? Math.floor(before) : 0) + 1;
  await adminBridge.setDocument({
    path,
    fields: { deliveryFailureCount: count, lastDeliveryFailureAtMs: Date.now() }
  }).catch(() => {});
}

/**
 * A stage arrived: it stops being owed, and the record goes back to what is still missing.
 *
 * This is the other half of the arithmetic. Without it a stage that failed and then delivered on a
 * retry would leave its coins in the owed total, and the next refund would pay for content the
 * buyer has.
 */
async function settleUndeliveredStage({ adminBridge, path, fields = {}, stage, coins }) {
  const doc = await adminBridge.getDocument({ path }).catch(() => null);
  const before = undeliveredRecord(doc?.exists ? doc.fields : {});
  const wasOwed = before.stages.includes(stage);
  const stages = before.stages.filter((s) => s !== stage);
  await adminBridge.setDocument({
    path,
    fields: {
      ...fields,
      undeliveredStage: stages.length ? stages[stages.length - 1] : null,
      undeliveredStages: stages,
      undeliveredAtMs: stages.length ? (doc?.fields?.undeliveredAtMs ?? Date.now()) : null,
      undeliveredCoins: wasOwed ? Math.max(0, before.coins - Math.max(0, Number(coins) || 0)) : before.coins
    }
  }).catch(() => {});
}

/** The request's device id, or a 400 explaining what is missing. Sends the refusal itself. */
/**
 * The gift line the whole room plays an animation for.
 *
 * Written by the server, in the same request that charged the buyer, because it is a money-backed
 * claim: the chat rule refuses a client that stamps `isGift` on its own message, which is what let
 * any viewer fake a gift for everyone. The wording stays the app's - it is localized there - and
 * arrives as `lineText`; what the server supplies is the fact that a gift was paid for.
 *
 * Returns whether the line was published. A false is not a failed gift: the coins moved and the
 * host was credited, and the buyer is told the line is the part that did not appear.
 */
async function publishStreamGiftLine({ adminBridge, streamId, senderUid, senderName, lineText, giftEmoji, giftId }) {
  const id = String(streamId || '').trim();
  const text = String(lineText || '').trim().slice(0, 1000);
  const name = String(senderName || '').trim();
  if (!id || !text || !name) return false;
  if (!adminBridge || typeof adminBridge.setDocument !== 'function') return false;
  const messageId = `smsg_gift_${Date.now()}_${Math.floor(Math.random() * 1000000)}`;
  await adminBridge.setDocument({
    path: `streams/${id}/messages/${messageId}`,
    fields: {
      senderId: String(senderUid || ''),
      senderName: name,
      originalText: text,
      timestamp: Date.now(),
      isGift: true,
      ...(giftEmoji ? { giftEmoji: String(giftEmoji).slice(0, 16) } : {}),
      giftId: String(giftId || '')
    },
    merge: false
  });
  return true;
}

/**
 * The name a stream line may carry, read from the buyer's own profile document.
 *
 * The message rule requires exactly this value, so a line posted under anything else is refused; the
 * app used to send its local copy of the name, and any drift between the two refused every comment.
 */
async function trustedDisplayNameFor({ adminBridge, user }) {
  const fromDoc = adminBridge && typeof adminBridge.getDocument === 'function'
    ? await adminBridge.getDocument({ path: `users/${String(user?.uid || '')}` })
      .then((doc) => String(doc?.fields?.displayName || '').trim())
      .catch(() => '')
    : '';
  if (fromDoc) return fromDoc;
  return String(user?.displayName || user?.name || '').trim();
}

function requireDeviceId(req, res, sendJson) {
  const raw = String(req.headers['x-device-id'] || '').trim();
  if (!raw) {
    sendJson(res, 400, { error: 'DEVICE_ID_REQUIRED', message: 'كل طلب نقاط مجانية لازم يبعت معرّف الجهاز (x-device-id).' });
    return null;
  }
  if (!DEVICE_ID_PATTERN.test(raw)) {
    sendJson(res, 400, { error: 'DEVICE_ID_INVALID', message: 'معرّف الجهاز غير صالح.' });
    return null;
  }
  return raw;
}

/**
 * Wallet, gift and paid-media routes.
 *
 * These are the money surfaces: every handler here either reads a balance or moves
 * coins, and they share one property that matters more than the code layout - the price
 * and the recipient come from the server, never from the request body alone.
 *
 * Extracted from server.js unchanged so the request pipeline (auth, App Check, rate
 * limit, gate state) stays in one place and this file can be read on its own.
 *
 * @param {object} deps
 * @param {(res, status, payload) => any} deps.sendJson
 * @param {(req, maxBytes?) => Promise<object>} deps.readJsonBody
 * @param {(enabled, code, label) => void} deps.assertFeatureEnabled
 * @param {object} deps.featureFlags
 * @param {object} deps.realtimeEngine
 * @param {object} deps.adminBridge
 * @returns {Record<string, (ctx: object) => Promise<any>>} handlers keyed by "METHOD /path"
 */
export function createWalletRoutes({
  sendJson,
  readJsonBody,
  assertFeatureEnabled,
  featureFlags,
  realtimeEngine,
  adminBridge,
  fetchImpl = globalThis.fetch,
  paidMediaDeliverer = null,
  env = process.env
}) {
  const videoConfig = resolveVideoConfig(env);
  // The deployment is single-instance. Serialize an unlock and refund for the same purchase so a
  // refund cannot read a charge while that request is still publishing the purchased tier.
  const inFlight = new Map();
  const serializePurchase = (handler) => async (ctx) => {
    const body = await readJsonBody(ctx.req);
    const key = JSON.stringify([ctx.user.uid, String(body.chatId || '').trim(), String(body.messageId || '').trim()]);
    const previous = inFlight.get(key);
    // Register synchronously before waiting on the earlier request.
    const next = (previous ? previous.catch(() => {}) : Promise.resolve()).then(() => handler(ctx, body));
    inFlight.set(key, next);
    try {
      return await next;
    } finally {
      if (inFlight.get(key) === next) inFlight.delete(key);
    }
  };
  return {
    'GET /api/wallet/summary': async ({ res, parsedUrl, user, activeLedger }) => {
      const limit = Number(parsedUrl.searchParams.get('limit') || '50');
      const summary = await activeLedger.getWalletSummary(user.uid, limit);
      return sendJson(res, 200, { ...summary, featureFlags });
    },

    // A buyer asks for their coins back for one paid image. The price, the purchase and the
    // monthly cap all come from the ledger; the request only says which message. Whether the
    // delivery failed is the server's own answer from the chat documents, so a client cannot
    // claim it to skip the review.
    'POST /api/paid-media/refund': serializePurchase(async ({ res, user, activeLedger }, body) => {
      assertFeatureEnabled(featureFlags.paidMediaEnabled, 'PAID_MEDIA_ENABLED', 'المحتوى المدفوع');
      const chatId = String(body.chatId || '').trim();
      const messageId = String(body.messageId || '').trim();
      if (!chatId || !messageId || chatId.includes('/') || messageId.includes('/')) {
        throw new CallEngineError('INVALID_REQUEST', 'معرّف المحادثة والرسالة مطلوبان', 400);
      }
      const charges = await activeLedger.paidMediaRecoveryCharges({ buyerUid: user.uid, chatId, messageId });
      const recovery = await paidMediaRecoveryView({ adminBridge, chatId, messageId, buyerUid: user.uid, charges });
      if (!recovery) {
        return sendJson(res, 503, {
          error: 'REFUND_RETRY_LATER',
          message: 'تعذر قراءة سجل الشراء الآن. حاول الاسترداد مرة أخرى بعد قليل.',
          retryable: true
        });
      }
      const result = await activeLedger.requestPaidMediaRefund({ buyerUid: user.uid, messageId, ...recovery });
      if (result.status === 'REFUNDED') {
        // The money is back; the copies the buyer was handed have to go too, or the refund hides a
        // bubble while the file stays one URL away. Reported in the response, never thrown: the
        // refund has already paid out.
        result.revocation = await revokeRefundedPaidMedia({
          adminBridge,
          fetchImpl,
          chatId,
          messageId,
          buyerUid: user.uid,
          sellerUid: result.refund?.sellerUid || null
        }).catch((err) => ({ revoked: false, complete: false, error: String((err && err.message) || err) }));
      }
      return sendJson(res, result.status === 'REFUSED' ? 409 : 200, result);
    }),

    // The buyer's own paid-media purchases, so the refund affordance survives an app restart. Read
    // only by construction: it answers what the refund route would pay and no path from here moves
    // a coin. The list comes from the caller's own ledger rows, so another buyer's purchase has no
    // way into the answer, and the refund itself stays gated exactly where it was.
    //
    // A purchase the server has settled - delivered, or already paid back - is answered with the
    // amount still owed at zero rather than left out, because the app has to be able to tell "this
    // debt is over" from "the server could not say". The second one is an omission and the app
    // keeps what it holds; the first is an answer and the app drops it. Saying nothing about a
    // settled purchase would leave a refund button on a delivered image for ever.
    'GET /api/paid-media/recovery': async ({ res, user, activeLedger }) => {
      assertFeatureEnabled(featureFlags.paidMediaEnabled, 'PAID_MEDIA_ENABLED', 'المحتوى المدفوع');
      const charged = await activeLedger.paidMediaChargedPurchases({ buyerUid: user.uid });
      const answered = await Promise.all(charged.map(async (purchase) => {
        const settled = { chatId: purchase.chatId, messageId: purchase.messageId, undeliveredCoins: 0, refunded: true };
        // The money is already back: settled by the ledger, without a delivery check to disagree
        // with it.
        if (purchase.refunded) return settled;
        // The same reading the refund route makes of one purchase: which charged stages never
        // reached the buyer. Null is "could not read", and a read that cannot answer says nothing
        // rather than claiming either that money is owed or that it is not.
        const recovery = await paidMediaRecoveryView({
          adminBridge,
          chatId: purchase.chatId,
          messageId: purchase.messageId,
          buyerUid: user.uid,
          charges: purchase.charges
        });
        if (!recovery) return null;
        const undeliveredCoins = recovery.deliveryFailed === true
          ? Math.max(0, Number(recovery.recoveryTargetCoins) || 0)
          : 0;
        return { chatId: purchase.chatId, messageId: purchase.messageId, undeliveredCoins, refunded: false };
      }));
      const purchases = answered.filter(Boolean);
      return sendJson(res, 200, { count: purchases.length, purchases });
    },

    'POST /api/wallet/daily-bonus': async ({ req, res, user, activeLedger }) => {
      const deviceId = requireDeviceId(req, res, sendJson);
      if (!deviceId) return;
      const result = await activeLedger.claimDailyBonus({ uid: user.uid, deviceId });
      return sendJson(res, 200, result);
    },

    'POST /api/wallet/mission-reward': async ({ req, res, user, activeLedger }) => {
      assertFeatureEnabled(featureFlags.missionRewardsEnabled, 'MISSION_REWARDS_ENABLED', 'مكافآت المهام');
      const deviceId = requireDeviceId(req, res, sendJson);
      if (!deviceId) return;
      const body = await readJsonBody(req);
      const result = await activeLedger.claimMissionReward({
        uid: user.uid,
        missionId: body.missionId,
        deviceId
      });
      return sendJson(res, 200, result);
    },

    'POST /api/wallet/spend': async ({ req, res, user, activeLedger }) => {
      const body = await readJsonBody(req);
      // Without a client key a retried request spends twice. The app always sends one.
      if (!String(body.idempotencyKey || '').trim()) {
        return sendJson(res, 400, {
          error: 'MISSING_IDEMPOTENCY_KEY',
          message: 'كل عملية خصم لازم يكون معاها مفتاح تكرار (idempotencyKey).'
        });
      }
      // Authorisation before pricing: a suspended, banned or unverified account is
      // refused before it can learn anything about prices.
      await activeLedger.assertUserCanOperate(user.uid, { requireAgeVerified: true });
      // The price is the server's, not the client's: the claimed amount is only checked
      // against it, and the ledger is always charged the server figure.
      const priced = resolveClientSpendPrice({
        entryType: body.entryType,
        chatType: body.chatType,
        genderFilter: body.genderFilter,
        countryFilter: body.countryFilter,
        amount: body.amount
      });
      // A boost already running is not sold again. `getActiveBoostUntil` is the newest boost charge
      // plus 24 hours, so a second purchase inside the window would charge 100 coins and only move
      // the expiry to now + 24 h, throwing away whatever time was left. Refusing is the honest
      // answer: the buyer keeps their coins and the screen shows when the current boost ends.
      if (priced.entryType === BOOST_ENTRY_TYPE) {
        const activeUntilMs = await activeLedger.getActiveBoostUntil(user.uid);
        if (activeUntilMs > Date.now()) {
          return sendJson(res, 409, {
            error: 'BOOST_ALREADY_ACTIVE',
            message: 'عندك تعزيز شغّال بالفعل. تقدر تجدد بعد ما ينتهي.',
            boostedUntilMs: activeUntilMs
          });
        }
      }
      const result = await activeLedger.spendCoins({
        uid: user.uid,
        amount: priced.amount,
        entryType: priced.entryType,
        description: priced.description,
        idempotencyKey: clientKey(user.uid, body.idempotencyKey),
        referenceId: body.referenceId || null,
        metadata: body.metadata || {}
      });
      // A boost answers with the new expiry so the app can show "active until ..." without a
      // second request, and so the charge and the effect are read from one response.
      if (priced.entryType === BOOST_ENTRY_TYPE) {
        return sendJson(res, 200, {
          ...result,
          coinsCost: priced.amount,
          boostedUntilMs: await activeLedger.getActiveBoostUntil(user.uid)
        });
      }
      return sendJson(res, 200, result);
    },

    'GET /api/boost/status': async ({ res, user, activeLedger }) => {
      return sendJson(res, 200, {
        boostedUntilMs: await activeLedger.getActiveBoostUntil(user.uid),
        coinsCost: BOOST_PRICE_COINS
      });
    },

    'POST /api/wallet/gift': async ({ req, res, user, activeLedger }) => {
      const body = await readJsonBody(req);
      if (!String(body.idempotencyKey || '').trim()) {
        return sendJson(res, 400, {
          error: 'MISSING_IDEMPOTENCY_KEY',
          message: 'كل هدية لازم يكون معاها مفتاح تكرار (idempotencyKey).'
        });
      }
      const isPaidMedia = String(body.giftId || '').startsWith('media_') || body.isPaidMedia === true;
      if (isPaidMedia) {
        assertFeatureEnabled(featureFlags.paidMediaEnabled, 'PAID_MEDIA_ENABLED', 'فتح الوسائط المدفوعة');
      }
      // The server decides what a gift is attributed to. `getStream` answers only a stream that is
      // LIVE, so a body `streamId` that does not resolve is refused here, before any charge: filed
      // against another host's stream it would poison every per-stream total read off
      // `gift_events.stream_id` and the ledger reference, and there is no live room for the gift to
      // belong to in the first place.
      const requestedStreamId = String(body.streamId || '').trim();
      const activeStream = requestedStreamId ? realtimeEngine.getStream(requestedStreamId) : null;
      if (requestedStreamId && !activeStream) {
        return sendJson(res, 409, {
          error: 'STREAM_NOT_LIVE',
          message: 'البث ده مش شغال، مينفعش تتبعت هدية عليه.'
        });
      }
      const resolvedRecipient = body.recipientUid || activeStream?.hostUid || '';
      const result = await activeLedger.sendGiftAtomic({
        senderUid: user.uid,
        recipientUid: resolvedRecipient,
        giftId: body.giftId,
        giftName: body.giftName,
        coinsCost: body.coinsCost,
        idempotencyKey: clientKey(user.uid, body.idempotencyKey),
        // The resolved stream's own id, never the body value: the room a gift is filed against is
        // the room the server found live, not the one the client named.
        streamId: activeStream ? activeStream.id : null
      });
      // The stream's diamond counter is the host's earnings for gifts the host received. A gift a
      // viewer sends to someone else in the room is still attributed to the room, but it must not
      // credit the host's counter with coins the host never got.
      if (activeStream && resolvedRecipient === activeStream.hostUid && !result.duplicate) {
        realtimeEngine.recordStreamGift({
          streamId: activeStream.id,
          coinsCost: result.coinsCost
        });
      }
      // The line the room sees. A replayed gift already has its line from the first attempt, so a
      // duplicate writes none: the buyer must not get a second animation for one charge.
      let linePosted = true;
      if (activeStream && !result.duplicate) {
        const senderName = await trustedDisplayNameFor({ adminBridge, user });
        linePosted = await publishStreamGiftLine({
          adminBridge,
          streamId: activeStream.id,
          senderUid: user.uid,
          senderName,
          lineText: body.lineText,
          giftEmoji: body.giftEmoji,
          giftId: body.giftId
        }).catch((lineErr) => {
          console.error(JSON.stringify({
            level: 'error',
            msg: 'stream_gift_line_write_failed',
            streamId: activeStream.id,
            error: lineErr && lineErr.message ? lineErr.message : String(lineErr)
          }));
          return false;
        });
      }
      return sendJson(res, 200, { ...result, linePosted });
    },

    // Paid private media: charge first (server-side price), then deliver the image.
    'POST /api/paid-media/unlock': serializePurchase(async ({ res, user, activeLedger }, body) => {
      assertFeatureEnabled(featureFlags.paidMediaEnabled, 'PAID_MEDIA_ENABLED', 'فتح الوسائط المدفوعة');
      const chatId = String(body.chatId || '').trim();
      const messageId = String(body.messageId || '').trim();
      if (!chatId || !messageId) {
        return sendJson(res, 400, { error: 'INVALID_REQUEST', message: 'معرّف المحادثة والرسالة مطلوبان' });
      }
      if (!chatId || !messageId || chatId.includes('/')) {
        return sendJson(res, 400, { error: 'INVALID_REQUEST', message: 'معرّف المحادثة والرسالة مطلوبان' });
      }
      const protectedDoc = await adminBridge.getDocument({
        path: `private_chats/${chatId}/protected/${messageId}`
      });
      if (!protectedDoc.exists) {
        return sendJson(res, 404, { error: 'MEDIA_NOT_FOUND', message: 'المحتوى المدفوع غير موجود' });
      }
      const sellerUid = String(protectedDoc.fields.senderId || '');
      const protectedParticipants = Array.isArray(protectedDoc.fields.participantIds)
        ? protectedDoc.fields.participantIds.map(String)
        : [];
      // The chat id is the two uids sorted and joined, so recomputing it from the
      // authenticated caller and the seller proves this chat is the caller's own.
      const expectedChatId = [user.uid, sellerUid].filter(Boolean).sort().join('_');
      if (!sellerUid || chatId !== expectedChatId || !protectedParticipants.includes(user.uid)) {
        return sendJson(res, 403, { error: 'CHAT_FORBIDDEN', message: 'هذه المحادثة ليست لك' });
      }
      const mediaUri = String(protectedDoc.fields.mediaUri || '');
      const mediaStoragePath = String(protectedDoc.fields.mediaStoragePath || '');
      const priceCoins = Number(protectedDoc.fields.mediaPriceCoins);
      if (!sellerUid || sellerUid === user.uid) {
        return sendJson(res, 400, { error: 'INVALID_SELLER', message: 'لا يمكن فتح محتواك الخاص' });
      }
      if (!mediaUri || !Number.isInteger(priceCoins) || priceCoins <= 0) {
        return sendJson(res, 400, { error: 'INVALID_MEDIA', message: 'بيانات المحتوى المدفوع غير صالحة' });
      }
      // The document names the object to deliver, and nothing checked that the object is one this
      // seller owns for this message: the tiered loop falls back to mediaStoragePath for any stage
      // without a declared tier, and a document written before renditions shipped uses it directly.
      // A path pointing anywhere else passes the existence check, the charge runs, the copy then
      // refuses, and the buyer is left with a 502 and their coins with the seller. Refuse it before
      // anything moves, on the same folder rule the tiers get.
      // A document that names no path is not naming anything wrong: older ones rely on mediaUri and
      // the deliverer's own resolution, and that behaviour is left exactly as it was.
      if (mediaStoragePath && !sellerMediaObjectPath({ chatId, senderUid: sellerUid, messageId, objectPath: mediaStoragePath })) {
        return sendJson(res, 400, { error: 'INVALID_MEDIA', message: 'بيانات المحتوى المدفوع غير صالحة' });
      }
      // Is this a video? Asked once, here, because two decisions below need the answer before any
      // money moves: moderation refuses a video outright, and the video branch applies its own price
      // band, duration cap and tier structure. Asking it twice is how the delivery and the validator
      // came to disagree about what a video is (H229).
      const videoDocument = isVideoDoc(protectedDoc.fields) ||
        hasVideoRenditionTiers({ tiers: protectedDoc.fields.mediaTierPaths, chatId, sellerUid, messageId });
      // The buyer's progress through this item: read by the moderation refusal below, and by the
      // staged charge further down. A path, not a read - nothing is fetched unless a branch needs it.
      const unlockDocPath = `private_chats/${chatId}/unlocks/${messageId}_${user.uid}`;
      // Chat media moderation, when it is on, gates the purchase on the score the seller's upload
      // got. Flag off is the unlock route exactly as it was: no clearance document is consulted.
      if (featureFlags.chatMediaModerationEnabled) {
        if (videoDocument) {
          // Nothing scores a video, so no clearance for one can exist: the provider scores a single
          // image, and the video send uploads four renditions nobody inspects. The gate used to ask
          // a video for a clearance it could never have, which answered MEDIA_NOT_CLEARED for ever -
          // the buyer told the content was under review, for a review that cannot happen. Say the
          // true thing instead, and say it before anything is charged.
          //
          // A purchase that already started is finished. A flag flipped while a buyer sits between
          // stages must not strand the coins already taken for stages they do not have: the buyer's
          // own refund route pays only for stages recorded as undelivered, and a refusal records
          // nothing. A read that throws must read as nothing paid here, not as a 500 on a purchase.
          const inFlight = await adminBridge.getDocument({ path: unlockDocPath }).catch(() => null);
          const stagesAlreadyPaid = Number(inFlight?.exists ? inFlight.fields?.chargedStages || 0 : 0);
          if (!(stagesAlreadyPaid > 0)) {
            return sendJson(res, 409, {
              error: 'PAID_VIDEO_NOT_MODERATED',
              message: 'بيع الفيديو المدفوع متوقف وقت تشغيل فحص المحتوى. لم يُخصم منك شيء.'
            });
          }
        } else {
          // The clearance is checked against the object that is there now, not just against the path:
          // a seller can overwrite the object after it was scored, and the buyer must not pay for bytes
          // nobody looked at.
          const projectId = typeof adminBridge.getProjectId === 'function' ? adminBridge.getProjectId() : '';
          const clearance = await verifyChatMediaClearance({
            adminBridge,
            fetchImpl,
            chatId,
            messageId,
            bucket: parseStorageDownloadUrl(mediaUri)?.bucket || (projectId ? `${projectId}.appspot.com` : ''),
            objectPath: mediaStoragePath
          });
          if (!clearance.cleared) {
            if (clearance.reason === 'MEDIA_CHANGED') {
              return sendJson(res, 409, {
                error: 'MEDIA_CHANGED',
                message: 'المحتوى اتغيّر بعد ما اتفحص. بلّغ عن الرسالة، ولم يُخصم منك شيء.'
              });
            }
            return sendJson(res, 409, {
              error: 'MEDIA_NOT_CLEARED',
              message: 'المحتوى لا يزال تحت الفحص. جرّب بعد قليل، ولم يُخصم منك شيء.'
            });
          }
        }
      }

      // A refunded purchase is finished. The refund returns the coins and marks the ledger row, but
      // without this check a buyer could take the refund, retry the unlock, and be delivered the
      // content for free while keeping the money.
      const refunded = await activeLedger.mediaRefundFor({ buyerUid: user.uid, messageId });
      if (refunded) {
        return sendJson(res, 409, {
          error: 'PURCHASE_REFUNDED',
          message: 'تم استرداد ثمن هذا المحتوى، فلا يمكن فتحه مرة أخرى.'
        });
      }

      // A moderation removal is a marker on the documents, not always a missing object: a confirmed
      // violation removes the declared path and marks the document, a staged upload has more than one
      // object, and the retention job empties a message without deleting its payload. The object
      // check below therefore finds something to sell and the charge lands for content the platform
      // has already taken down. The markers are the authoritative answer, and a payload that
      // disappears while this request is in flight counts the same way. Read as late as possible,
      // immediately before the money moves, because a takedown can land mid-request.
      const mediaWasRemoved = async () => {
        const [messageRes, protectedRes] = await Promise.all([
          adminBridge.getDocument({ path: `private_chats/${chatId}/messages/${messageId}` }),
          adminBridge.getDocument({ path: `private_chats/${chatId}/protected/${messageId}` })
        ]);
        if (!protectedRes?.exists) return true;
        const marked = (doc) =>
          // Only the marker. `deleted` is not in this predicate on purpose: nothing writes it on a
          // message or a protected document - retention deletes the document instead, and the rules
          // refuse a client that tries to set it - so a condition on it could never fire.
          doc?.exists === true && doc.fields?.mediaRemovedByModeration === true;
        return marked(messageRes) || marked(protectedRes);
      };
      // Answers the buyer and says whether it did. sendJson returns undefined, so its result cannot be
      // used as the "refused" signal: a caller that returned it would fall through and charge a second
      // time into a response that is already on the wire.
      const refuseRemovedContent = async (extra = {}) => {
        if (!(await mediaWasRemoved())) return false;
        // A staged reveal can be tombstoned after a stage was paid, so the refusal carries the same
        // stage numbers the missing-object refusal above carries: the buyer's app reads them to keep
        // the refund path for the stage that did land, and without them it is told they paid nothing.
        sendJson(res, 410, {
          error: 'MEDIA_GONE',
          message: extra.chargedStages > 0
            ? 'المحتوى اتشال. مش هيتخصم منك باقي المراحل، والمراحل اللي دفعت ثمنها بتفضل معاك.'
            : 'المحتوى اتشال، ولم يُخصم منك شيء.',
          ...extra
        });
        return true;
      };

      // Tiered reveal: when the seller uploaded staged renditions, the buyer pays in
      // PAID_MEDIA_STAGES steps and the backend delivers one sharper tier per step, so a
      // modified client can never hold more image than it paid for. Documents without
      // tiers (sent before renditions shipped) take the single full-charge path below.
      const declaredTierPaths = Array.isArray(protectedDoc.fields.mediaTierPaths)
        ? protectedDoc.fields.mediaTierPaths.map((p) => String(p || '').trim()).filter(Boolean)
        : [];
      // The seller writes this list. A path that does not name an object this seller owns for this
      // message used to be discovered only after the charge, when the copy failed: the buyer paid and
      // got nothing while the coins stayed with the seller. Refuse before anything moves.
      if (declaredTierPaths.some((p) => !paidTierObjectPath({ chatId, senderUid: sellerUid, messageId, objectPath: p }))) {
        return sendJson(res, 400, { error: 'INVALID_MEDIA', message: 'بيانات المحتوى المدفوع غير صالحة' });
      }
      const tierPaths = declaredTierPaths;
      const progressDoc = await adminBridge.getDocument({ path: unlockDocPath });
      const progress = progressDoc.exists ? progressDoc.fields : null;
      // The price locks at the first touch: a seller editing afterwards cannot move a
      // reveal already in progress.
      const lockedPriceCoins = Number.isInteger(Number(progress?.lockedPriceCoins)) && Number(progress.lockedPriceCoins) > 0
        ? Number(progress.lockedPriceCoins)
        : priceCoins;
      // The buyer agreed to the price on their screen. A seller can delete and re-create the
      // protected document with a higher price, so when the app says which price it showed, a
      // different server price is refused before any coin moves. Older builds send nothing and
      // keep the previous behaviour.
      if (body.expectedPriceCoins !== undefined && body.expectedPriceCoins !== null && body.expectedPriceCoins !== '') {
        if (Number(body.expectedPriceCoins) !== lockedPriceCoins) {
          return sendJson(res, 409, {
            error: 'PRICE_CHANGED',
            message: 'السعر اتغيّر من البائع. راجع السعر الجديد وحاول تاني.',
            priceCoins: lockedPriceCoins
          });
        }
      }
      // Absent means "open now"; anything present must be a whole stage 1..N. A garbage value
      // used to fall through to the open-everything path.
      const stageGiven = body.stage !== undefined && body.stage !== null && body.stage !== '' && Number(body.stage) !== 0;
      const requestedStage = stageGiven ? Number(body.stage) : 0;
      if (stageGiven && (!Number.isInteger(requestedStage) || requestedStage < 1 || requestedStage > PAID_MEDIA_STAGES)) {
        return sendJson(res, 400, { error: 'INVALID_STAGE', message: 'مرحلة الفتح غير صالحة' });
      }

      // Paid video: same staged charge below, with its own gate and checks up front. A video
      // is never sold in one piece, so the four renditions are mandatory.
      //
      // "Is this a video" was answered once, above, and this branch uses that answer: the
      // declaration, or the shape a rendition must have. Asking only the declaration let a document
      // that carries the four `_v{n}.mp4` tiers and declares no kind be delivered as a rendition
      // while this branch skipped the price band, the duration cap and the tier inspection - the
      // delivery and the validator disagreeing about what a video is.
      if (videoDocument) {
        assertFeatureEnabled(featureFlags.paidVideoEnabled, 'PAID_VIDEO_ENABLED', 'الفيديو المدفوع');
        validateVideoDocument({ fields: protectedDoc.fields, chatId, sellerUid, messageId, priceCoins: lockedPriceCoins, cfg: videoConfig });
        if (Number(progress?.chargedStages || 0) === 0) {
          const problem = await inspectVideoTiers({ adminBridge, fetchImpl, mediaUri, tierPaths, cfg: videoConfig });
          if (problem) return sendJson(res, problem.status, { error: problem.code, message: problem.message });
        }
      }

      // The object this call is about to charge for, refused here if the delivery step would refuse
      // it. The fetch, the resolver and the normaliser are the delivery step's own three helpers, and
      // the bytes it approves are handed to the delivery that follows the charge: a seller can
      // overwrite their own object at any time (`storage.rules` lets them update that path), so a
      // second read after the money moved could hand the buyer bytes nobody validated. Handing the
      // bytes over also removes a second download on every unlock.
      //
      // It runs immediately before the charge and holds no lock: the fetch is the slowest thing in
      // this route, and a lock held across it would let one slow object stall other buyers of the
      // same item.
      //
      // Both kinds are gated here, and the paragraph below says how: an image is rebuilt from the
      // segments a decoder needs, a video is copied as a rendition, so the video's check is the
      // container walk in `mp4Structure.js`. A document whose bytes are the other kind - an image
      // whose object is a container, a video whose object is not - is refused before any charge.
      //
      // It answers nothing itself. A stage-less reveal walks the stages, so a refusal can land after
      // earlier stages were charged and delivered; the caller decides how to say that, because a
      // failure report while the buyer's paid tiers are open reads as a bug.
      const deliverabilityGate = async (objectPath, stage) => {
        // Only bytes are handed on. The check answers `{ checked: false }` when there is nothing to
        // check - a path outside this seller's folder - and `{ checked: false, missing: true }` when
        // the object vanished mid-request; neither carries bytes, and passing either to the delivery
        // made it take its prefetched branch with nothing in it.
        //
        // Video documents are checked here too, and by range: the delivery copies a rendition rather
        // than rebuilding it, so the check on one is the container walk in `mp4Structure.js` read off
        // the object's headers instead of downloaded, and it is the same walk the delivery runs. A
        // video the delivery cannot hand over is refused before the money moves, which is the whole
        // point of this gate.
        //
        // Both answers are handed on: the bytes an image was checked as, and the verdict a video was
        // checked to, because the delivery needs the first to upload and the second to know it may
        // copy without reading the object again.
        const handOn = (approved) => (approved?.bytes || approved?.structureOnly === true ? approved : null);
        try {
          const approved = await assertPaidMediaDeliverable({
            adminBridge, fetchImpl, mediaUri, mediaStoragePath: objectPath, chatId, sellerUid,
            mediaKind: protectedDoc.fields.mediaKind,
            hasRenditionTiers: hasVideoRenditionTiers({ tiers: protectedDoc.fields.mediaTierPaths, chatId, sellerUid, messageId })
          });
          return { ok: true, approved: handOn(approved) };
        } catch (deliverabilityError) {
          const reason = deliverabilityError?.details?.reason || '';
          if (deliverabilityError?.code === 'MEDIA_NOT_DELIVERABLE') {
            return {
              ok: false,
              status: 422,
              reason,
              payload: {
                error: 'MEDIA_NOT_DELIVERABLE',
                message: 'المحتوى غير صالح للتسليم، ولم يُخصم منك شيء. اطلب من البائع رفعه من جديد.',
                // The normaliser's own code. Omitted when it has none, rather than sent as null:
                // a non-null field on the client throws on an explicit null.
                ...(reason ? { reason } : {}),
                stage
              }
            };
          }
          // The object could not be read at all: retryable, and nothing was charged for it.
          return {
            ok: false,
            status: 502,
            payload: {
              error: 'MEDIA_DELIVERY_UNAVAILABLE',
              message: 'تعذر فحص المحتوى الآن، ولم يُخصم منك شيء. جرّب بعد قليل.',
              retryable: true,
              stage
            }
          };
        }
      };

      if (tierPaths.length > 0) {
        const stageTarget = (stage) => Math.round((lockedPriceCoins * stage) / PAID_MEDIA_STAGES);
        // The schedule the server actually charges, published so the buyer's button says the price
        // the ledger will take (H33). The client used to compute `Math.round(price * s / 4f)` in
        // float and assert it matched the server; nothing made the two agree, and a disagreement
        // is a charge the buyer did not agree to. Same integer arithmetic as the charge below.
        const stagePrices = Array.from({ length: PAID_MEDIA_STAGES }, (_, i) => stageTarget(i + 1));
        const priceView = (stagesPaid) => ({
          stagePrices,
          nextStagePriceCoins: stagesPaid < PAID_MEDIA_STAGES ? stagePrices[stagesPaid] : null,
          deliveredStage: stagesPaid
        });
        let chargedStages = Number(progress?.chargedStages || 0);
        // What this request found already paid. Only a stage charged by this request makes a later
        // refusal a partial success; a stage paid by an earlier request does not, or a tap that
        // charged nothing would be answered as a success.
        const stagesPaidAtEntry = chargedStages;
        if (requestedStage > 0 && (!Number.isInteger(requestedStage) || requestedStage > PAID_MEDIA_STAGES)) {
          return sendJson(res, 400, { error: 'INVALID_STAGE', message: 'مرحلة الفتح غير صالحة' });
        }
        if (requestedStage > 0 && requestedStage <= chargedStages) {
          // Already paid for this stage: idempotent replay, no charge.
          const summary = await activeLedger.getWalletSummary(user.uid, 5);
          return sendJson(res, 200, {
            ...summary,
            duplicate: true,
            stage: requestedStage,
            chargedStages,
            chargedTotal: Number(progress?.chargedTotal || 0),
            priceCoins: lockedPriceCoins,
            unlocked: chargedStages >= PAID_MEDIA_STAGES,
            ...priceView(chargedStages)
          });
        }
        if (requestedStage > 0 && requestedStage !== chargedStages + 1) {
          return sendJson(res, 409, {
            error: 'STAGE_SEQUENCE',
            message: 'افتح المراحل بالترتيب',
            chargedStages,
            priceCoins: lockedPriceCoins,
            ...priceView(chargedStages)
          });
        }
        // A stage-less request on a tiered image completes every remaining stage (the
        // "open now" button); a staged request charges exactly one. Each stage is its own
        // atomic, idempotent charge, and a delivery failure or a thin balance leaves the
        // earlier stages paid and resumable.
        const lastStage = requestedStage > 0 ? requestedStage : PAID_MEDIA_STAGES;
        let duplicate = false;
        while (chargedStages < lastStage) {
          const nextStage = chargedStages + 1;
          // Never charge for an object the seller already deleted.
          const nextTierPath = tierPaths[nextStage - 1] || mediaStoragePath;
          if (await paidMediaObjectExists({ adminBridge, fetchImpl, mediaUri, mediaStoragePath: nextTierPath }) === false) {
            return sendJson(res, 410, {
              error: 'MEDIA_GONE',
              message: 'البائع حذف هذا المحتوى، لم يُخصم منك شيء.',
              chargedStages,
              chargedTotal: stageTarget(chargedStages),
              priceCoins: lockedPriceCoins
            });
          }
          if (await refuseRemovedContent({
            chargedStages,
            chargedTotal: stageTarget(chargedStages),
            priceCoins: lockedPriceCoins
          })) return;
          const gate = await deliverabilityGate(nextTierPath, nextStage);
          if (!gate.ok) {
            if (chargedStages > stagesPaidAtEntry) {
              // This request already delivered stages, so a refusal here is a partial success, not a
              // failed purchase: answering 422 would put "the unlock failed" on screen while the
              // tiers the buyer just paid for are open in front of them. The truth is the state
              // below - those stages paid, the next one refused and why - and a retry after a
              // re-upload charges only the stages that have not arrived.
              const summary = await activeLedger.getWalletSummary(user.uid, 5);
              return sendJson(res, 200, {
                ...summary,
                duplicate,
                stage: chargedStages,
                chargedStages,
                chargedTotal: stageTarget(chargedStages),
                priceCoins: lockedPriceCoins,
                unlocked: chargedStages >= PAID_MEDIA_STAGES,
                refusedStage: nextStage,
                ...(gate.reason ? { refusedReason: gate.reason } : {}),
                ...priceView(chargedStages)
              });
            }
            return sendJson(res, gate.status, gate.payload);
          }
          const prefetched = gate.approved;
          const delta = stageTarget(nextStage) - stageTarget(chargedStages);
          if (delta > 0) {
            const stageResult = await activeLedger.sendGiftAtomic({
              senderUid: user.uid,
              recipientUid: sellerUid,
              giftId: `media_${messageId}_s${nextStage}`,
              giftName: 'فتح محتوى خاص',
              coinsCost: delta,
              idempotencyKey: `unlock_${messageId}_${user.uid}_s${nextStage}`,
              streamId: null,
              allowMediaUnlock: true,
              mediaRecovery: { chatId, messageId, stage: nextStage }
            });
            duplicate = duplicate || Boolean(stageResult.duplicate);
          }
          const isFinalStage = nextStage >= PAID_MEDIA_STAGES;
          const tierPath = tierPaths[nextStage - 1] || mediaStoragePath;
          // Deliver this stage's tier only after its money moved. The final stage lands
          // on the canonical chat path; earlier tiers get a _t{stage} suffix.
          let delivery;
          try {
            delivery = paidMediaDeliverer
              ? await paidMediaDeliverer({
                  adminBridge,
                  fetchImpl,
                  mediaUri,
                  mediaStoragePath: tierPath,
                  chatId,
                  sellerUid,
                  messageId,
                  objectSuffix: isFinalStage ? '' : `_t${nextStage}`,
                  prefetched,
                  mediaKind: protectedDoc.fields.mediaKind,
                  hasRenditionTiers: hasVideoRenditionTiers({ tiers: protectedDoc.fields.mediaTierPaths, chatId, sellerUid, messageId })
                })
              : { mediaUri };
          } catch (deliveryError) {
            // The money for this stage has already moved and the loop variable has not caught up
            // yet, so the numbers come from the charge that happened, not from chargedStages. A
            // buyer whose coins were taken has to be able to see that, and to ask for them back,
            // without the message ever having been marked unlocked.
            // Recorded where the retry cannot trip over it: never in chargedStages, because a
            // retry that sees requestedStage <= chargedStages takes the duplicate path and answers
            // 200 without ever delivering the missing tier. The marker is what tells a refund that
            // this stage was charged and never arrived.
            // `delta` is what this stage took, not the total charged through it. Recording the
            // total made the automatic refund return the earlier, delivered stages' coins too.
            await recordUndeliveredStage({
              adminBridge,
              path: unlockDocPath,
              chatId,
              fields: { buyerUid: user.uid, sellerUid, messageId },
              stage: nextStage,
              coins: delta
            });
            return sendJson(res, 502, {
              error: 'MEDIA_DELIVERY_FAILED',
              message: 'تعذر تسليم المحتوى بعد الدفع. حاول الفتح مرة أخرى، لن تُخصم نقاط إضافية.',
              chargedStages: nextStage,
              chargedTotal: stageTarget(nextStage),
              priceCoins: lockedPriceCoins,
              ...(await activeLedger.getWalletSummary(user.uid, 5))
            });
          }
          chargedStages = nextStage;
          await adminBridge.setDocument({
            path: `private_chats/${chatId}/messages/${messageId}`,
            fields: { mediaUri: delivery.mediaUri, isUnlocked: isFinalStage, deliveredStage: chargedStages }
          });
          // The stage arrived, so nothing is owed for it any more - but only for it: a stage that
          // failed earlier and is still missing stays on the record.
          await settleUndeliveredStage({
            adminBridge,
            path: unlockDocPath,
            fields: {
              buyerUid: user.uid,
              sellerUid,
              messageId,
              lockedPriceCoins,
              chargedStages,
              chargedTotal: stageTarget(chargedStages),
              updatedAtMs: Date.now()
            },
            stage: nextStage,
            coins: delta
          });
          // The stage arrived, so the file reached a buyer: whatever the seller was told about a
          // previous failure is no longer true.
          await clearSellerDeliveryFailure({ adminBridge, chatId, messageId });
        }
        const summary = await activeLedger.getWalletSummary(user.uid, 5);
        return sendJson(res, 200, {
          ...summary,
          duplicate,
          stage: chargedStages,
          chargedStages,
          chargedTotal: stageTarget(chargedStages),
          priceCoins: lockedPriceCoins,
          unlocked: chargedStages >= PAID_MEDIA_STAGES,
          ...priceView(chargedStages)
        });
      }

      // Never charge for an object the seller already deleted.
      if (await paidMediaObjectExists({ adminBridge, fetchImpl, mediaUri, mediaStoragePath }) === false) {
        return sendJson(res, 410, {
          error: 'MEDIA_GONE',
          message: 'البائع حذف هذا المحتوى، لم يُخصم منك شيء.'
        });
      }
      if (await refuseRemovedContent()) return;
      const gate = await deliverabilityGate(mediaStoragePath, 0);
      if (!gate.ok) return sendJson(res, gate.status, gate.payload);
      const prefetched = gate.approved;
      const unlockResult = await activeLedger.sendGiftAtomic({
        senderUid: user.uid,
        recipientUid: sellerUid,
        giftId: `media_${messageId}`,
        giftName: 'فتح محتوى خاص',
        coinsCost: lockedPriceCoins,
        idempotencyKey: `unlock_${messageId}_${user.uid}`,
        streamId: null,
        allowMediaUnlock: true,
        mediaRecovery: { chatId, messageId, stage: 0 }
      });
      // Deliver the image only after the money moved. Paid uploads sit on a storage
      // prefix clients can never read, so the backend copies the object into the chat
      // path and hands the buyer a fresh download URL for the copy. The unlock is
      // idempotent per buyer, so a failed delivery can be retried without a double charge.
      let delivery;
      try {
        delivery = paidMediaDeliverer
          ? await paidMediaDeliverer({
              adminBridge,
              fetchImpl,
              mediaUri,
              mediaStoragePath,
              chatId,
              sellerUid,
              messageId,
              prefetched,
              mediaKind: protectedDoc.fields.mediaKind,
              hasRenditionTiers: hasVideoRenditionTiers({ tiers: protectedDoc.fields.mediaTierPaths, chatId, sellerUid, messageId })
            })
          : { mediaUri };
      } catch (deliveryError) {
        // This path has no stages: the whole price was charged in one entry. chargedStages is 0
        // because no stage model applies here, and chargedTotal is the coins that actually left
        // the buyer's balance, which is the number a refund has to be based on.
        await recordUndeliveredStage({
          adminBridge,
          path: unlockDocPath,
          chatId,
          fields: { buyerUid: user.uid, sellerUid, messageId, lockedPriceCoins },
          // Stage 0 is this path's name for "no stages": the whole price left in one entry.
          stage: 0,
          coins: lockedPriceCoins
        });
        return sendJson(res, 502, {
          error: 'MEDIA_DELIVERY_FAILED',
          message: 'تعذر تسليم المحتوى بعد الدفع. حاول الفتح مرة أخرى، لن تُخصم نقاط إضافية.',
          chargedStages: 0,
          chargedTotal: lockedPriceCoins,
          priceCoins: lockedPriceCoins,
          ...(await activeLedger.getWalletSummary(user.uid, 5))
        });
      }
      await adminBridge.setDocument({
        path: `private_chats/${chatId}/messages/${messageId}`,
        fields: { mediaUri: delivery.mediaUri, isUnlocked: true }
      });
      if (progress) {
        // A retry that delivered has nothing owed against it. No document is created here for a
        // purchase that never failed.
        await settleUndeliveredStage({
          adminBridge,
          path: unlockDocPath,
          stage: 0,
          coins: lockedPriceCoins
        });
      }
      // Delivered in one entry: the same clear. The record is per chat, and a chat is one seller and
      // one buyer, so this answers only for the buyer it just delivered to. Another buyer's record is
      // a different document under a different chat id, and this call cannot reach it.
      await clearSellerDeliveryFailure({ adminBridge, chatId, messageId });
      const summary = await activeLedger.getWalletSummary(user.uid, 5);
      return sendJson(res, 200, {
        ...summary,
        duplicate: Boolean(unlockResult.duplicate),
        priceCoins: lockedPriceCoins
      });
    })
  };
}

/**
 * Declared at the end of this file on purpose.
 *
 * The docs cite lines in this file by number - docs/legal/evidence-notes.md:56,60,63,
 * docs/FINDINGS_INDEX.md:51,166,177,196,249 and the frozen docs/AUDIT_2026-12-06.md:27 among them -
 * and an insert above them moves every one of those claims at once. A function declaration hoists,
 * so the route handlers can call it from anywhere in the module, and putting it below them keeps
 * every citation in the docs pointing where it did before this change.
 */
/**
 * A delivery arrived: the seller's record goes back to zero.
 *
 * The pair on the protected document is consecutive failures, not history, because the sentence it
 * drives is a claim about now - "a buyer could not be delivered this file" - and one delivery that
 * reached a buyer disproves it. Without this, a seller whose first attempt failed and whose retry
 * succeeded reads that sentence for ever about a file that is fine, and goes looking for a problem
 * that is fixed.
 *
 * The buyer's own record keeps the history of which stage is owed; this keeps the seller's question
 * answerable: is my file reaching buyers. `lastDeliveryFailureAtMs` stays as written - it is when
 * the last failure was, which remains true - and the sentence keys off the count.
 *
 * Read first, write only if it moved. The common case is a listing that has never failed, and in
 * Firestore a write costs six times a read, so a blind write on every successful stage would be the
 * expensive half of this feature.
 */
async function clearSellerDeliveryFailure({ adminBridge, chatId, messageId }) {
  if (!chatId || !messageId) return;
  const path = `private_chats/${chatId}/protected/${messageId}`;
  const doc = await adminBridge.getDocument({ path }).catch(() => null);
  if (!doc?.exists) return;
  const before = Number(doc.fields?.deliveryFailureCount);
  if (!(Number.isFinite(before) && before > 0)) return;
  await adminBridge.setDocument({ path, fields: { deliveryFailureCount: 0 } }).catch(() => {});
}

async function paidMediaRecoveryView({ adminBridge, chatId, messageId, buyerUid, charges }) {
  const scope = { adminBridge, chatId, messageId, buyerUid };
  if (charges.length > 0) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const [message, protectedDoc] = await Promise.all([
          adminBridge.getDocument({ path: `private_chats/${chatId}/messages/${messageId}` }),
          adminBridge.getDocument({ path: `private_chats/${chatId}/protected/${messageId}` })
        ]);
        const removed = [message, protectedDoc].some((doc) => doc?.exists &&
          (doc.fields?.mediaRemovedByModeration === true || doc.fields?.deleted === true));
        // Removed content keeps the legacy policy. For live content, determine exactly which
        // paid stages were not published, rather than relying on a best-effort mirror write.
        if (removed || (!message?.exists && !protectedDoc?.exists)) break;
        const deliveredStage = Number(message?.fields?.deliveredStage || 0);
        const recoveryTargetCoins = charges.reduce((sum, { stage, coins }) =>
          sum + ((stage === 0 ? message?.fields?.isUnlocked !== true : stage > deliveredStage) ? coins : 0), 0);
        return recoveryTargetCoins > 0
          ? { deliveryFailed: true, recoveryTargetCoins }
          : { deliveryFailed: false, undeliveredCoins: 0 };
      } catch {
        if (attempt === 1) return null;
      }
    }
  }
  // Historical charges do not have ledger recovery metadata. Do not change their refund rules.
  const deliveryFailed = await paidMediaDeliveryFailed(scope);
  const undeliveredCoins = await paidMediaUndeliveredCoins(scope);
  return deliveryFailed === null || (deliveryFailed && undeliveredCoins === null)
    ? null : { deliveryFailed, undeliveredCoins };
}
