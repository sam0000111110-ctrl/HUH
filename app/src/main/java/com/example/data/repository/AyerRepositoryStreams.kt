package com.example.data.repository

import android.util.Log
import com.example.R
import com.example.data.AyerError
import org.json.JSONObject
import com.example.data.model.AppNotification
import com.example.data.model.LiveStreamReport
import com.example.data.model.LiveStreamRoom
import com.example.data.model.NotificationType
import com.example.data.remote.BackendPlatformApi
import com.example.calls.StreamRejoinResult
import com.example.data.remote.CreateReportRequestDto
import com.example.data.remote.EmergencyStopStreamRequestDto
import com.example.data.remote.EmergencyStopStreamResponseDto
import com.example.data.offline.OfflineWriteQueue
import com.example.data.remote.ModerationSampleDto
import com.example.data.remote.ReviewModerationSampleRequestDto
import com.example.data.remote.StreamViewerBlockRequestDto
import com.example.data.remote.StartStreamRequestDto
import com.example.data.remote.StreamSessionResponseDto
import com.example.data.remote.SubmitModerationSampleRequestDto
import com.example.data.remote.SubmitModerationSampleResponseDto


/**
 * The live-stream domain: broadcasts and their lifecycle, stream chat and viewer moderation,
 * stream reports and the offline queue that replays them, and the host-facing sample helpers.
 *
 * These are extension functions on [AyerRepository] so the file that holds the rest of the
 * repository stops growing here. The public methods of the same name stay on the class as
 * one-expression forwarders, so every caller is unchanged and there is still one implementation of
 * each operation. Bodies moved verbatim; the only edits are the receiver on the declaration and the
 * dedent, and a forwarder cannot drift from its implementation because each one is a single call.
 *
 * The credential is not here: getBearerHeader stays on the class, so no token source is reachable
 * from this file. The offline queue is read through the class member of that name, widened from
 * private to internal for this file and nothing else.
 */

/**
 * Sends a live-stream report and reports which leg landed. A report whose Firestore write
 * fails is kept on disk and replayed later when the offline queue is on, and the caller sees
 * [ReportSubmissionOutcome.FAILED]; a report the queue took counts as received even when the
 * backend escalation failed, with the gap logged on our side.
 */
internal suspend fun AyerRepository.submitLiveStreamReportImpl(report: LiveStreamReport): ReportSubmissionOutcome {
    val api = platformApi
    val bearer = getBearerHeader()
    val outcome = deliverModerationReport(
        escalate = {
            if (api == null || bearer == null) {
                false
            } else {
                runCatching {
                    api.createReport(
                        bearer,
                        CreateReportRequestDto(
                            reportType = "LIVE_STREAM",
                            streamId = report.streamId,
                            reason = report.reason,
                            details = report.details
                        )
                    ).isSuccessful
                }.getOrDefault(false)
            }
        },
        persist = { firestoreChatService.submitStreamModerationReport(report).isSuccess },
        queueForReplay = {
            offlineQueue?.enqueue(
                kind = OfflineWriteQueue.KIND_STREAM_REPORT,
                idempotencyKey = report.id,
                payload = encodeStreamReport(report)
            )
        },
        recordGap = { why ->
            Log.w("AyerRepository", "live-stream report ${report.id} queued but not escalated: $why")
            firestoreChatService.markReportEscalationFailed(
                reportId = report.id,
                atMs = System.currentTimeMillis(),
                code = ESCALATION_FAILED_CODE
            )
        }
    )
    if (outcome.wasReceived) {
        notificationDao.insertNotification(
            AppNotification(
                title = "تم استلام البلاغ الأمني 🛡️",
                message = "تم إرسال بلاغك عن بث ${report.hostName} لقائمة المراجعة الإدارية.",
                type = NotificationType.SYSTEM_ALERT
            )
        )
    }
    return outcome
}

/**
 * Replays whatever the queue is allowed to try now, oldest first, and stops at the first
 * write that fails again so ordering is never broken. Returns how many landed.
 */
internal suspend fun AyerRepository.drainOfflineQueueImpl(limit: Int = 20): Int {
    val queue = offlineQueue ?: return 0
    var sent = 0
    for (write in queue.due(limit)) {
        val ok = when (write.kind) {
            OfflineWriteQueue.KIND_STREAM_REPORT -> {
                val report = decodeStreamReport(write.payload)
                report != null && firestoreChatService.submitStreamModerationReport(report).isSuccess
            }
            else -> false
        }
        if (ok) {
            queue.recordSuccess(write)
            sent += 1
        } else {
            queue.recordFailure(write)
            break
        }
    }
    return sent
}


