package com.example.util

import java.util.Locale

/**
 * The dollar value of a coin amount, or null when the rate is not known.
 *
 * The payout confirmation notice divided by a literal 250 while the payout route prices at
 * `coinsPerUsd` from /api/pricing, whose default is 100, so the figure the user was shown could be
 * off by two and a half times. The rate comes from the server or the notice shows no figure at
 * all: an invented rate is worse than a missing one.
 */
fun usdForCoins(coins: Int, coinsPerUsd: Int?): String? {
    if (coins <= 0 || coinsPerUsd == null || coinsPerUsd <= 0) return null
    return String.format(Locale.US, "%.2f", coins.toDouble() / coinsPerUsd.toDouble())
}
