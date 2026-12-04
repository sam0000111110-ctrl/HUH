package com.example.data.remote

import androidx.annotation.Keep
import com.squareup.moshi.JsonClass

/**
 * The VIP monthly subscription, as the server publishes it.
 *
 * `enabled` is the server's answer, not the app's: until the Play Console subscription exists
 * the server reports it off and the store hides the card, rather than showing a button that
 * fails at the Play sheet. `coinsPerPeriod` and `priceUsd` come from the same server constants
 * that grant and charge, so the card cannot promise an allowance the server will not give.
 */
@Keep
@JsonClass(generateAdapter = true)
data class SubscriptionPlanDto(
    val enabled: Boolean = false,
    val planId: String = "",
    val productId: String = "",
    val basePlanId: String = "",
    val titleAr: String = "",
    val titleEn: String = "",
    val priceUsd: Double = 0.0,
    val periodDays: Int = 0,
    val coinsPerPeriod: Int = 0,
    val includesMonthlyBoost: Boolean = false,
    val badge: String = ""
)

/** The account's own membership state. `activeUntilMs` is the paid period's end. */
@Keep
@JsonClass(generateAdapter = true)
data class SubscriptionStatusDto(
    val active: Boolean = false,
    val planId: String? = null,
    val productId: String? = null,
    val activeUntilMs: Long = 0,
    val autoRenewing: Boolean = false,
    val badge: String? = null,
    val coinsPerPeriod: Int = 0,
    val includesMonthlyBoost: Boolean = false
)

@Keep
@JsonClass(generateAdapter = true)
data class VerifyPlaySubscriptionRequestDto(
    val packageName: String,
    val productId: String,
    val purchaseToken: String,
    val orderId: String? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class VerifyPlaySubscriptionResponseDto(
    val active: Boolean = false,
    val state: String? = null,
    val creditedCoins: Int = 0,
    val duplicate: Boolean = false,
    val acknowledged: Boolean = false,
    val subscription: SubscriptionStatusDto? = null
)