private fun AyerRepository.encodeStreamReport(report: LiveStreamReport): String {
    val json = JSONObject()
    json.put("id", report.id)
    json.put("streamId", report.streamId)
    json.put("streamTitle", report.streamTitle)
    json.put("hostName", report.hostName)
    json.put("reporterId", report.reporterId)
    json.put("reporterName", report.reporterName)
    json.put("reason", report.reason)
    json.put("details", report.details)
    json.put("chatId", report.chatId ?: "")
    json.put("messageId", report.messageId ?: "")
    return json.toString()
}


private fun AyerRepository.decodeStreamReport(payload: String): LiveStreamReport? = try {
    val json = JSONObject(payload)
    LiveStreamReport(
        id = json.getString("id"),
        streamId = json.getString("streamId"),
        streamTitle = json.getString("streamTitle"),
        hostName = json.getString("hostName"),
        reporterId = json.getString("reporterId"),
        reporterName = json.getString("reporterName"),
        reason = json.getString("reason"),
        details = json.optString("details"),
        chatId = json.optString("chatId").ifBlank { null },
        messageId = json.optString("messageId").ifBlank { null }
    )
} catch (_: Throwable) {
    null
}


internal suspend fun AyerRepository.recordStreamWatchEngagementImpl(minutes: Int = 5) {
    val current = _engagementState.value
    val newMins = current.todayStreamMinutes + minutes
    _engagementState.value = current.copy(
        todayStreamMinutes = newMins,
        todayEngagementPoints = current.todayEngagementPoints + 10
    )
    _dailyMissions.value = _dailyMissions.value.map { mission ->
        if (mission.id == "mission_stream") {
            mission.copy(currentProgress = newMins.coerceAtMost(mission.targetProgress))
        } else mission
    }
}


internal suspend fun AyerRepository.submitModerationSampleImpl(
    streamId: String? = null,
    sampleType: String = "STREAM_FRAME",
    imageBase64: String? = null,
    imageUrl: String? = null,
    textContent: String = "",
    clientSignalHint: String? = null
): Result<SubmitModerationSampleResponseDto> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_moderation_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.submitModerationSample(
            bearer,
            SubmitModerationSampleRequestDto(
                streamId = streamId,
                sampleType = sampleType,
                imageBase64 = imageBase64,
                imageUrl = imageUrl,
                textContent = textContent,
                clientSignalHint = clientSignalHint
            )
        )
        if (res.isSuccessful && res.body() != null) Result.success(res.body()!!)
        else Result.failure(IllegalStateException(handleSecurityErrorResponse(res) { "تعذر إرسال عينة الفحص" }))
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal suspend fun AyerRepository.fetchAdminModerationSamplesImpl(status: String = "QUEUE"): Result<List<ModerationSampleDto>> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.listAdminModerationSamples(bearer, status)
        if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.samples)
        else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر جلب عينات الإشراف الآلي" }))
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal suspend fun AyerRepository.reviewAdminModerationSampleImpl(
    sampleId: String,
    decision: String,
    note: String? = null
): Result<ModerationSampleDto> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.reviewAdminModerationSample(
            bearer,
            sampleId,
            ReviewModerationSampleRequestDto(decision, note)
        )
        if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.sample)
        else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر حسم عينة الإشراف" }))
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal suspend fun AyerRepository.emergencyStopLiveStreamImpl(streamId: String, reason: String = ""): Result<EmergencyStopStreamResponseDto> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_stream_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.emergencyStopStream(bearer, streamId, EmergencyStopStreamRequestDto(reason))
        if (res.isSuccessful && res.body() != null) Result.success(res.body()!!)
        else Result.failure(IllegalStateException(handleSecurityErrorResponse(res) { "تعذر تنفيذ الإيقاف الطارئ للبث" }))
    } catch (t: Throwable) {
        Result.failure(t)
    }
}

// ---- Live stream chat & host moderation (shared Firestore channel) ----
internal fun AyerRepository.observeStreamMessagesImpl(streamId: String) = firestoreChatService.observeStreamMessages(streamId)



internal fun AyerRepository.observeStreamBlockedViewersImpl(streamId: String) = firestoreChatService.observeStreamBlockedViewers(streamId)



internal suspend fun AyerRepository.sendStreamMessageImpl(
    streamId: String,
    senderName: String,
    text: String,
    isGift: Boolean = false,
    giftEmoji: String? = null
) = firestoreChatService.sendStreamMessage(streamId, senderName, text, isGift, giftEmoji)



