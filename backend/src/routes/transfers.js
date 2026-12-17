/**
 * Value leaving an account or moving between two: the payout request, its cancellation, the
 * caller's payout list, the user-to-user coin transfer, and the two agent transfers.
 *
 * The wallet routes in wallet.js are the other half of the money surface and are not these:
 * those spend on a price list, these move coins to a named account or out of the platform. Every
 * route here is a money route, so the money guard in server.js (App Check in money mode, the
 * strict money limiter) runs before this dispatch, keyed on the path.
 */

import { CallEngineError } from '../callEngine.js';

export function createTransfersRoutes({ assertFeatureEnabled, featureFlags, readJsonBody, sendJson }) {
  const dispatch = async ({ activeLedger, method, parsedUrl, pathname, req, res, user }) => {
    if (method === 'POST' && pathname === '/api/payouts/request') {
      assertFeatureEnabled(featureFlags.payoutsEnabled, 'PAYOUTS_ENABLED', 'سحب الأرباح');
      const body = await readJsonBody(req);
      // The key identifies one attempt. Bounded and character-restricted at the edge: the memory
      // store compares it against every request on the account, and a key that reaches a log or a
      // header should not be able to carry anything but the alphabet it needs.
      let idempotencyKey = null;
      if (body.idempotencyKey !== undefined && body.idempotencyKey !== null && String(body.idempotencyKey).length > 0) {
        const raw = String(body.idempotencyKey);
        if (raw.length > 128 || !/^[A-Za-z0-9_-]+$/.test(raw)) {
          throw new CallEngineError('IDEMPOTENCY_KEY_INVALID', 'مفتاح الطلب غير صالح', 400);
        }
        idempotencyKey = raw;
      }
      // One route to this money per account. The coin transfer replaces the bank payout for an
      // account whose switch is on, and an account holding both would have two ways to the same
      // earnings. The check reads the ledger's own record of the switch; nothing the request
      // carries can open this door. An account the switch has not reached keeps this route, which
      // is why the close is per account and not a flag: the migration retires it, nothing else.
      if (await activeLedger.isCoinTransferEnabled({ uid: user.uid })) {
        throw new CallEngineError(
          'PAYOUT_MOVED_TO_COIN_TRANSFER',
          'سحب الأرباح لهذا الحساب صار عبر تحويل العملات داخل التطبيق. استخدم خيار تحويل العملات.',
          409
        );
      }
      // The request carries the amount and the route it asks for, and nothing about where the
      // money should go. The account is agreed with the owner outside the app (he collects it
      // himself), and the app holds no bank detail to send the money to: a body that names one
      // has it ignored here rather than stored, so the published promise that no bank details are
      // held is a property of this route and not of the client's good behaviour.
      const created = await activeLedger.createPayoutRequest({
        uid: user.uid,
        amountCoins: body.amountCoins,
        payoutMethod: body.payoutMethod || 'BANK_TRANSFER',
        idempotencyKey
      });
      // A resend of an attempt the server already recorded answers with that request - 200 and
      // `duplicate: true` - instead of a second request or a 409 for one that is in review. The
      // first answer stays 201, and a caller that sends no key gets the old behaviour unchanged.
      return sendJson(res, created.duplicate ? 200 : 201, created);
    }

    if (method === 'POST' && pathname === '/api/coin-transfer') {
      const body = await readJsonBody(req);
      // The key is what makes a retried request answer with the first transfer instead of moving
      // the coins twice. Same alphabet and bound as the payout key, for the same reason.
      const rawKey = String(req.headers['idempotency-key'] || body.idempotencyKey || '').trim();
      if (!rawKey || rawKey.length > 128 || !/^[A-Za-z0-9_-]+$/.test(rawKey)) {
        throw new CallEngineError('IDEMPOTENCY_KEY_INVALID', 'مفتاح التحويل مطلوب وغير صالح', 400);
      }
      const sent = await activeLedger.createCoinTransfer({
        uid: user.uid,
        coins: body.coins,
        // The rate the app displayed. The ledger compares it with the rate in force and refuses a
        // mismatch, so nobody accepts terms the server will not honour.
        clientRateCoinsPerUsd: body.rateCoinsPerUsd,
        idempotencyKey: rawKey
      });
      return sendJson(res, sent.duplicate ? 200 : 201, sent);
    }

    // An agent passing coins to another account. Not a sale: no price is read here and nothing is
    // offered for one. The account is read from the ledger - a normal user is refused with its own
    // code, because a user's coins stay inside their own account.
    if (method === 'POST' && pathname === '/api/agent/transfer') {
      assertFeatureEnabled(featureFlags.agentRewardsEnabled, 'AGENT_REWARDS_ENABLED', 'تحويل الوكلاء');
      const body = await readJsonBody(req);
      const rawKey = String(req.headers['idempotency-key'] || body.idempotencyKey || '').trim();
      if (!rawKey || rawKey.length > 128 || !/^[A-Za-z0-9_-]+$/.test(rawKey)) {
        throw new CallEngineError('IDEMPOTENCY_KEY_INVALID', 'مفتاح التحويل مطلوب وغير صالح', 400);
      }
      const sent = await activeLedger.transferAgentCoins({
        uid: user.uid,
        recipientUid: body.recipientUid,
        coins: body.coins,
        note: body.note,
        idempotencyKey: rawKey
      });
      return sendJson(res, sent.duplicate ? 200 : 201, sent);
    }

    // An agent passing on a gift the platform gave it. Same account rule as the coins above.
    if (method === 'POST' && pathname === '/api/agent/gift-transfer') {
      assertFeatureEnabled(featureFlags.agentRewardsEnabled, 'AGENT_REWARDS_ENABLED', 'تحويل الوكلاء');
      const body = await readJsonBody(req);
      const rawKey = String(req.headers['idempotency-key'] || body.idempotencyKey || '').trim();
      if (!rawKey || rawKey.length > 128 || !/^[A-Za-z0-9_-]+$/.test(rawKey)) {
        throw new CallEngineError('IDEMPOTENCY_KEY_INVALID', 'مفتاح التحويل مطلوب وغير صالح', 400);
      }
      const sent = await activeLedger.transferAgentGift({
        uid: user.uid,
        grantId: body.grantId,
        recipientUid: body.recipientUid,
        idempotencyKey: rawKey
      });
      return sendJson(res, sent.duplicate ? 200 : 201, sent);
    }

    if (method === 'POST' && pathname === '/api/payouts/cancel') {
      assertFeatureEnabled(featureFlags.payoutsEnabled, 'PAYOUTS_ENABLED', 'سحب الأرباح');
      const body = await readJsonBody(req);
      if (!body.requestId) {
        throw new CallEngineError('MISSING_REQUEST_ID', 'معرّف طلب السحب مطلوب', 400);
      }
      // The host's own escape hatch. Only their own request, and only while it is still waiting or
      // approved but unpaid; the ledger restores the reservation it holds.
      const cancelled = await activeLedger.cancelPayoutRequest({ uid: user.uid, requestId: String(body.requestId) });
      return sendJson(res, 200, cancelled);
    }

    if (method === 'GET' && pathname === '/api/payouts') {
      assertFeatureEnabled(featureFlags.payoutsEnabled, 'PAYOUTS_ENABLED', 'سحب الأرباح');
      const status = parsedUrl.searchParams.get('status') || null;
      const items = await activeLedger.listPayoutRequests({ uid: user.uid, isAdmin: false, status });
      return sendJson(res, 200, { payouts: items });
    }

    // Nothing in this module matched: the caller answers 404 as it did when these
    // routes were the tail of a block in server.js.
    return false;
  };

  // The router. `!== false` rather than a truthiness test, because a handler that falls
  // through without returning answers undefined and that request was still handled.
  return async (ctx) => (await dispatch(ctx)) !== false;
}
