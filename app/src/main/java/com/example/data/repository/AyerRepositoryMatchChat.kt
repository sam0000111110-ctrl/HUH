package com.example.data.repository

import com.example.R
import com.example.data.AyerError
import com.example.data.model.FirestoreRandomChatMessage
import com.example.data.remote.BackendPlatformApi
import com.example.data.remote.JoinMatchRequestDto
import com.example.data.remote.LeaveMatchRequestDto
import com.example.data.remote.MatchJoinPollResponseDto
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow


/**
 * The match queue and the private chat: the match lifecycle, the direct-message rules, message
 * translation, and the paid-image upload check.
 *
 * These are extension functions on [AyerRepository] so the file that holds the rest of the
 * repository stops growing here. The public methods of the same name stay on the class as
 * one-expression forwarders, so every caller is unchanged and there is still one implementation of
 * each operation. Bodies moved verbatim; the only edits are the receiver on the declaration and the
 * dedent, and a forwarder cannot drift from its implementation because each one is a single call.
 *
 * The credential is not here: getBearerHeader stays on the class and the token source it reads
 * stays private to the class, so no token is reachable from this file.
 */


internal fun AyerRepository.observeFirestoreMatchMessagesImpl(matchId: String): Flow<List<FirestoreRandomChatMessage>> {
    return firestoreChatService.observeMatchMessages(matchId)
}


internal suspend fun AyerRepository.sendFirestoreMatchMessageImpl(
    matchId: String,
    senderId: String,
    senderName: String,
    text: String,
    translatedText: String? = null
): Result<FirestoreRandomChatMessage> {
    return firestoreChatService.sendMessage(
        matchId = matchId,
        senderId = senderId,
        senderName = senderName,
        text = text,
        translatedText = translatedText
    )
}


internal fun AyerRepository.stopFirestoreChatImpl() {
    firestoreChatService.stopObserving()
}


internal suspend fun AyerRepository.recordChatMessageEngagementImpl() {
    val current = _engagementState.value
    _engagementState.value = current.copy(
        todayEngagementPoints = current.todayEngagementPoints + 2
    )
}


internal suspend fun AyerRepository.recordMatchEngagementImpl() {
    val current = _engagementState.value
    val newMatches = current.todayMatchesCount + 1
    _engagementState.value = current.copy(
        todayMatchesCount = newMatches,
        todayEngagementPoints = current.todayEngagementPoints + 5
    )
    _dailyMissions.value = _dailyMissions.value.map { mission ->
        if (mission.id == "mission_matches") {
            mission.copy(currentProgress = newMatches.coerceAtMost(mission.targetProgress))
        } else mission
    }
}


internal suspend fun AyerRepository.joinMatchQueueImpl(
    displayName: String,
    country: String,
    /** Null when the user has no country code of their own: the request then carries none. */
    countryCode: String?,
    userGender: String,
    bio: String,
    chatType: String,
    genderFilter: String,
    countryFilter: String
): Result<MatchJoinPollResponseDto> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_match_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.joinMatchQueue(
            bearer,
            JoinMatchRequestDto(
                displayName = displayName,
                country = country,
                countryCode = countryCode,
                userGender = userGender,
                bio = bio,
                chatType = chatType,
                genderFilter = genderFilter,
                countryFilter = countryFilter
            )
        )
        if (res.isSuccessful && res.body() != null) {
            val body = res.body()!!
            if (body.wallet != null) {
                applyAuthoritativeSummary(wallet = body.wallet)
                refreshWalletFromBackend()
            }
            Result.success(body)
        } else {
            Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_match_queue_join_failed) }))
        }
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal suspend fun AyerRepository.pollMatchQueueImpl(): Result<MatchJoinPollResponseDto> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_match_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.pollMatchQueue(bearer)
        if (res.isSuccessful && res.body() != null) {
            val body = res.body()!!
            if (body.wallet != null) {
                applyAuthoritativeSummary(wallet = body.wallet)
                refreshWalletFromBackend()
            }
            Result.success(body)
        } else {
            Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_match_queue_continue_failed) }))
        }
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal suspend fun AyerRepository.leaveMatchQueueImpl(matchId: String? = null) {
    val api = platformApi ?: return
    val bearer = getBearerHeader() ?: return
    runCatching { api.leaveMatchQueue(bearer, LeaveMatchRequestDto(matchId)) }
}


internal fun AyerRepository.observePrivateChatMessagesImpl(
    myUid: String,
    friendUid: String,
    onSnapshot: () -> Unit = {},
    onError: (Throwable) -> Unit = {}
): Flow<List<com.example.data.model.PrivateChatMessage>> =
    firestoreChatService.observePrivateChatMessages(
        myUid,
        friendUid,
        onSnapshot = onSnapshot,
        onError = onError
    )


internal suspend fun AyerRepository.canSendDirectMessageImpl(
    targetUid: String,
    isAcceptedFriend: Boolean,
    isSenderVerified: Boolean
): Result<Unit> = firestoreChatService.canSendDirectMessage(
    targetUid = targetUid,
    isAcceptedFriend = isAcceptedFriend,
    isSenderVerified = isSenderVerified
)


/** Chat document id shared by both participants (the sorted uid pair). */
internal fun AyerRepository.privateChatIdImpl(uid1: String, uid2: String): String = firestoreChatService.privateChatId(uid1, uid2)



internal suspend fun AyerRepository.sendPrivateMessageImpl(
    friendUid: String,
    message: com.example.data.model.PrivateChatMessage
): Result<com.example.data.model.PrivateChatMessage> {
    val result = firestoreChatService.sendPrivateMessage(friendUid, message)
    if (result.isSuccess) {
        notifyPartnerOfNewMessage(friendUid, message)
    }
    return result
}

