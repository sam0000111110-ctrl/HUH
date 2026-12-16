package com.example.data.repository

import com.example.R
import com.example.data.AyerError
import com.example.data.remote.BackendPlatformApi
import com.example.data.remote.PaidMediaRefundRequestDto
import com.example.data.remote.UnlockPaidMediaRequestDto
import com.example.data.repository.AyerRepository.PaidMediaChargedPurchase
import com.example.data.repository.AyerRepository.PaidMediaRefundOutcome
import com.example.data.repository.AyerRepository.PaidMediaStageContract
import com.google.firebase.auth.FirebaseAuth
import org.json.JSONObject

/**
 * The paid-media money path: the unlock, the refund and the buyer's charged purchases.
 *
 * These are extension functions on [AyerRepository] rather than members so the file that holds the
 * rest of the repository stops growing here. The public methods of the same name stay on the class
 * as one-expression forwarders, so every caller is unchanged and there is still one implementation
 * of each operation. Bodies moved verbatim; the only edits are the receiver on the declaration and
 * the dedent, and the forwarders cannot drift from the implementations because each one is a single
 * call.
 *
 * The class keeps ownership of the state these read: the feature flags, the platform API, the
 * bearer header, the Firestore service and the user DAO are internal members of [AyerRepository],
 * not copies.
 */

internal suspend fun AyerRepository.paidMediaUnlockProgressImpl(friendId: String, messageId: String): Float? =
    firestoreChatService.paidMediaUnlockProgress(friendId, messageId)

internal suspend fun AyerRepository.unlockPaidMediaImpl(friendId: String, messageId: String, stage: Int?, expectedPriceCoins: Int?): Result<PaidMediaStageContract> {
    if (!_featureFlags.value.paidMediaEnabled) {
        return Result.failure(AyerError(R.string.err_paid_content_paused))
    }
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_paid_content_requires_server))
    val bearer = getBearerHeader() ?: return Result.failure(IllegalStateException("مطلوب تسجيل الدخول أولاً."))
    val myUid = FirebaseAuth.getInstance().currentUser?.uid ?: userDao.getUserProfileSync()?.uid.orEmpty()
    if (myUid.isBlank() || friendId.isBlank()) {
        return Result.failure(AyerError(R.string.err_conversation_id_missing))
    }
    val chatId = firestoreChatService.privateChatId(myUid, friendId)
    return try {
        val res = api.unlockPaidMedia(
            bearer,
            UnlockPaidMediaRequestDto(chatId = chatId, messageId = messageId, stage = stage, expectedPriceCoins = expectedPriceCoins)
        )
        val body = res.body()
        if (res.isSuccessful && body != null) {
            _featureFlags.value = body.featureFlags
            applyAuthoritativeSummary(body.user, body.wallet, body.transactions)
            Result.success(
                PaidMediaStageContract(
                    stagePrices = body.stagePrices,
                    nextStagePriceCoins = body.nextStagePriceCoins,
                    deliveredStage = body.deliveredStage,
                    duplicate = body.duplicate,
                    chargedStages = body.chargedStages
                )
            )
        } else {
            // The server charges before it delivers, so a refused unlock can still have moved
            // coins. The body is read once here: `extractErrorInfo` would consume it, and the
            // numbers it may carry are the difference between "nothing was charged" and
            // "you paid and the picture did not arrive".
            val raw = runCatching { res.errorBody()?.string().orEmpty() }.getOrDefault("")
            val body = runCatching { JSONObject(raw) }.getOrNull()
            val code = body?.optString("error").orEmpty()
            val message = body?.optString("message").orEmpty()
                .ifBlank { context.getString(R.string.err_paid_content_payment_failed) }
            val chargedStages = body?.optInt("chargedStages", 0) ?: 0
            val chargedTotal = body?.optInt("chargedTotal", 0) ?: 0
            // The seller can raise the price after this bubble drew the old one. The refusal
            // carries the price the server will charge; without it the buyer retries a number
            // that no longer exists and is refused for ever.
            val newPriceCoins = body?.optInt("priceCoins", 0) ?: 0
            // The refusal publishes the same schedule a success does; without it the price on
            // screen stays stale after a refusal.
            val stagePrices = body?.optJSONArray("stagePrices")?.let { arr ->
                (0 until arr.length()).map { arr.optInt(it, 0) }
            }
            val nextStagePriceCoins = body?.optInt("nextStagePriceCoins", 0)?.takeIf { it > 0 }
            Result.failure(
                paidMediaUnlockFailure(
                    code = code,
                    message = message,
                    chargedStages = chargedStages,
                    chargedTotal = chargedTotal,
                    priceCoins = newPriceCoins,
                    stagePrices = stagePrices,
                    nextStagePriceCoins = nextStagePriceCoins,
                    fallback = { context.getString(R.string.err_paid_content_payment_failed) }
                )
            )
        }
    } catch (t: Throwable) {
        Result.failure(t)
    }
}

