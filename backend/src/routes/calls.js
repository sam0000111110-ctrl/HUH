/**
 * The 1-on-1 call lifecycle, and the two chat-media routes that sit inside it in the chain.
 *
 * Chat media is here because of where it sits in the source: /api/chat/media-url and
 * /api/chat/media-verify are registered between the call routes' first half (prewarm, initiate,
 * ring-ack, telemetry, accept, reject, connection-state, heartbeat) and their second
 * (reconnect-token, end). Moving the call routes into one module and leaving chat media behind
 * would have reordered the chain, and registering this module twice would have been worse than one
 * file holding two things. If chat media ever earns its own module, that is a change that reorders
 * the chain and has to be argued on its own.
 *
 * The first statement is not a route: it hydrates the call store for anything under /api/calls/,
 * which is why it stayed in front of the call routes rather than moving into each of them.
 */

import { CLIENT_END_STATUSES, CallEngineError } from '../callEngine.js';
import { CHAT_MEDIA_TTL_SECONDS, resolveChatMediaUrl, resolveChatMembership } from '../chatMediaAccess.js';
import { CHAT_MEDIA_REFUSAL_MESSAGES, verifyChatMediaUpload } from '../chatMediaClearance.js';
import { loadImageEncoder } from '../imagePipeline.js';
import { derivativeObjectPath, deriveImageDerivatives, storageObjectExists } from '../mediaDerivatives.js';
import { paidTierObjectPath, resolvePaidMediaObject } from '../paidMediaDelivery.js';
import { chatScopedMediaPath } from '../signedMediaUrl.js';

