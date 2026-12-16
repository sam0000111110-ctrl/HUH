package com.example.data.repository

import com.example.R
import com.example.data.AyerError
import com.example.data.spendFailure
import com.example.data.model.CoinPackage
import com.example.data.model.PointTransaction
import com.example.data.remote.BackendPlatformApi
import com.example.data.remote.MissionRewardRequestDto


/**
 * Wallet and coins: the transaction history, the daily mission and milestone rewards, the coin
 * balance the backend reports, the point ledger writes, and the coin packages on offer.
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
 * One page of transactions older than the given row, for the history list's "load older".
 * Failure is returned rather than swallowed: the screen has to tell "no more history" apart
 * from "that page did not load".
 */
internal suspend fun AyerRepository.transactionsBeforeImpl(beforeTimestamp: Long, beforeId: Long): Result<List<PointTransaction>> =
    runCatching { transactionDao.getTransactionsBefore(beforeTimestamp, beforeId) }

internal suspend fun AyerRepository.claimDailyMissionRewardImpl(missionId: String): Boolean {
    if (!_featureFlags.value.missionRewardsEnabled) return false
    val currentMissions = _dailyMissions.value
    val target = currentMissions.find { it.id == missionId } ?: return false
    if (!target.isCompleted || target.isClaimed) return false

    val api = platformApi ?: return false
    val bearer = getBearerHeader() ?: return false
    val res = runCatching {
        api.claimMissionReward(bearer, MissionRewardRequestDto(missionId = missionId), getInstallDeviceIdHash())
    }.getOrNull() ?: return false

    if (res.isSuccessful && res.body() != null) {
        applyAuthoritativeSummary(wallet = res.body()!!.wallet)
        refreshWalletFromBackend()
        _dailyMissions.value = currentMissions.map {
            if (it.id == missionId) it.copy(isClaimed = true) else it
        }
        val currentEng = _engagementState.value
        _engagementState.value = currentEng.copy(
            todayEngagementPoints = currentEng.todayEngagementPoints + res.body()!!.creditedCoins
        )
        return true
    }
    return false
}

internal suspend fun AyerRepository.claimDailyMilestoneRewardImpl(): Boolean {
    // Server-side verifiable missions only (WP-1 A1): unverified milestone minting is permanently disabled
    return false
}
/**
 * Buys a profile boost. Returns the new expiry, or the server's own message when the
 * balance is short. The price is the server's; the amount here is only what the UI showed.
 */
internal suspend fun AyerRepository.purchaseProfileBoostImpl(amountCoins: Int): Result<Long> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_buy_requires_finance_server))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required_first))
    return try {
        val res = api.buyProfileBoost(
            bearer,
            com.example.data.remote.BoostPurchaseRequestDto(
                amount = amountCoins,
                idempotencyKey = "boost_${java.util.UUID.randomUUID()}"
            )
        )
        if (res.isSuccessful && res.body() != null) {
            refreshWalletFromBackend()
            Result.success(res.body()!!.boostedUntilMs)
        } else {
            // A short balance is the one refusal with an action behind it: the caller opens
            // the store instead of showing a dead end.
            val (code, message) = BackendPlatformApi.extractErrorInfo(res) { context.getString(R.string.err_boost_activate_failed) }
            Result.failure(spendFailure(code, message) { context.getString(R.string.err_boost_activate_failed) })
        }
    } catch (t: Throwable) {
        Result.failure(IllegalStateException(t.localizedMessage ?: "تعذر الاتصال بالخادم المالي."))
    }
}

internal suspend fun AyerRepository.claimDailyRewardResultImpl(): Result<Int> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_daily_bonus_requires_server))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required_first))
    return try {
        val res = api.claimDailyBonus(bearer, getInstallDeviceIdHash())
        if (res.isSuccessful && res.body() != null) {
            val credited = res.body()!!.creditedCoins
            refreshWalletFromBackend()
            Result.success(credited)
        } else {
            Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_daily_bonus_already_claimed) }))
        }
    } catch (t: Throwable) {
        Result.failure(IllegalStateException(t.localizedMessage ?: "تعذر الاتصال بالخادم"))
    }
}

internal suspend fun AyerRepository.adjustPointsImpl(delta: Int) {
    if (delta >= 0) return // Zero unverified local point minting allowed
    val user = userDao.getUserProfileSync() ?: return
    if (user.pointsBalance + delta >= 0) {
        // H71: spend against the row that was just read, not the one the DAO used to assume.
        userDao.adjustPoints(delta, user.id)
    }
}

internal suspend fun AyerRepository.addTransactionImpl(title: String, type: String, amount: Int) {
    transactionDao.insertTransaction(
        PointTransaction(
            type = type,
            amount = amount,
            description = title
        )
    )
}

internal fun AyerRepository.getAvailableCoinPackagesImpl(): List<CoinPackage> {
    return listOf(
        CoinPackage("pkg_100", coins = 100, bonusCoins = 10, priceUsd = 0.99, productId = "ayer_coins_100"),
        CoinPackage("pkg_550", coins = 550, bonusCoins = 65, priceUsd = 4.99, isPopular = true, tag = "الأكثر طلباً", tagRes = R.string.pkg_tag_popular, productId = "ayer_coins_550"),
        CoinPackage("pkg_1200", coins = 1200, bonusCoins = 200, priceUsd = 9.99, tag = "توفير 20%", tagRes = R.string.pkg_tag_save20, productId = "ayer_coins_1200"),
        CoinPackage("pkg_3000", coins = 3000, bonusCoins = 600, priceUsd = 24.99, tag = "باقة التميز", tagRes = R.string.pkg_tag_premium, productId = "ayer_coins_3000"),
        CoinPackage("pkg_7500", coins = 7500, bonusCoins = 1800, priceUsd = 59.99, tag = "باقة كبار الشخصيات VIP", tagRes = R.string.pkg_tag_vip, productId = "ayer_coins_7500")
    )
}
