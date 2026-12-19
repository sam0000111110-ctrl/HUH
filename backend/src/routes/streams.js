/**
 * Live broadcasts: list, create, join, the room token, heartbeat, gift totals, block a viewer,
 * leave, the emergency stop, and end.
 *
 * Ten routes over one engine, eight of them path patterns, so this module dispatches its own
 * routes in order rather than exposing a table keyed by "METHOD /path". The order is the one the
 * routes had in server.js, and it is what decides which pattern a request matches.
 *
 * The engine is injected. What lives here is routing and the calls each route makes on it, not the
 * room state.
 */

import { ADMIN_PERMISSIONS, hasAdminPermission } from '../authMiddleware.js';
import { CallEngineError } from '../callEngine.js';
import { capDisplayName } from '../displayName.js';
import { MODERATION_STATUS } from '../moderationService.js';

export function createStreamsRoutes({ auditEngineStreamEnd, callReliabilityConfig, consumeEmergencyStopBudget, endStreamForModeration, logger, metrics, publishStreamChatRow, readJsonBody, realtimeEngine, sendJson, streamTokenLimiter }) {
  const dispatch = async ({ activeLedger, effectiveUser, method, parsedUrl, pathname, req, res, user }) => {
    if (method === 'GET' && pathname === '/api/streams') {
      const blockedUids = await activeLedger.getBlockedUsers(user.uid);
      const category = parsedUrl.searchParams.get('category') || null;
      return sendJson(res, 200, { streams: realtimeEngine.listLiveStreams({ category, blockedUids }) });
    }

    if (method === 'POST' && pathname === '/api/streams') {
      const body = await readJsonBody(req);
      const { user: activeUser } = await activeLedger.assertUserCanOperate(user.uid, { requireAgeVerified: true });
      // Over the cap the host waits a few seconds for a slot, then gets a clear busy answer.
      await realtimeEngine.admitBroadcastSlot();
      const created = realtimeEngine.startBroadcast({
        hostUid: user.uid,
        // The name the room is published under is what viewers read, and one of the things they
        // decide by, so it comes from the account and never from the request body - the same rule
        // the call route applies to callerName. A body name let a room be published under any name
        // its owner typed, while hostUid stayed whoever had actually started it: the two facts on
        // the screen then named different people. Ignored rather than refused, because the honest
        // client sends its own name here and an answer that failed on it would break a broadcast
        // for a value the server was going to replace anyway.
        hostName: capDisplayName(activeUser.displayName || user.name || ''),
        hostCountry: body.hostCountry || '',
        hostCountryCode: body.hostCountryCode || 'SA',
        title: body.title || 'بث مباشر على HUH',
        category: body.category || 'تعارف وسوالف',
        agencyName: activeUser.agencyName || null,
        isVip: Boolean(activeUser.isHost || activeUser.isAgent)
      });
      // The chat rules read this row for the two facts a Firestore rule cannot learn anywhere
      // else: who hosts the stream, and which viewers the host has blocked. Written before the
      // token is returned, so the host never starts commenting into a room whose row is not there.
      await publishStreamChatRow(created.stream?.id).catch((rowErr) => {
        logger.error('stream_chat_row_write_failed', {
          streamId: created.stream?.id,
          error: rowErr?.message || String(rowErr)
        });
      });
      return sendJson(res, 201, created);
    }

    // The host's block. It lives on the server because a block has two jobs, and only one of them
    // is a Firestore write: the row the chat rules read, and the room's own token mint, which
    // refuses a blocked viewer a new token. The app used to write the field straight into a
    // Firestore row that nothing ever created, so the update failed and every comment in the room
    // was refused with it.
    const streamBlockMatch = pathname.match(/^\/api\/streams\/([^/]+)\/block$/);
    if (method === 'POST' && streamBlockMatch) {
      const blockStreamId = decodeURIComponent(streamBlockMatch[1]);
      const blockBody = await readJsonBody(req);
      const blockResult = realtimeEngine.setStreamViewerBlocked({
        streamId: blockStreamId,
        hostUid: user.uid,
        viewerUid: blockBody.viewerUid,
        blocked: blockBody.blocked !== false
      });
      const rowWritten = await publishStreamChatRow(blockStreamId)
        .then((written) => written?.ok === true)
        .catch((rowErr) => {
          logger.error('stream_chat_row_write_failed', {
            streamId: blockStreamId,
            error: rowErr?.message || String(rowErr)
          });
          return false;
        });
      // The answer says whether the block is durable as well as applied: in memory it is already
      // in force for the token mint, and `chatRowWritten: false` is the host's signal that the
      // comment rule did not get it.
      return sendJson(res, 200, {
        ok: true,
        streamId: blockStreamId,
        blockedViewerUids: blockResult.blockedViewerUids || [],
        chatRowWritten: rowWritten
      });
    }

    const streamJoinMatch = pathname.match(/^\/api\/streams\/([^/]+)\/join$/);
    if (method === 'POST' && streamJoinMatch) {
      await activeLedger.assertUserCanOperate(user.uid, { requireAgeVerified: true });
      // Joining mints the same participant token the refresh route mints, so it draws on the same
      // per-user budget: a limit on one of two routes that mint the same thing is not a limit. A
      // viewer who joins, drops and rejoins a few times a minute never comes near six; a loop does.
      const joinVerdict = streamTokenLimiter.check(user.uid);
      if (!joinVerdict.allowed) {
        metrics.inc('stream_token_rate_limited_total');
        res.setHeader('Retry-After', String(joinVerdict.retryAfterSec));
        throw new CallEngineError(
          'STREAM_TOKEN_RATE_LIMITED',
          'طلبات كتير لتجديد توكن البث. استنى شوية وحاول تاني.',
          429,
          { retryAfterSec: joinVerdict.retryAfterSec }
        );
      }
      const blockedUids = await activeLedger.getBlockedUsers(user.uid);
      const joined = realtimeEngine.joinBroadcast({
        streamId: decodeURIComponent(streamJoinMatch[1]),
        viewerUid: user.uid,
        viewerName: user.name || '',
        blockedUids
      });
      if (joined.stream && joined.stream.hostUid !== user.uid) {
        await activeLedger.recordServerActivity({ uid: user.uid, activityType: 'STREAM_WATCHED', count: 1 });
      }
      return sendJson(res, 200, joined);
    }

    // What a broadcast's gifts came to, read off `gift_events.stream_id` rather than the realtime
    // engine's display counter. The counter is zeroed by a restart and gone with the room, so a
    // host's summary after the broadcast, or anyone looking at a stream that has ended, had no
    // number at all.
    const streamGiftTotalsMatch = pathname.match(/^\/api\/streams\/([^/]+)\/gift-totals$/);
    if (method === 'GET' && streamGiftTotalsMatch) {
      const totalsStreamId = decodeURIComponent(streamGiftTotalsMatch[1]);
      const totals = await activeLedger.getStreamGiftTotals({ streamId: totalsStreamId });
      // The host, so the caller can tell the coins the host earned from coins other people in the
      // room earned: the wallet route counts only the host's into the room's diamond counter.
      const liveStream = realtimeEngine.getStream(totalsStreamId);
      const hostUid = liveStream?.hostUid
        || (await activeLedger.getBroadcastSessionHost({ streamId: totalsStreamId }))
        || null;
      const hostRow = hostUid ? totals.recipients.find((r) => r.uid === hostUid) || null : null;
      return sendJson(res, 200, {
        ...totals,
        hostUid,
        hostCoinsTotal: hostRow ? hostRow.coins : 0,
        hostGiftCount: hostRow ? hostRow.gifts : 0
      });
    }

    // A fresh token for someone already in the room. A broadcast has no maximum duration and a
    // participant token lasts an hour, so without this a dropped connection after that hour is
    // final. Only the host and viewers the stream already counts get one. Off by default, and
    // with the flag off the path does not exist at all, which is what it was before.
    const streamTokenMatch = pathname.match(/^\/api\/streams\/([^/]+)\/token$/);
    if (method === 'POST' && streamTokenMatch) {
      if (!callReliabilityConfig.flags.streamTokenRefresh) {
        return sendJson(res, 404, { error: 'NOT_FOUND', message: 'Not found' });
      }
      await activeLedger.assertUserCanOperate(user.uid, { requireAgeVerified: true });
      const tokenVerdict = streamTokenLimiter.check(user.uid);
      if (!tokenVerdict.allowed) {
        metrics.inc('stream_token_rate_limited_total');
        res.setHeader('Retry-After', String(tokenVerdict.retryAfterSec));
        throw new CallEngineError(
          'STREAM_TOKEN_RATE_LIMITED',
          'طلبات كتير لتجديد توكن البث. استنى شوية وحاول تاني.',
          429,
          { retryAfterSec: tokenVerdict.retryAfterSec }
        );
      }
      const tokenStreamId = decodeURIComponent(streamTokenMatch[1]);
      const refreshed = realtimeEngine.refreshStreamToken({
        streamId: tokenStreamId,
        uid: user.uid
      });
      if (!refreshed) {
        throw new CallEngineError('NOT_IN_STREAM', 'مش متسجل إنك في البث ده', 403);
      }
      // The mint is the one durable trace of this route. It is written after the token exists, so a
      // viewer whose hour is up is never refused a reconnection because the audit write failed; a
      // failed write is logged instead, and the limiter above is what bounds a loop.
      await Promise.resolve(activeLedger.recordAuthAudit({
        actorUid: user.uid,
        action: 'STREAM_TOKEN_MINTED',
        targetId: tokenStreamId,
        details: { streamId: tokenStreamId, role: refreshed.role, expiresAtMs: refreshed.expiresAtMs }
      })).catch((auditErr) => {
        logger.error('stream_token_audit_failed', { error: auditErr?.message });
      });
      return sendJson(res, 200, refreshed);
    }

    // The host's app saying it is still publishing. A room that looks live while the host
    // publishes nothing is the failure this exists for. Off by default: the path does not exist,
    // and with it off the app never sends a beat.
    const streamHeartbeatMatch = pathname.match(/^\/api\/streams\/([^/]+)\/heartbeat$/);
    if (method === 'POST' && streamHeartbeatMatch) {
      if (!callReliabilityConfig.flags.streamHeartbeat) {
        return sendJson(res, 404, { error: 'NOT_FOUND', message: 'Not found' });
      }
      const noted = realtimeEngine.noteStreamHeartbeat({
        streamId: decodeURIComponent(streamHeartbeatMatch[1]),
        uid: user.uid
      });
      if (noted.status === 'not_found') {
        throw new CallEngineError('STREAM_NOT_FOUND', 'البث غير موجود', 404);
      }
      if (noted.status === 'not_host') {
        throw new CallEngineError('NOT_HOSTING', 'مش إنت اللي بتبث في الغرفة دي', 403);
      }
      if (noted.status === 'ended') {
        // The host's own screen is the one place a dead broadcast stays invisible: it still shows
        // the room. Answer with the reason so the app can say the publish stopped and why.
        return sendJson(res, 410, { error: 'STREAM_ENDED', reason: noted.reason });
      }
      return sendJson(res, 200, { ok: true });
    }

    const streamLeaveMatch = pathname.match(/^\/api\/streams\/([^/]+)\/leave$/);
    if (method === 'POST' && streamLeaveMatch) {
      const left = await realtimeEngine.leaveBroadcast({
        streamId: decodeURIComponent(streamLeaveMatch[1]),
        viewerUid: user.uid
      });
      // A host leaving is an ending: the engine closes the broadcast from inside `leaveBroadcast`,
      // so the row is written here, and the actor is the host's own uid because that is who ended
      // it. A viewer leaving returns a live stream and writes nothing.
      if (left?.stream?.status === 'ENDED' && left.stream.endedByRole === 'HOST') {
        await auditEngineStreamEnd({
          stream: left.stream,
          actorUid: user.uid,
          endedRole: 'HOST',
          path: 'LEAVE_BROADCAST'
        });
      }
      return sendJson(res, 200, left);
    }

    const streamEmergencyStopMatch = pathname.match(/^\/api\/streams\/([^/]+)\/emergency-stop$/);
    if (method === 'POST' && streamEmergencyStopMatch) {
      const streamId = decodeURIComponent(streamEmergencyStopMatch[1]);
      const body = await readJsonBody(req);
      const targetStream = realtimeEngine.getStream(streamId);
      if (!targetStream) {
        throw new CallEngineError('STREAM_NOT_FOUND', 'البث غير موجود أو انتهى بالفعل', 404);
      }
      const isHost = targetStream.hostUid === user.uid;
      const isViewer = Boolean(targetStream.viewerUids && targetStream.viewerUids.has(user.uid));
      // The admin branch is the permission, not the flag: STREAM_TERMINATE is what a role needs to
      // end someone else's stream, and an admin role without it (finance) must not get it here.
      const canTerminate = hasAdminPermission(effectiveUser, ADMIN_PERMISSIONS.STREAM_TERMINATE);
      // An emergency stop ends someone's live stream. Only the people actually
      // watching it (and admins) may pull that lever, and the host ends their own
      // stream with the normal end call instead.
      if (!canTerminate) {
        if (isHost) {
          throw new CallEngineError('HOST_CANNOT_EMERGENCY_STOP', 'أنهِ بثك من زر الإنهاء بدلاً من الإيقاف الطارئ', 400);
        }
        if (!isViewer) {
          throw new CallEngineError('NOT_A_VIEWER', 'الإيقاف الطارئ متاح للمشاهدين داخل البث فقط', 403);
        }
        if (!consumeEmergencyStopBudget(user.uid)) {
          throw new CallEngineError('EMERGENCY_STOP_RATE_LIMITED', 'تم تجاوز عدد مرات الإيقاف الطارئ المسموح بها، حاول لاحقاً', 429);
        }
      }
      const reasonText = String(body.reason || 'إيقاف طارئ لحماية السلامة (+18)').trim().slice(0, 300);
      // The room first, the record second. A queue row that says the stream was stopped while the
      // room is still live is worse than an honest failure: the moderator reads "stopped" and the
      // stream keeps broadcasting. The sample and the report now carry what actually happened.
      // The authorization for this one already happened above: a viewer in the room under the
      // per-user budget, or a role holding STREAM_TERMINATE. It is not the host's own end, so the
      // engine's host check must not be what decides it - `allowNonHost` says that - and the role
      // on the record says who actually pulled the lever, not the strongest person who could have.
      const streamEnd = await endStreamForModeration({
        streamId,
        actorUid: user.uid,
        isAdmin: canTerminate,
        allowNonHost: true,
        allowUntracked: true,
        endedByRole: canTerminate ? 'ADMIN' : 'VIEWER_EMERGENCY_STOP',
        reason: 'EMERGENCY_STOP'
      });
      const report = await activeLedger.createModerationReport({
        reportType: 'EMERGENCY_STREAM_STOP',
        targetUserId: targetStream.hostUid,
        streamId,
        reporterUid: user.uid,
        reason: reasonText,
        // Filed, queued and counted against the daily allowance, and not toward the automatic ban: a
        // viewer and a host are not people who have met, and ten viewers stopping one host's stream
        // is the same shape of attack as ten accounts reporting the host. A moderator sees the stops.
        countsTowardBan: false,
        trustEvidence: 'NO_RELATIONSHIP',
        details: streamEnd.streamEnded
          ? 'EMERGENCY_STOP_TRIGGERED'
          : `EMERGENCY_STOP_ROOM_STILL_LIVE:${streamEnd.roomCloseError || 'unknown'}`
      });
      const sample = await activeLedger.createModerationSample({
        streamId,
        userUid: targetStream.hostUid,
        sampleType: 'EMERGENCY_STOP',
        provider: 'user_emergency_stop',
        status: MODERATION_STATUS.BLOCKED,
        riskScore: 1,
        labels: ['EMERGENCY_STOP'],
        estimatedCostUsd: 0,
        actionTaken: streamEnd.streamEnded ? 'STREAM_EMERGENCY_STOPPED' : 'STREAM_EMERGENCY_STOP_FAILED',
        details: `triggeredBy=${user.uid}; reportId=${report.id}; reason=${reasonText}; streamEnded=${streamEnd.streamEnded}`,
        incrementUsage: false
      });
      return sendJson(res, 200, {
        ok: streamEnd.streamEnded,
        streamEnded: streamEnd.streamEnded,
        action: streamEnd.streamEnded ? 'STREAM_EMERGENCY_STOPPED' : 'STREAM_EMERGENCY_STOP_FAILED',
        ...(streamEnd.stream ? { stream: streamEnd.stream } : {}),
        streamEnd,
        report,
        sample
      });
    }

    const streamEndMatch = pathname.match(/^\/api\/streams\/([^/]+)\/end$/);
    if (method === 'POST' && streamEndMatch) {
      // The host's own end, and it has to reach the room. `allowUntracked` is only for a caller that
      // may end any stream: with no record there is nothing to check the host against, and closing a
      // room on anyone's word would let any caller end someone else's stream by id.
      //
      // "May end any stream" is STREAM_TERMINATE, not `isAdmin`. `isAdmin` is `adminRole !== NONE`
      // (the gate above), which FINANCE_ADMIN and AGENCY_MANAGER both satisfy - and this route used
      // to hand either of them the admin path, so a finance admin or an agency manager could end
      // any host's broadcast and close an untracked room. The emergency-stop sibling reads the
      // permission, and this route now reads the same one.
      //
      // Ownership identifies whose normal end button this is, even when the host is also staff.
      const canTerminate = hasAdminPermission(effectiveUser, ADMIN_PERMISSIONS.STREAM_TERMINATE);
      const streamId = decodeURIComponent(streamEndMatch[1]);
      const isAdminEnd = canTerminate && realtimeEngine.streams.get(streamId)?.hostUid !== user.uid;
      const ended = await endStreamForModeration({
        streamId,
        actorUid: user.uid,
        isAdmin: canTerminate,
        allowUntracked: canTerminate,
        endedByRole: isAdminEnd ? 'ADMIN' : 'HOST',
        reason: isAdminEnd ? 'ADMIN_TERMINATED' : 'HOST_ENDED'
      });
      return sendJson(res, 200, {
        ...(ended.stream ? { stream: ended.stream } : {}),
        streamEnd: ended
      });
    }

    // Nothing in this module matched: the caller answers 404 as it did when these
    // routes were the tail of a block in server.js.
    return false;
  };

  // The router. `!== false` rather than a truthiness test, because a handler that falls
  // through without returning answers undefined and that request was still handled.
  return async (ctx) => (await dispatch(ctx)) !== false;
}
