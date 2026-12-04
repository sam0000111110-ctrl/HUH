package com.example.data.remote

import com.squareup.moshi.JsonClass

/**
 * `GET /api/pricing`: the prices the server will actually charge. The app shows these instead
 * of its own constants, so a display price cannot drift from a charged one.
 */
@JsonClass(generateAdapter = true)
data class PricingDto(
    val matchCosts: Map<String, Int> = emptyMap(),
    val matchFilterSurcharge: Int = 0,
    val callCoinsPerMinute: Int = 0,
    val dailyBonusCoins: Int = 0,
    val dailyFreeRewardCapCoins: Int = 0,
    val minPayoutCoins: Int = 0,
    val coinsPerUsd: Int = 0,
    val commissions: CommissionDto = CommissionDto(),
    val subscription: SubscriptionPlanDto? = null
)

@JsonClass(generateAdapter = true)
data class CommissionDto(
    val hostCommissionPercent: Int = 0,
    val agentCommissionPercent: Int = 0,
    val platformCommissionPercent: Int = 0,
    val minPlatformPercent: Int = 0
)

/**
 * The server price list as the UI uses it. `null` fields mean "the server did not answer",
 * and the caller falls back to the bundled constants rather than showing a zero price.
 */
data class ServerPricing(
    val matchCosts: Map<String, Int>,
    val matchFilterSurcharge: Int,
    val callCoinsPerMinute: Int?,
    val dailyBonusCoins: Int?,
    val minPayoutCoins: Int?,
    val coinsPerUsd: Int?,
    // The VIP plan, or null when the server has the subscription switched off.
    val subscription: SubscriptionPlanDto? = null
) {
    /** Price of one match, or null when the server did not publish this type. */
    fun matchCost(chatType: String, hasGenderFilter: Boolean, hasCountryFilter: Boolean): Int? {
        val base = matchCosts[chatType.uppercase()] ?: return null
        var cost = base
        if (hasGenderFilter) cost += matchFilterSurcharge
        if (hasCountryFilter) cost += matchFilterSurcharge
        return cost
    }
}

fun PricingDto.toServerPricing(): ServerPricing? {
    if (matchCosts.isEmpty()) return null
    return ServerPricing(
        matchCosts = matchCosts.mapKeys { it.key.uppercase() },
        matchFilterSurcharge = matchFilterSurcharge.coerceAtLeast(0),
        callCoinsPerMinute = callCoinsPerMinute.takeIf { it > 0 },
        dailyBonusCoins = dailyBonusCoins.takeIf { it > 0 },
        minPayoutCoins = minPayoutCoins.takeIf { it > 0 },
        coinsPerUsd = coinsPerUsd.takeIf { it > 0 },
        subscription = subscription?.takeIf { it.enabled }
    )
}
