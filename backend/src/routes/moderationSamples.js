/**
 * The moderation sample route: POST /api/moderation/samples.
 *
 * One route, and a file of its own rather than part of moderation.js because account deletion sits
 * between the two in the chain: the order of the chain is the thing a move may not change, so the
 * two halves of the moderation surface stay where they were and are dispatched separately.
 */

import { MODERATION_COVERAGE_REASON, callerSampleTypeFor } from '../moderationService.js';

export function createModerationSamplesRoutes({ adminBridge, endStreamForModeration, modService, readJsonBody, realtimeEngine, sendJson }) {
  const dispatch = async ({ activeLedger, method, pathname, req, res, user }) => {
    if (method === 'POST' && pathname === '/api/moderation/samples') {
      const body = await readJsonBody(req, 262_144);
      // The sampler reports on a broadcast it is in. A caller that names any other stream could
      // have a sample filed against a host it is not watching, and a BLOCKED sample ends that
      // host's broadcast, so the stream has to be one the caller hosts or is a counted viewer of.
      const sampleStream = body.streamId ? realtimeEngine.getStream(String(body.streamId)) : null;
      if (body.streamId && !sampleStream) {
        return sendJson(res, 404, { error: 'STREAM_NOT_FOUND', message: 'البث المطلوب غير موجود' });
      }
      const requestedSampleType = callerSampleTypeFor(body.sampleType, sampleStream);
      if (requestedSampleType.refusal) return sendJson(res, 400, requestedSampleType.refusal);
      const callerIsHost = Boolean(sampleStream && sampleStream.hostUid === user.uid);
      const callerIsViewer = Boolean(
        sampleStream && sampleStream.viewerUids instanceof Set && sampleStream.viewerUids.has(user.uid)
      );
      if (sampleStream && !callerIsHost && !callerIsViewer) {
        return sendJson(res, 403, { error: 'NOT_IN_STREAM', message: 'لا يمكنك إرسال عينة لبث لا تشارك فيه' });
      }
      // The sampling interval is published to the client, so the only thing pacing a stream's
      // frames was the client's own timer. The server paces it too: a frame inside the interval
      // answers with the verdict from the last one and never reaches the provider.
      const intervalMs = Math.max(10, Number(modService.sampleIntervalSeconds) || 45) * 1000;
      const recentSample = sampleStream
        ? realtimeEngine.lastModerationSampleWithin(sampleStream.id, user.uid, intervalMs)
        : null;
      if (recentSample) {
        // The frame arrived even though nothing was scored, so the watch row says so (H163).
        if (sampleStream) realtimeEngine.noteModerationCachedFrame(sampleStream.id);
        return sendJson(res, 200, {
          cached: true,
          // This answer is this caller's own earlier verdict replayed, not a new sample: it did
          // not score anything and it does not make the room covered.
          countedAsCoverage: false,
          coverageReason: MODERATION_COVERAGE_REASON.INTERVAL_CACHED,
          sample: recentSample.sample,
          shouldTerminateStream: false,
          shouldQueueManualReview: false,
          streamEnded: false,
          sampleIntervalSeconds: modService.sampleIntervalSeconds
        });
      }
      const sampleResult = await modService.evaluateAndRecordSample({
        ledger: activeLedger,
        userUid: user.uid,
        streamId: sampleStream ? sampleStream.id : null,
        sampleType: requestedSampleType.value,
        imageBase64: body.imageBase64 || null,
        imageUrl: body.imageUrl || null,
        // The URL rule compares against the deployment's own bucket, not anything in the body.
        imageBucket: typeof adminBridge.getStorageBucket === 'function' ? adminBridge.getStorageBucket() : null,
        textContent: body.textContent || '',
        clientSignalHint: body.clientSignalHint || null,
        // Only the host's own sampler can end the broadcast on a verdict. A viewer's sample is
        // recorded and reviewed by a person, never acted on automatically.
        allowTermination: callerIsHost
      });
      // The server counts the frames that actually arrive, so a room whose host never publishes
      // one shows up here as unsampled instead of only on the device (H63).
      // Only a sample a provider actually scored is coverage: a budget fallback, an empty frame or
      // the local heuristic (no provider key) still produces a verdict-shaped row, and counting one
      // here would clear the unsampled flag on a room nothing is checking (H63, H163).
      if (sampleStream) {
        if (sampleResult.countedAsCoverage) {
          realtimeEngine.noteModerationSample(sampleStream.id, user.uid, sampleResult.sample);
        } else if (sampleResult.coverageReason) {
          realtimeEngine.noteModerationUnscored(sampleStream.id, sampleResult.coverageReason);
        }
      }
      let streamEnded = false;
      let streamEnd = null;
      if (sampleResult.shouldTerminateStream && sampleStream) {
        await activeLedger.createModerationReport({
          reportType: 'AUTO_MODERATION_BLOCK',
          targetUserId: sampleStream.hostUid || user.uid,
          streamId: sampleStream.id,
          reporterUid: 'system_moderation',
          // The one reporter whose word needs no relationship: the platform's own moderation saw the
          // content itself.
          countsTowardBan: true,
          trustEvidence: 'SYSTEM',
          reason: `رصد آلي لمخالفة (${(sampleResult.sample.labels || []).join(', ') || 'CONTENT_VIOLATION'})`,
          details: `sampleId=${sampleResult.sample.id}; provider=${sampleResult.sample.provider}`
        }).catch(() => {});
        // The block is only a block if the room actually went down, so the answer carries what
        // the close reported instead of the `true` this used to assume.
        streamEnd = await endStreamForModeration({
          streamId: sampleStream.id,
          actorUid: 'system_moderation',
          isAdmin: true,
          allowUntracked: true,
          reason: 'AUTOMATED_MODERATION_BLOCKED'
        });
        streamEnded = streamEnd.streamEnded;
      }
      return sendJson(res, 201, { ...sampleResult, streamEnded, ...(streamEnd ? { streamEnd } : {}) });
    }

    // Nothing in this module matched: the caller answers 404 as it did when these
    // routes were the tail of a block in server.js.
    return false;
  };

  // The router. `!== false` rather than a truthiness test, because a handler that falls
  // through without returning answers undefined and that request was still handled.
  return async (ctx) => (await dispatch(ctx)) !== false;
}