export function createCallsRoutes({ adminBridge, apiKey, apiSecret, assertFeatureEnabled, billingScheduler, callEngine, callPrewarm, callStateSweeper, callTelemetry, featureFlags, fetchImpl, getCallStoreAndHydrate, livekitUrl, logger, metrics, modService, persistCallMutation, persistedCallIds, push, readJsonBody, ringRetry, sendJson }) {
  const dispatch = async ({ activeLedger, method, pathname, req, res, user }) => {
    if (pathname.startsWith('/api/calls/')) {
      await getCallStoreAndHydrate();
    }

    if (method === 'POST' && pathname === '/api/calls/prewarm') {
      if (!callPrewarm.enabled) {
        return sendJson(res, 200, { enabled: false });
      }
      if (!apiKey || !apiSecret) {
        return sendJson(res, 503, { error: 'LIVEKIT_NOT_CONFIGURED', message: 'خادم المكالمات غير مهيأ' });
      }
      const body = await readJsonBody(req).catch(() => ({}));
      const callId = String(body?.callId || '').trim();
      const call = callId ? callEngine.calls.get(callId) : null;
      if (!call) {
        return sendJson(res, 404, { error: 'CALL_NOT_FOUND', message: 'المكالمة غير موجودة' });
      }
      if (String(user.uid) !== call.callerId && String(user.uid) !== call.calleeId) {
        return sendJson(res, 403, { error: 'FORBIDDEN_PARTICIPANT', message: 'مشارك غير مصرح له' });
      }
      const entry = callPrewarm.issue({
        uid: user.uid,
        callId,
        roomName: call.roomName,
        apiKey,
        apiSecret,
        livekitUrl
      });
      return sendJson(res, 200, {
        enabled: true,
        token: entry?.token || null,
        livekitUrl: entry?.livekitUrl || null,
        expiresAtMs: entry?.expiresAtMs || null
      });
    }

    if (method === 'POST' && pathname === '/api/calls/initiate') {
      const body = await readJsonBody(req);
      await activeLedger.assertUserCanOperate(user.uid, { requireAgeVerified: true });
      const calleeUid = String(body.calleeId || '').trim();
      if (!calleeUid) {
        throw new CallEngineError('MISSING_CALLEE', 'معرّف المتصل به مطلوب', 400);
      }
      // Matchmaking and streams already honour blocks; direct calls did not, so a
      // blocked person could still ring the person who blocked them. One message
      // for both directions so neither side learns who blocked whom.
      const [myBlocks, theirBlocks] = await Promise.all([
        activeLedger.getBlockedUsers(user.uid),
        activeLedger.getBlockedUsers(calleeUid)
      ]);
      if (myBlocks.includes(calleeUid) || theirBlocks.includes(user.uid)) {
        throw new CallEngineError('CALL_BLOCKED', 'لا يمكن إتمام هذه المكالمة', 403);
      }
      const result = callEngine.initiateCall({
        callerId: user.uid, // strictly derived from verified auth token
        // The callee's incoming-call screen and the push both render this name, so it comes from
        // the caller's own record and never from the request body: no rule can police a push.
        callerName: user.name || user.displayName || user.uid,
        calleeId: calleeUid,
        calleeName: body.calleeName || body.calleeId,
        callType: body.callType || 'AUDIO'
      });
      if (result.duplicate) {
        // A repeat of an initiate that landed is the call that is already ringing, and a 200 here
        // is a promise about the callee: the call exists and it is ringing, so the repeat finishes
        // what the first request may not have. The row is an upsert on callId; the telemetry record
        // is a separate fact and gets its own guard - a request that died between the two writes
        // leaves a row with no record, and one guard over both would skip the record on every repeat
        // after it. `startCall` replaces the whole record, so it runs only where none exists. The
        // collapse key collapses a first push that is still undelivered; once it has landed, the
        // second push is a second message. Not on a repeat: charge, prewarm, ring retry.
        const repeatCallId = String(result.call.callId);
        if (!persistedCallIds.has(repeatCallId)) await persistCallMutation({ calls: [result.call] });
        if (!callTelemetry.hasRecord(repeatCallId)) {
          callTelemetry.startCall({
            callId: result.call.callId,
            callerId: result.call.callerId,
            calleeId: result.call.calleeId,
            callType: result.call.callType
          });
        }
        await push.notifyIncomingCall({ call: result.call }).catch(() => {});
        // A no-op when the first request already marked it: markEvent refuses to overwrite a
        // timeline entry, so a repeat cannot restamp the ring.
        callTelemetry.markEvent(result.call.callId, 'ring_sent');
        return sendJson(res, 200, result);
      }
      await persistCallMutation({ calls: [result.call] });
      // Best effort: a failed notification must never fail the call itself.
      await push.notifyIncomingCall({ call: result.call }).catch(() => {});
      // The caller's pre-warmed token has done its job once the call exists.
      callPrewarm.consume(user.uid);
      ringRetry.start(result.call.callId);
      callTelemetry.startCall({
        callId: result.call.callId,
        callerId: result.call.callerId,
        calleeId: result.call.calleeId,
        callType: result.call.callType
      });
      callTelemetry.markEvent(result.call.callId, 'ring_sent');
      return sendJson(res, 201, result);
    }

    const ringAckMatch = pathname.match(/^\/api\/calls\/([^/]+)\/ring-ack$/);
    if (method === 'POST' && ringAckMatch) {
      const callId = ringAckMatch[1];
      const acked = callEngine.ackRing({ callId, actorId: user.uid });
      ringRetry.stop(callId);
      callTelemetry.markEvent(callId, 'ring_acked');
      if (acked) await persistCallMutation({ calls: [acked] });
      return sendJson(res, 200, { acked: Boolean(acked), callId });
    }

    const telemetryMatch = pathname.match(/^\/api\/calls\/([^/]+)\/telemetry$/);
    if (method === 'POST' && telemetryMatch) {
      const callId = telemetryMatch[1];
      const body = await readJsonBody(req);
      if (!callTelemetry.enabled) {
        // The flag is off: accept and drop, so an app that was updated first never errors.
        return sendJson(res, 200, { accepted: false, enabled: false, callId });
      }
      const call = callEngine.calls.get(callId);
      if (!call) {
        throw new CallEngineError('CALL_NOT_FOUND', 'المكالمة غير موجودة', 404);
      }
      if (String(user.uid) !== call.callerId && String(user.uid) !== call.calleeId) {
        throw new CallEngineError('FORBIDDEN_PARTICIPANT', 'مشارك غير مصرح له', 403);
      }
      const samples = Array.isArray(body.samples) ? body.samples.slice(0, 60) : [];
      let last = null;
      for (const sample of samples) {
        last = callTelemetry.addSample(callId, sample) || last;
      }
      for (const event of Array.isArray(body.events) ? body.events.slice(0, 8) : []) {
        const name = typeof event === 'string' ? event : event?.name;
        const atMs = typeof event === 'object' && event ? event.atMs : undefined;
        callTelemetry.markEvent(callId, name, atMs);
      }
      return sendJson(res, 200, {
        accepted: true,
        enabled: true,
        callId,
        snapshot: callTelemetry.snapshot(callId),
        quality: last
      });
    }

    const acceptMatch = pathname.match(/^\/api\/calls\/([^/]+)\/accept$/);
    if (method === 'POST' && acceptMatch) {
      const result = callEngine.acceptCall({
        callId: acceptMatch[1],
        calleeId: user.uid
      });
      await persistCallMutation({ calls: [result.call] });
      callTelemetry.markEvent(acceptMatch[1], 'accepted');
      billingScheduler.sync();
      return sendJson(res, 200, result);
    }

    const rejectMatch = pathname.match(/^\/api\/calls\/([^/]+)\/reject$/);
    if (method === 'POST' && rejectMatch) {
      const body = await readJsonBody(req);
      ringRetry.stop(rejectMatch[1]);
      const result = await callEngine.rejectCall({
        callId: rejectMatch[1],
        actorId: user.uid,
        reason: body.reason || 'DECLINED'
      });
      await persistCallMutation({ calls: [result.call] });
      callTelemetry.finishCall(rejectMatch[1], {
        status: result.call?.status,
        reason: result.call?.failureReason || 'CALLEE_DECLINED',
        endedAtMs: result.call?.endedAt
      });
      await push.notifyCallEnded({ call: result.call, actorId: user.uid, reason: body.reason || 'DECLINED' }).catch(() => {});
      return sendJson(res, 200, result);
    }

    const connMatch = pathname.match(/^\/api\/calls\/([^/]+)\/connection-state$/);
    if (method === 'POST' && connMatch) {
      const body = await readJsonBody(req);
      const result = callEngine.reportConnectionState({
        callId: connMatch[1],
        actorId: user.uid,
        state: body.state
      });
      await persistCallMutation({ calls: [result] });
      if (String(body.state || '').toUpperCase() === 'CONNECTED') {
        callTelemetry.markEvent(connMatch[1], 'joined');
      }
      return sendJson(res, 200, { call: result });
    }

    const heartbeatMatch = pathname.match(/^\/api\/calls\/([^/]+)\/heartbeat$/);
    if (method === 'POST' && heartbeatMatch) {
      const callId = heartbeatMatch[1];
      const call = callEngine.calls.get(callId);
      if (!call) {
        throw new CallEngineError('CALL_NOT_FOUND', 'المكالمة غير موجودة', 404);
      }
      if (String(user.uid) !== call.callerId && String(user.uid) !== call.calleeId) {
        throw new CallEngineError('FORBIDDEN_PARTICIPANT', 'مشارك غير مصرح له', 403);
      }
      // The heartbeat is the server's own evidence that this participant is still there: the
      // route is authenticated and the uid is checked against the call above. Recording it here
      // is what lets a reconnect be billed up to the last thing the server saw instead of up to
      // whatever the client claims.
      callEngine.noteServerObservation({ callId, uid: user.uid, source: 'heartbeat' });
      callStateSweeper.heartbeat(callId, {
        uid: user.uid,
        lastFailure: req.headers['x-huh-heartbeat-last-failure'],
        failures: req.headers['x-huh-heartbeat-failures']
      });
      return sendJson(res, 200, { ok: true, callId });
    }

    // Chat media. The message document keeps the object path; the bytes come straight from
    // Storage through a short-lived URL minted here, after the same membership check the
    // storage rules make. A download URL in the document was a bearer token that outlived
    // the chat and could not be taken back.
    if (method === 'POST' && pathname === '/api/chat/media-url') {
      const body = await readJsonBody(req);
      // A variant is only ever asked for with the image pipeline on. Off, this is the call it has
      // always been: the original object, signed, whatever the body carried.
      const variant = featureFlags.imagePipelineEnabled ? String(body.variant || '') : '';
      const resolved = await resolveChatMediaUrl({
        adminBridge,
        uid: user.uid,
        chatId: body.chatId,
        messageId: body.messageId,
        ttlSeconds: CHAT_MEDIA_TTL_SECONDS,
        variant,
        // Asked only when a derivative was named: the metadata read is one round trip and a
        // request for the original must not pay for it.
        objectExists: variant
          ? (path) => storageObjectExists({
            adminBridge,
            fetchImpl,
            bucket: typeof adminBridge.getStorageBucket === 'function' ? adminBridge.getStorageBucket() : '',
            objectPath: path
          })
          : null,
        // The block relationship is the app's own, read from the ledger the block routes write.
        isBlocked: (a, b) => activeLedger.hasBlockBetween({ a, b })
      });
      if (!resolved.ok) {
        // Loud on purpose: every refusal here is either an attack or a broken client, and
        // neither is diagnosable from a bare status code.
        logger.warn('chat_media_url_refused', {
          uid: String(user.uid),
          chatId: String(body.chatId || '').slice(0, 128),
          messageId: String(body.messageId || '').slice(0, 128),
          code: resolved.code,
          detail: resolved.detail || null
        });
        return sendJson(res, resolved.status, { error: resolved.code });
      }
      return sendJson(res, 200, {
        url: resolved.url,
        expiresAt: new Date(resolved.expiresAtMs).toISOString(),
        expiresInSeconds: resolved.ttlSeconds,
        // Present only when the derivative that was asked for is the one being handed back. Absent
        // means this is the original - either the variant was never asked for or no derivative was
        // ever made - so a client can fall back without reading a status code.
        ...(resolved.variant ? { variant: resolved.variant } : {})
      });
    }

    // After an upload finishes, the client asks for the derivatives: one thumbnail the bubble and a
    // list can afford, and one re-encoded full image smaller than the file it uploaded. Off by
    // default, and off is exactly the behaviour that existed before this route did - it answers
    // 503 and no object is read or written.
    if (method === 'POST' && pathname === '/api/chat/media-finalize') {
      assertFeatureEnabled(featureFlags.imagePipelineEnabled, 'IMAGE_PIPELINE_ENABLED', 'معالجة الصور');
      const body = await readJsonBody(req);
      const chatId = String(body.chatId || '').trim();
      const messageId = String(body.messageId || '').trim();
      const scope = String(body.kind || 'chat').trim().toLowerCase();
      if (!chatId || !messageId || chatId.includes('/') || messageId.includes('/')) {
        return sendJson(res, 400, { error: 'INVALID_REQUEST', message: 'معرّف المحادثة والرسالة مطلوبان' });
      }
      if (scope !== 'chat' && scope !== 'paid') {
        return sendJson(res, 400, { error: 'INVALID_REQUEST', message: 'نوع المحتوى غير معروف' });
      }
      // Null when this build cannot decode pixels - a platform with no prebuilt binary for the
      // optional dependency. Counted and answered, never thrown: the original is untouched and the
      // client keeps using it.
      const encoder = await loadImageEncoder();
      const countDerivative = (labels) => {
        if (metrics && typeof metrics.inc === 'function') metrics.inc('media_derivatives_total', labels);
      };
      if (!encoder) {
        countDerivative({ outcome: 'encoder_unavailable' });
        logger.warn('chat_media_finalize_unavailable', { chatId, messageId, scope });
        return sendJson(res, 503, { error: 'IMAGE_PIPELINE_UNAVAILABLE' });
      }
      const bucket = typeof adminBridge.getStorageBucket === 'function' ? adminBridge.getStorageBucket() : '';
      const documentPath = scope === 'paid'
        ? `private_chats/${chatId}/protected/${messageId}`
        : `private_chats/${chatId}/messages/${messageId}`;

      // Which object this message may have derivatives of, and whether the caller may ask.
      let objectPath;
      if (scope === 'paid') {
        // The seller's own priced upload, exactly as /api/chat/media-verify reads it: the object's
        // path comes from the protected document, so a caller cannot point this at someone else's
        // file, and only the seller of this chat may ask for its thumbnail.
        const protectedRes = await adminBridge.getDocument({ path: documentPath });
        if (!protectedRes || !protectedRes.exists) {
          return sendJson(res, 404, { error: 'MEDIA_NOT_FOUND', message: 'المحتوى المدفوع غير موجود' });
        }
        const protectedFields = protectedRes.fields || {};
        const sellerUid = String(protectedFields.senderId || '');
        const expectedChatId = [String(user.uid), String(protectedFields.recipientId || '')].sort().join('_');
        if (!sellerUid || sellerUid !== String(user.uid) || chatId !== expectedChatId) {
          return sendJson(res, 403, { error: 'NOT_THE_SELLER', message: 'هذا المحتوى ليس لك' });
        }
        if (protectedFields.mediaRemovedByModeration === true) {
          return sendJson(res, 410, { error: 'CHAT_MEDIA_REMOVED' });
        }
        const paidObject = resolvePaidMediaObject({
          mediaUri: protectedFields.mediaUri,
          mediaStoragePath: protectedFields.mediaStoragePath
        });
        if (!paidObject || !paidTierObjectPath({ chatId, senderUid: sellerUid, messageId, objectPath: paidObject.objectPath })) {
          return sendJson(res, 400, { error: 'CHAT_MEDIA_INVALID_PATH' });
        }
        objectPath = paidObject.objectPath;
      } else {
        const membership = await resolveChatMembership({
          adminBridge,
          uid: user.uid,
          chatId,
          isBlocked: (a, b) => activeLedger.hasBlockBetween({ a, b })
        });
        if (!membership.ok) {
          logger.warn('chat_media_finalize_refused', {
            uid: String(user.uid),
            chatId,
            messageId,
            code: membership.code
          });
          return sendJson(res, membership.status, { error: membership.code });
        }
        const messageRes = await adminBridge.getDocument({ path: documentPath });
        if (!messageRes || !messageRes.exists) {
          return sendJson(res, 404, { error: 'MEDIA_NOT_FOUND', message: 'المحتوى غير موجود' });
        }
        const messageFields = messageRes.fields || {};
        if (messageFields.mediaRemovedByModeration === true || messageFields.deleted === true) {
          return sendJson(res, 410, { error: 'CHAT_MEDIA_REMOVED' });
        }
        const storedPath = String(messageFields.mediaStoragePath || '').trim();
        // Free chat media only. A priced object sits on the gated prefix and is finalised as one, so
        // this route never reads bytes a client may not.
        if (!storedPath.startsWith('private_chats/') || !chatScopedMediaPath({ chatId, messageId, objectPath: storedPath })) {
          return sendJson(res, 400, { error: 'CHAT_MEDIA_PATH_NOT_IN_CHAT' });
        }
        objectPath = storedPath;
      }

      // Already derived and still there: answer with what is stored instead of decoding the same
      // bytes again. The client calls this after every upload, so a retry after a lost response
      // has to be cheap rather than a second full decode.
      const thumbPath = derivativeObjectPath({ chatId, messageId, objectPath, variant: 'thumb' });
      if (thumbPath && (await storageObjectExists({ adminBridge, fetchImpl, bucket, objectPath: thumbPath }))) {
        const documentRes = await adminBridge.getDocument({ path: documentPath }).catch(() => null);
        const storedVariants = documentRes?.fields?.mediaVariants || null;
        if (storedVariants && storedVariants.thumb && storedVariants.thumb.path === thumbPath) {
          return sendJson(res, 200, { derived: true, cached: true, variants: storedVariants });
        }
      }

      const derived = await deriveImageDerivatives({
        adminBridge,
        fetchImpl,
        encoder,
        chatId,
        messageId,
        objectPath,
        scope,
        bucket,
        count: countDerivative,
        logger
      });
      if (!derived.ok) {
        // A processing failure is not a lost image: nothing was removed or replaced, and the client
        // keeps the original it already uploaded. Counted, logged, and answered 200 because the
        // request itself succeeded - there is simply nothing extra to hand back.
        logger.warn('chat_media_finalize_failed', { chatId, messageId, scope, code: derived.code, detail: derived.detail || null });
        return sendJson(res, 200, { derived: false, code: derived.code });
      }
      let metadataStored = false;
      if (typeof adminBridge.setDocument === 'function') {
        try {
          await adminBridge.setDocument({ path: documentPath, fields: { mediaVariants: derived.metadata }, merge: true });
          metadataStored = true;
        } catch (err) {
          // The objects are written and correct; only the pointer to them is missing. The next call
          // rewrites it, and until then a client that asks for a variant is handed the original.
          logger.warn('chat_media_finalize_metadata_failed', { chatId, messageId, scope, error: String(err?.message || err) });
        }
      }
      return sendJson(res, 200, { derived: true, metadataStored, variants: derived.metadata });
    }

    // A seller's paid upload is scored before it can be sold. The clearance document this writes
    // is what POST /api/paid-media/unlock requires while chat media moderation is on; with the
    // flag off nothing reads it, and the unlock path is exactly what it was before.
    if (method === 'POST' && pathname === '/api/chat/media-verify') {
      assertFeatureEnabled(featureFlags.chatMediaModerationEnabled, 'CHAT_MEDIA_MODERATION_ENABLED', 'فحص صور المحادثة');
      const body = await readJsonBody(req);
      const chatId = String(body.chatId || '').trim();
      const messageId = String(body.messageId || '').trim();
      if (!chatId || !messageId || chatId.includes('/') || messageId.includes('/')) {
        return sendJson(res, 400, { error: 'INVALID_REQUEST', message: 'معرّف المحادثة والرسالة مطلوبان' });
      }
      const protectedRes = await adminBridge.getDocument({ path: `private_chats/${chatId}/protected/${messageId}` });
      if (!protectedRes || !protectedRes.exists) {
        return sendJson(res, 404, { error: 'MEDIA_NOT_FOUND', message: 'المحتوى المدفوع غير موجود' });
      }
      const protectedFields = protectedRes.fields || {};
      const sellerUid = String(protectedFields.senderId || '');
      // Only the seller may ask for their own upload to be scored, and only in their own chat.
      const expectedChatId = [String(user.uid), String(protectedFields.recipientId || '')].sort().join('_');
      if (!sellerUid || sellerUid !== String(user.uid) || chatId !== expectedChatId) {
        return sendJson(res, 403, { error: 'NOT_THE_SELLER', message: 'هذا المحتوى ليس لك' });
      }
      const bucket = typeof adminBridge.getStorageBucket === 'function' ? adminBridge.getStorageBucket() : '';
      const signer = typeof adminBridge.getStorageSigner === 'function' ? adminBridge.getStorageSigner() : null;
      const verdict = await verifyChatMediaUpload({
        modService,
        ledger: activeLedger,
        adminBridge,
        fetchImpl,
        chatId,
        messageId,
        fields: protectedFields,
        bucket,
        signer,
        sellerUid
      });
      if (!verdict.cleared) {
        logger.warn('chat_media_upload_refused', {
          uid: String(user.uid),
          chatId,
          messageId,
          code: verdict.code || null,
          verdict: verdict.verdict || null
        });
        const code = verdict.code || 'CHAT_MEDIA_MODERATION_BLOCKED';
        return sendJson(res, verdict.status || 403, {
          error: code,
          message: CHAT_MEDIA_REFUSAL_MESSAGES[code] || null,
          verdict: verdict.verdict || null
        });
      }
      return sendJson(res, 200, { cleared: true, verdict: verdict.verdict });
    }

    const reconnMatch = pathname.match(/^\/api\/calls\/([^/]+)\/reconnect-token$/);
    if (method === 'POST' && reconnMatch) {
      const result = callEngine.issueReconnectToken({
        callId: reconnMatch[1],
        requesterId: user.uid
      });
      return sendJson(res, 200, result);
    }

    const endMatch = pathname.match(/^\/api\/calls\/([^/]+)\/end$/);
    if (method === 'POST' && endMatch) {
      const body = await readJsonBody(req);
      // The status the caller names is what the call log and the telemetry record as the outcome,
      // so an unknown one is refused before anything moves - the ring retry is stopped below.
      const requestedFinalStatus = body.finalStatus ? String(body.finalStatus) : null;
      if (requestedFinalStatus !== null && !CLIENT_END_STATUSES.has(requestedFinalStatus)) {
        return sendJson(res, 400, { error: 'INVALID_FINAL_STATUS', message: 'حالة الإنهاء غير معروفة' });
      }
      ringRetry.stop(endMatch[1]);
      const result = await callEngine.endCall({
        callId: endMatch[1],
        actorId: user.uid,
        finalStatus: requestedFinalStatus,
        reason: body.reason || null
      });
      await persistCallMutation({ calls: [result.call] });
      callTelemetry.finishCall(endMatch[1], {
        status: result.call?.status,
        reason: result.call?.failureReason || null,
        endedAtMs: result.call?.endedAt
      });
      await push.notifyCallEnded({
        call: result.call,
        actorId: user.uid,
        reason: body.reason || result.call?.failureReason || 'ENDED'
      }).catch(() => {});
      return sendJson(res, 200, result);
    }

    // Nothing in this module matched: the caller answers 404 as it did when these
    // routes were the tail of a block in server.js.
    return false;
  };

  // The router. `!== false` rather than a truthiness test, because a handler that falls
  // through without returning answers undefined and that request was still handled.
  return async (ctx) => (await dispatch(ctx)) !== false;
}
