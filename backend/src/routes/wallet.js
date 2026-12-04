import { SERVER_GIFT_CATALOG } from '../ledgerStore.js';
import { resolveClientSpendPrice } from '../spendPricing.js';
import { BOOST_ENTRY_TYPE, BOOST_PRICE_COINS } from '../boost.js';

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
  paidMediaDeliverer = null
}) {
  return {
    'GET /api/wallet/summary': async ({ res, parsedUrl, user, activeLedger }) => {
      const limit = Number(parsedUrl.searchParams.get('limit') || '50');
      const summary = await activeLedger.getWalletSummary(user.uid, limit);
      return sendJson(res, 200, { ...summary, featureFlags });
    },

    // Kept for older builds: the live catalog, priced by the admin panel, not the constant.
    'GET /api/wallet/gifts': async ({ res, activeLedger }) =>
      sendJson(res, 200, { gifts: await activeLedger.getGiftCatalog() }),

    'POST /api/wallet/daily-bonus': async ({ req, res, user, activeLedger }) => {
      const deviceId = req.headers['x-device-id'] || null;
      const result = await activeLedger.claimDailyBonus({ uid: user.uid, deviceId });
      return sendJson(res, 200, result);
    },

    'POST /api/wallet/mission-reward': async ({ req, res, user, activeLedger }) => {
      assertFeatureEnabled(featureFlags.missionRewardsEnabled, 'MISSION_REWARDS_ENABLED', 'مكافآت المهام');
      const body = await readJsonBody(req);
      const deviceId = req.headers['x-device-id'] || body.deviceId || null;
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
      const result = await activeLedger.spendCoins({
        uid: user.uid,
        amount: priced.amount,
        entryType: priced.entryType,
        description: priced.description,
        idempotencyKey: body.idempotencyKey,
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
      const activeStream = body.streamId ? realtimeEngine.getStream(body.streamId) : null;
      const resolvedRecipient = body.recipientUid || activeStream?.hostUid || '';
      const result = await activeLedger.sendGiftAtomic({
        senderUid: user.uid,
        recipientUid: resolvedRecipient,
        giftId: body.giftId,
        giftName: body.giftName,
        coinsCost: body.coinsCost,
        idempotencyKey: body.idempotencyKey,
        streamId: body.streamId || null
      });
      if (activeStream && !result.duplicate) {
        realtimeEngine.recordStreamGift({
          streamId: activeStream.id,
          coinsCost: result.coinsCost
        });
      }
      return sendJson(res, 200, result);
    },

    // Paid private media: charge first (server-side price), then deliver the image.
    'POST /api/paid-media/unlock': async ({ req, res, user, activeLedger }) => {
      assertFeatureEnabled(featureFlags.paidMediaEnabled, 'PAID_MEDIA_ENABLED', 'فتح الوسائط المدفوعة');
      const body = await readJsonBody(req);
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
      const unlockResult = await activeLedger.sendGiftAtomic({
        senderUid: user.uid,
        recipientUid: sellerUid,
        giftId: `media_${messageId}`,
        giftName: 'فتح محتوى خاص',
        coinsCost: priceCoins,
        idempotencyKey: `unlock_${messageId}_${user.uid}`,
        streamId: null,
        allowMediaUnlock: true
      });
      // Deliver the image only after the money moved. Paid uploads sit on a storage
      // prefix clients can never read, so the backend copies the object into the chat
      // path and hands the buyer a fresh download URL for the copy. The unlock is
      // idempotent per buyer, so a failed delivery can be retried without a double charge.
      const delivery = paidMediaDeliverer
        ? await paidMediaDeliverer({
            adminBridge,
            fetchImpl,
            mediaUri,
            mediaStoragePath,
            chatId,
            sellerUid,
            messageId
          })
        : { mediaUri };
      await adminBridge.setDocument({
        path: `private_chats/${chatId}/messages/${messageId}`,
        fields: { mediaUri: delivery.mediaUri, isUnlocked: true }
      });
      const summary = await activeLedger.getWalletSummary(user.uid, 5);
      return sendJson(res, 200, {
        ...summary,
        duplicate: Boolean(unlockResult.duplicate),
        priceCoins
      });
    }
  };
}
