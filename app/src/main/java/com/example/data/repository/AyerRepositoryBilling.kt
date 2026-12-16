package com.example.data.repository

import com.example.R
import com.example.data.AyerError
import com.example.data.remote.BackendPlatformApi
import com.example.data.remote.VerifyPlayPurchaseRequestDto
import com.example.data.remote.VerifyPlaySubscriptionRequestDto
import com.example.data.repository.AyerRepository.PlayPurchaseCredit
import com.example.data.repository.AyerRepository.PlaySubscriptionGrant


/**
 * Billing: the Play purchase verification paths, the subscription check, and the profile boost a
 * purchase buys.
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

/**
 * Sends a subscription receipt to the server. The app never grants a membership itself:
 * the server verifies the receipt with Google, credits the allowance once per paid period,
 * and answers with the state the store should show.
 */
internal suspend fun AyerRepository.verifyPlaySubscriptionImpl(
    productId: String,
    purchaseToken: String,
    orderId: String?
): Result<PlaySubscriptionGrant> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_subscription_requires_server))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_google_subscription))
    return try {
        val res = api.verifyPlaySubscription(
            bearer,
            VerifyPlaySubscriptionRequestDto(
                packageName = context.packageName,
                productId = productId,
                purchaseToken = purchaseToken,
                orderId = orderId
            )
        )
        if (res.isSuccessful && res.body() != null) {
            val body = res.body()!!
            body.subscription?.let { _subscriptionStatus.value = it }
            refreshWalletFromBackend()
            Result.success(PlaySubscriptionGrant(body.active, body.creditedCoins, body.state, body.subscription))
        } else {
            Result.failure(
                IllegalStateException(
                    BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_subscription_confirm_failed) }
                )
            )
        }
    } catch (t: Throwable) {
        Result.failure(t)
    }
}

internal suspend fun AyerRepository.verifyAndCreditPlayPurchaseImpl(
    productId: String,
    purchaseToken: String,
    orderId: String?
): Result<PlayPurchaseCredit> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_coins_require_server))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_google_purchase))
    return try {
        val res = api.verifyPlayPurchase(
            bearer,
            VerifyPlayPurchaseRequestDto(
                packageName = context.packageName,
                productId = productId,
                purchaseToken = purchaseToken,
                orderId = orderId
            )
        )
        if (res.isSuccessful && res.body() != null) {
            val body = res.body()!!
            refreshWalletFromBackend()
            Result.success(
                PlayPurchaseCredit(
                    creditedCoins = body.creditedCoins,
                    firstPurchaseBonusCoins = body.firstPurchaseBonusCoins,
                    alreadyCredited = body.alreadyCredited,
                    duplicate = body.duplicate,
                    debtSettled = body.debtSettled
                )
            )
        } else {
            Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_purchase_verify_failed) }))
        }
    } catch (t: Throwable) {
        Result.failure(IllegalStateException(t.localizedMessage ?: "تعذر الاتصال بخادم التحقق المالي."))
    }
}
/**
 * The name the buyer's own profile document carries. It is the only name a stream line may be
 * posted under, and null means the gift must not be charged: the line it pays for could never
 * appear.
 */
internal suspend fun AyerRepository.ownDisplayNameForPublishImpl(): String? = firestoreChatService.fetchOwnDisplayName()