/**
 * Best-effort fan-out: asks the backend to send an FCM push to the chat partner
 * so a message reaches them even when their app is closed. Never fails the send itself.
 */
private suspend fun AyerRepository.notifyPartnerOfNewMessage(
    friendUid: String,
    message: com.example.data.model.PrivateChatMessage
) {
    val api = platformApi ?: return
    val senderUid = FirebaseAuth.getInstance().currentUser?.uid ?: return
    val bearer = getBearerHeader() ?: return
    runCatching {
        api.notifyChatMessage(
            bearer,
            AyerRepository.chatPushNotifyBody(
                senderUid = senderUid,
                friendUid = friendUid,
                messageId = message.id,
                text = message.text
            )
        )
    }
}


internal suspend fun AyerRepository.updatePrivateMessageTranslationImpl(friendUid: String, messageId: String, translatedText: String) =
    firestoreChatService.updatePrivateMessageTranslation(friendUid, messageId, translatedText)


internal suspend fun AyerRepository.clearOwnPrivateChatMessagesImpl(friendUid: String) =
    firestoreChatService.clearOwnPrivateChatMessages(friendUid)

/**
 * Asks the server to score a paid image this seller just uploaded.
 *
 * Called after the message and its protected document are written, because the server reads the
 * object's path from that document rather than from the request. With the moderation flag off -
 * how it ships - the decision helper answers NotAsked before the request is built, so no call
 * leaves the device and this changes nothing. The answer is a verdict, not an error: a refusal,
 * a `503` from a server whose flag is off, and a failed call all leave the message where it is.
 *
 * At the end of the class on purpose: docs cite this file by line number, and a method inserted
 * above them would move every address below it.
 */
internal suspend fun AyerRepository.verifyPaidChatUploadImpl(
    chatId: String,
    messageId: String,
    paidStoragePath: String?,
    flagEnabled: Boolean
): com.example.data.ChatMediaVerification.Outcome =
    com.example.data.ChatMediaVerification.verifyPaidUpload(flagEnabled, paidStoragePath) {
        val api = platformApi
            ?: return@verifyPaidUpload com.example.data.ChatMediaVerification.Answer.Failed("no backend api")
    val bearer = getBearerHeader()
            ?: return@verifyPaidUpload com.example.data.ChatMediaVerification.Answer.Failed("no bearer token")
        try {
            val res = api.postChatMediaVerify(
                bearer,
                com.example.data.remote.ChatMediaVerifyRequestDto(chatId = chatId, messageId = messageId)
            )
            val body = res.body()
            com.example.data.ChatMediaVerification.answerFor(res.code(), body?.error, body?.message)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (t: Throwable) {
            com.example.data.ChatMediaVerification.Answer.Failed(t.message ?: t::class.java.simpleName)
        }
    }

/**
 * The signed thumbnail URL for one chat image, or null when the server has none.
 *
 * The server signs the derivative only when it exists, and says which object it signed in `variant`:
 * no `variant` means the answer is the original, which is what a caller with the pipeline off, an
 * unprocessed image or an old message gets. Null is the ordinary answer and never an error - the
 * bubble keeps the URI it already has.
 *
 * Appended at the end of the file for the same reason `verifyPaidChatUploadImpl` is: docs cite this
 * file by line number.
 */
internal suspend fun AyerRepository.chatMediaThumbUrlImpl(chatId: String, messageId: String): String? {
    val api = platformApi
    val bearer = getBearerHeader()
    return if (api != null && bearer != null) requestThumbUrl(api, bearer, chatId, messageId) else null
}

/** The request itself, kept out of the caller so neither function nests or returns more than once. */
private suspend fun requestThumbUrl(
    api: BackendPlatformApi,
    bearer: String,
    chatId: String,
    messageId: String
): String? =
    if (chatId.isBlank() || messageId.isBlank()) null else try {
        val res = api.postChatMediaUrl(
            bearer,
            com.example.data.remote.ChatMediaUrlRequestDto(chatId = chatId, messageId = messageId, variant = "thumb")
        )
        val body = if (res.isSuccessful) res.body() else null
        // Only a thumb answer is a thumbnail: with the pipeline off the server answers with the
        // original and no variant, and the bubble keeps the URI it already has.
        if (body?.variant == "thumb") body.url?.takeIf { it.isNotBlank() } else null
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Throwable) {
        null
    }

/**
 * Asks the server to process an image that was just uploaded.
 *
 * Called once, after the message exists, and only while the server publishes the flag as on: with it
 * off the route answers 503 and there is nothing to ask for. Every answer is ignored - a refusal, a
 * processing failure and a lost request all leave the image exactly as uploaded, and the bubble falls
 * back to the original.
 */
internal suspend fun AyerRepository.finalizeChatMediaImpl(chatId: String, messageId: String, paid: Boolean): Boolean {
    val api = platformApi
    val bearer = getBearerHeader()
    return if (api != null && bearer != null) requestFinalize(api, bearer, chatId, messageId, paid) else false
}

/** The request itself, kept out of the caller so neither function nests or returns more than once. */
private suspend fun requestFinalize(
    api: BackendPlatformApi,
    bearer: String,
    chatId: String,
    messageId: String,
    paid: Boolean
): Boolean =
    if (chatId.isBlank() || messageId.isBlank()) false else try {
        val res = api.postChatMediaFinalize(
            bearer,
            com.example.data.remote.ChatMediaFinalizeRequestDto(
                chatId = chatId,
                messageId = messageId,
                kind = if (paid) "paid" else "chat"
            )
        )
        res.isSuccessful && res.body()?.derived == true
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Throwable) {
        false
    }
