/**
 * The two provider webhooks: LiveKit's room events and Google Play's real-time developer
 * notifications.
 *
 * Both run before authentication, because the caller is LiveKit or Google and not a user, and each
 * proves itself instead of carrying a user's token. The refusals stay in the handlers exactly as
 * they were: the LiveKit route answers 503 when no secret is configured rather than trusting a
 * NODE_ENV string, and 401 when the signed JWT does not verify; the RTDN route resolves its own
 * auth mode from the environment.
 *
 * They sit between the public copy route and the auth gate in the chain, which is the position
 * they held in server.js.
 */

import { publishCapBreach, publishCapFor } from '../livekitCost.js';
import { verifyLivekitWebhook } from '../livekitJwt.js';
import { verifyGooglePlaySubscription } from '../playBillingVerifier.js';
import { RTDN_AUTH_MODES, bearerToken, resolveRtdnAuthMode } from '../pubsubOidc.js';
import { applyRtdnSubscriptionStart } from '../subscriptionRtdn.js';

export function createWebhooksRoutes({ apiSecret, callEngine, callReliabilityConfig, callTelemetry, env, fetchImpl, getCallStoreAndHydrate, getLedger, livekitCost = null, metrics = null, parseBoolFlag, persistCallMutation, playBillingSubscriptionVerifier, pubsubOidc, readJsonBody, readRawBody, realtimeEngine, secretsMatch, sendJson, syncEntitlementClaims }) {
  /**
   * Which kind of room this is, for the publish cap. A call is the one the engine is tracking by
   * room name; a broadcast and a random-chat pair are tracked by their own engines. An unknown
   * room has no cap to compare against, so it is not counted.
   */
  const roomKind = (name) => {
    for (const stream of realtimeEngine?.streams?.values?.() || []) {
      if (stream?.roomName === name) return 'stream';
    }
    for (const match of realtimeEngine?.activeMatches?.values?.() || []) {
      if (match?.roomName === name) return 'match';
    }
    return null;
  };
  const dispatch = async ({ method, pathname, req, res }) => {
    // LiveKit Server Webhook handler (no user bearer token; uses LiveKit signed Authorization JWT)
    if (method === 'POST' && pathname === '/api/webhooks/livekit') {
      const rawBody = await readRawBody(req);
      const authJwt = String(req.headers['authorization'] || '').replace(/^Bearer\s+/i, '').trim();
      if (apiSecret) {
        try {
          verifyLivekitWebhook(authJwt, apiSecret, rawBody, Math.floor(Date.now() / 1000), env?.LIVEKIT_API_KEY);
        } catch {
          return sendJson(res, 401, { error: 'UNAUTHORIZED_WEBHOOK', message: 'Invalid LiveKit webhook signature' });
        }
      } else {
        // No secret means no way to tell a LiveKit event from anyone's POST, and this route ends
        // broadcasts and evicts viewers on request: it is refused in every environment, not only
        // where NODE_ENV happens to say production. A NODE_ENV string comparison is not a guard -
        // the RTDN route above was tightened for the same reason.
        return sendJson(res, 503, { error: 'WEBHOOK_NOT_CONFIGURED', message: 'LiveKit webhook secret is not configured' });
      }
      let body;
      try {
        body = rawBody ? JSON.parse(rawBody) : {};
      } catch {
        return sendJson(res, 400, { error: 'INVALID_JSON', message: 'Invalid JSON' });
      }
      const eventName = body?.event;
      const roomName = body?.room?.name;
      const participantIdentity = body?.participant?.identity || null;
      if (roomName) {
        await getCallStoreAndHydrate();
        const matchingCall = Array.from(callEngine.calls.values()).find((c) => c.roomName === roomName);
        if (matchingCall && eventName === 'room_finished') {
          const ended = await callEngine.endCall({
            callId: matchingCall.callId,
            actorId: 'livekit_webhook',
            reason: 'WEBHOOK_ROOM_FINISHED',
            systemOverride: true
          });
          await persistCallMutation({ calls: [ended.call] });
          callTelemetry.finishCall(matchingCall.callId, {
            status: ended.call?.status,
            reason: 'ROOM_DISCONNECT',
            endedAtMs: ended.call?.endedAt
          });
        } else if (matchingCall && (eventName === 'participant_joined' || eventName === 'participant_left')) {
          // The provider's own event time, not the time we processed it: this is the moment the
          // server has evidence a participant was in the room.
          const eventAtMs = Date.parse(body?.createdAt || '');
          callEngine.noteServerObservation({
            callId: matchingCall.callId,
            uid: participantIdentity,
            atMs: Number.isFinite(eventAtMs) ? eventAtMs : null,
            source: `livekit_webhook:${eventName}`
          });
        }
        if (matchingCall && eventName === 'participant_left') {
          if (callReliabilityConfig.flags.graceHangup) {
            // A full reconnection makes the client leave and come back, so a leave alone is
            // not proof the call is over. Record it; the sweeper ends it after the grace.
            const marked = callEngine.markPendingPeerLeave({ callId: matchingCall.callId });
            if (marked) await persistCallMutation({ calls: [marked] });
          } else {
            const ended = await callEngine.endCall({
              callId: matchingCall.callId,
              actorId: 'livekit_webhook',
              reason: 'WEBHOOK_PARTICIPANT_LEFT',
              systemOverride: true
            });
            await persistCallMutation({ calls: [ended.call] });
            callTelemetry.finishCall(matchingCall.callId, {
              status: ended.call?.status,
              reason: 'PEER_LEFT',
              endedAtMs: ended.call?.endedAt
            });
          }
        } else if (matchingCall && eventName === 'participant_joined' && callReliabilityConfig.flags.graceHangup) {
          const cleared = callEngine.clearPendingPeerLeave({ callId: matchingCall.callId });
          if (cleared) await persistCallMutation({ calls: [cleared] });
        }
        // What a client actually published, as the provider measured it. A publish cap the server
        // issued is only worth something if a publication above it is visible somewhere, and this
        // is the one place that sees the real width and height: the SFU cannot refuse a resolution
        // (see livekitCost.js), so the server counts the breach instead of assuming compliance.
        if (eventName === 'track_published' && body?.track) {
          const kind = matchingCall ? 'call' : roomKind(roomName);
          const cap = kind ? publishCapFor(kind, livekitCost) : null;
          const breach = publishCapBreach(cap, body.track);
          if (breach) {
            metrics?.inc?.('livekit_publish_cap_exceeded_total', { kind });
            console.warn(
              `[ayer-calls-backend] livekit publish above the ${kind} cap: `
              + `${breach.width}x${breach.height} published against a ${cap.maxWidth}x${cap.maxHeight} cap`
            );
          }
        }
        await realtimeEngine.handleLiveKitWebhook({ eventName, roomName, participantIdentity });
      }
      return sendJson(res, 200, { received: true });
    }

    // Google Play Real-Time Developer Notifications (RTDN) Webhook
    if (method === 'POST' && pathname === '/api/billing/webhook/play-rtdn') {
      const secret = env.PLAY_RTDN_SECRET;
      const rtdnAuthMode = resolveRtdnAuthMode(env);
      if (rtdnAuthMode === RTDN_AUTH_MODES.SECRET) {
        if (env.NODE_ENV === 'production' && !secret) {
          return sendJson(res, 503, { error: 'RTDN_NOT_CONFIGURED', message: 'رمز أمان RTDN غير مهيأ على خادم الإنتاج' });
        }
        // No secret configured: accepting an unsigned RTDN is now an explicit choice. The old
        // gate was `NODE_ENV !== 'production'`, which is a string comparison, not a guard, on a
        // route that voids purchases and creates debt. Default off, so a deployment that forgot
        // the secret refuses the notification instead of acting on it.
        if (!secret) {
          if (!parseBoolFlag(env.ALLOW_UNAUTHENTICATED_RTDN, false)) {
            return sendJson(res, 503, { error: 'RTDN_NOT_CONFIGURED', message: 'رمز أمان RTDN غير مهيأ على الخادم' });
          }
        } else if (!secretsMatch(req.headers['x-rtdn-secret'], secret)) {
          // Header only: a secret in the query string lands in proxy logs, browser history and
          // referrers, so the query fallback is gone.
          return sendJson(res, 401, { error: 'UNAUTHORIZED_RTDN', message: 'رمز أمان RTDN غير صالح' });
        }
      } else {
        // Pub/Sub push cannot send x-rtdn-secret; it sends a Google-signed OIDC token instead.
        const oidc = await pubsubOidc.verify(bearerToken(req.headers.authorization));
        const secretOk = rtdnAuthMode === RTDN_AUTH_MODES.EITHER && Boolean(secret) && secretsMatch(req.headers['x-rtdn-secret'], secret);
        if (!oidc.ok && !secretOk) {
          return sendJson(res, 401, { error: 'UNAUTHORIZED_RTDN', message: 'RTDN authentication failed' });
        }
      }
      const body = await readJsonBody(req);
      let rtdnData = body;
      if (body?.message?.data) {
        try {
          const raw = Buffer.from(body.message.data, 'base64').toString('utf8');
          rtdnData = JSON.parse(raw);
        } catch {
          // keep as-is
        }
      }
      const activeLedger = await getLedger();
      let targetPurchaseToken = null;
      let voidReason = null;

      if (rtdnData.voidedPurchaseNotification?.purchaseToken) {
        targetPurchaseToken = rtdnData.voidedPurchaseNotification.purchaseToken;
        voidReason = `RTDN_VOIDED_REFUND_TYPE_${rtdnData.voidedPurchaseNotification.refundType || 1}`;
      } else if (rtdnData.oneTimeProductNotification) {
        const { notificationType, purchaseToken } = rtdnData.oneTimeProductNotification;
        // notificationType: 2 = ONE_TIME_PRODUCT_CANCELED, 12 = ONE_TIME_PRODUCT_REVOKED
        if ((notificationType === 2 || notificationType === 12) && purchaseToken) {
          targetPurchaseToken = purchaseToken;
          voidReason = notificationType === 2 ? 'RTDN_ONE_TIME_PRODUCT_CANCELED' : 'RTDN_ONE_TIME_PRODUCT_REVOKED';
        }
      }

      // Subscriptions: revoked (12) is a refund and takes the period's coins back; expired (13),
      // on hold (5) and paused (10) end access without taking coins (they were used in good
      // faith while the subscription was paid). Cancelled (3) keeps access until expiry.
      const subNote = rtdnData.subscriptionNotification;
      if (subNote?.purchaseToken) {
        const t = Number(subNote.notificationType);
        const ends = { 12: ['RTDN_SUBSCRIPTION_REVOKED', true], 13: ['RTDN_SUBSCRIPTION_EXPIRED', false], 5: ['RTDN_SUBSCRIPTION_ON_HOLD', false], 10: ['RTDN_SUBSCRIPTION_PAUSED', false] };
        if (ends[t]) {
          try {
            const out = await activeLedger.voidSubscription({ purchaseToken: subNote.purchaseToken, reason: ends[t][0], clawback: ends[t][1] });
            if (out?.uid) await syncEntitlementClaims(out.uid, { subscription: out.subscription });
            return sendJson(res, 200, { ok: true, subscriptionVoided: out });
          } catch (err) {
            if (err?.code === 'SUBSCRIPTION_NOT_FOUND') return sendJson(res, 200, { ok: true, ignored: true, reason: 'SUBSCRIPTION_NOT_GRANTED' });
            throw err;
          }
        }
        // A purchase that Play says is paid for, and every renewal after it, arrive here and
        // not from the app: a renewal happens while the app is closed, and a purchase can
        // outlive the app being killed at the payment sheet. Both grant the period through the
        // same idempotent call the app path uses, then acknowledge it to Google.
        const starts = { 4: 'RTDN_SUBSCRIPTION_PURCHASED', 2: 'RTDN_SUBSCRIPTION_RENEWED' };
        if (starts[t]) {
          const started = await applyRtdnSubscriptionStart({
            activeLedger,
            env,
            fetchImpl,
            packageName: env.ANDROID_PACKAGE_NAME || 'com.aistudio.ayer.live',
            purchaseToken: subNote.purchaseToken,
            subscriptionId: subNote.subscriptionId || null,
            syncClaims: syncEntitlementClaims,
            verify: (args) => verifyGooglePlaySubscription({ ...args, customVerifier: playBillingSubscriptionVerifier })
          });
          return sendJson(res, 200, { ok: true, ...started });
        }
        return sendJson(res, 200, { ok: true, received: true });
      }

      if (targetPurchaseToken) {
        try {
          const clawback = await activeLedger.processVoidedPurchase({
            purchaseToken: targetPurchaseToken,
            reason: voidReason
          });
          return sendJson(res, 200, { ok: true, clawback });
        } catch (err) {
          if (err?.code === 'IAP_NOT_FOUND') {
            // A voided purchase may be a subscription order rather than a coin pack.
            try {
              const out = await activeLedger.voidSubscription({ purchaseToken: targetPurchaseToken, reason: voidReason, clawback: true });
            if (out?.uid) await syncEntitlementClaims(out.uid, { subscription: out.subscription });
              return sendJson(res, 200, { ok: true, subscriptionVoided: out });
            } catch (subErr) {
              if (subErr?.code !== 'SUBSCRIPTION_NOT_FOUND') throw subErr;
            }
            return sendJson(res, 200, { ok: true, ignored: true, reason: 'PURCHASE_NOT_CREDITED' });
          }
          throw err;
        }
      }
      return sendJson(res, 200, { ok: true, received: true });
    }

    // Nothing in this module matched: the caller answers 404 as it did when these
    // routes were the tail of a block in server.js.
    return false;
  };

  // The router. `!== false` rather than a truthiness test, because a handler that falls
  // through without returning answers undefined and that request was still handled.
  return async (ctx) => (await dispatch(ctx)) !== false;
}