internal suspend fun AyerRepository.clearStreamMessagesImpl(streamId: String) = firestoreChatService.clearStreamMessages(streamId)



internal suspend fun AyerRepository.setStreamViewerBlockedImpl(streamId: String, viewerUid: String, blocked: Boolean): Result<Unit> {
    val api = platformApi ?: return Result.failure(IllegalStateException("Backend unavailable"))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_auth_required))
    if (viewerUid.isBlank()) return Result.failure(AyerError(R.string.err_invalid_viewer_id))
    return try {
        val res = api.setStreamViewerBlocked(
            bearer,
            streamId,
            StreamViewerBlockRequestDto(viewerUid = viewerUid, blocked = blocked)
        )
        if (res.isSuccessful) {
            Result.success(Unit)
        } else {
            Result.failure(
                IllegalStateException(
                    BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_invalid_viewer_id) }
                )
            )
        }
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal suspend fun AyerRepository.fetchLiveStreamsImpl(category: String? = null): Result<List<LiveStreamRoom>> {
    val api = platformApi ?: return Result.success(emptyList())
    val bearer = getBearerHeader() ?: return Result.success(emptyList())
    return try {
        val res = api.listLiveStreams(bearer, category)
        if (res.isSuccessful && res.body() != null) {
            Result.success(res.body()!!.streams.map { it.toRoomModel() })
        } else {
            Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_live_streams_fetch_failed) }))
        }
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal suspend fun AyerRepository.startLiveBroadcastImpl(
    title: String,
    category: String,
    hostName: String,
    /** Null when the host's profile carries no country; the request then carries none. */
    hostCountry: String?,
    /** Null when the host's profile carries no country code. */
    hostCountryCode: String?
): Result<StreamSessionResponseDto> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_stream_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.startLiveStream(
            bearer,
            StartStreamRequestDto(
                title = title,
                category = category,
                hostName = hostName,
                hostCountry = hostCountry,
                hostCountryCode = hostCountryCode
            )
        )
        if (res.isSuccessful && res.body() != null) Result.success(res.body()!!)
        else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_live_stream_start_failed) }))
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal suspend fun AyerRepository.joinLiveBroadcastImpl(streamId: String): Result<StreamSessionResponseDto> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_stream_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.joinLiveStream(bearer, streamId)
        if (res.isSuccessful && res.body() != null) Result.success(res.body()!!)
        else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_live_stream_join_failed) }))
    } catch (t: Throwable) {
        Result.failure(t)
    }
}

/**
 * A fresh token for someone already watching or hosting a broadcast.
 *
 * The dedicated refresh route, `POST /api/streams/:id/token`, sits behind `streamTokenRefresh`
 * and answers 404 while that flag is off, so it is not a path the app can depend on. The join
 * route mints the same participant token - a publisher token for the host, a subscriber token
 * for a viewer, both under the same per-user budget - and it is the path that works with the
 * flags as they ship.
 *
 * The server's code comes back with a refusal. It is what tells the engine whether the
 * broadcast is over or the network broke, and a rejoin that reported the first as the second
 * would leave a viewer pressing a button that can never work.
 */
internal suspend fun AyerRepository.rejoinLiveBroadcastImpl(streamId: String): StreamRejoinResult {
    if (streamId.isBlank()) return StreamRejoinResult.Refused(null)
    val api = platformApi ?: return StreamRejoinResult.Refused(null)
    val bearer = getBearerHeader() ?: return StreamRejoinResult.Refused(null)
    return try {
        val res = api.joinLiveStream(bearer, streamId)
        val body = res.body()
        if (res.isSuccessful && body != null) {
            val url = body.livekitUrl.orEmpty().trim()
            val token = body.token.orEmpty().trim()
            if (url.isBlank() || token.isBlank()) {
                StreamRejoinResult.Refused(null)
            } else {
                StreamRejoinResult.Token(url, token, body.role)
            }
        } else {
            val code = BackendPlatformApi.extractErrorInfo(res) { "" }.first
                .trim().uppercase().ifBlank { null }
            StreamRejoinResult.Refused(code)
        }
    } catch (t: Throwable) {
        StreamRejoinResult.Refused(null)
    }
}


internal suspend fun AyerRepository.leaveLiveBroadcastImpl(streamId: String) {
    val api = platformApi ?: return
    val bearer = getBearerHeader() ?: return
    runCatching { api.leaveLiveStream(bearer, streamId) }
}


internal suspend fun AyerRepository.endLiveBroadcastImpl(streamId: String) {
    val api = platformApi ?: return
    val bearer = getBearerHeader() ?: return
    runCatching { api.endLiveStream(bearer, streamId) }
}