internal suspend fun AyerRepository.requestPaidMediaRefundImpl(friendId: String, messageId: String): Result<PaidMediaRefundOutcome> {
    if (!_featureFlags.value.paidMediaEnabled) {
        return Result.failure(AyerError(R.string.err_paid_content_paused))
    }
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_paid_content_requires_server))
    val bearer = getBearerHeader() ?: return Result.failure(IllegalStateException("مطلوب تسجيل الدخول أولاً."))
    val myUid = FirebaseAuth.getInstance().currentUser?.uid ?: userDao.getUserProfileSync()?.uid.orEmpty()
    if (myUid.isBlank() || friendId.isBlank()) {
        return Result.failure(AyerError(R.string.err_conversation_id_missing))
    }
    val chatId = firestoreChatService.privateChatId(myUid, friendId)
    return try {
        val res = api.requestPaidMediaRefund(
            bearer,
            PaidMediaRefundRequestDto(chatId = chatId, messageId = messageId)
        )
        val body = res.body()
        val sentence = body?.message?.takeIf { it.isNotBlank() }
        // Success is the server's status, not the presence of a sentence: a 200 with a blank
        // message used to become "refund request failed" for a buyer whose refund had paid out.
        val status = body?.status?.takeIf { it.isNotBlank() }
        if (res.isSuccessful && body != null && status != null) {
            Result.success(
                PaidMediaRefundOutcome(
                    status = status,
                    message = sentence ?: when (status.uppercase()) {
                        "REFUNDED" -> context.getString(R.string.vm_refund_done_fallback)
                        "PENDING" -> context.getString(R.string.vm_refund_review_fallback)
                        else -> context.getString(R.string.vm_refund_received_fallback)
                    },
                    requestId = body.requestId?.takeIf { it.isNotBlank() },
                    revocationComplete = body.revocation?.complete,
                    revocationRevoked = body.revocation?.revoked,
                    revocationError = body.revocation?.error?.takeIf { it.isNotBlank() },
                    refundedCoins = body.refundedCoins
                )
            )
        } else {
            // A 409 refusal carries the sentence in the error body, not the response body.
            Result.failure(
                IllegalStateException(
                    sentence ?: BackendPlatformApi.extractErrorMessage(res) {
                        context.getString(R.string.vm_refund_request_failed)
                    }
                )
            )
        }
    } catch (t: Throwable) {
        Result.failure(t)
    }
}

internal suspend fun AyerRepository.paidMediaChargedPurchasesImpl(): Result<List<PaidMediaChargedPurchase>> {
    if (!_featureFlags.value.paidMediaEnabled) {
        return Result.failure(AyerError(R.string.err_paid_content_paused))
    }
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_paid_content_requires_server))
    val bearer = getBearerHeader() ?: return Result.failure(IllegalStateException("مطلوب تسجيل الدخول أولاً."))
    return try {
        val res = api.getPaidMediaRecovery(bearer)
        val body = res.body()
        if (res.isSuccessful && body != null) {
            Result.success(
                body.purchases.orEmpty().mapNotNull { row ->
                    val chatId = row.chatId?.trim().orEmpty()
                    val messageId = row.messageId?.trim().orEmpty()
                    // A row that names nothing is not a purchase: it cannot be shown, and
                    // guessing what it meant would put an action on the wrong message.
                    if (chatId.isBlank() || messageId.isBlank()) {
                        null
                    } else {
                        PaidMediaChargedPurchase(
                            chatId = chatId,
                            messageId = messageId,
                            undeliveredCoins = row.undeliveredCoins ?: 0,
                            refunded = row.refunded == true
                        )
                    }
                }
            )
        } else {
            Result.failure(
                IllegalStateException(
                    BackendPlatformApi.extractErrorMessage(res) {
                        context.getString(R.string.vm_refund_request_failed)
                    }
                )
            )
        }
    } catch (t: Throwable) {
        Result.failure(t)
    }
}
