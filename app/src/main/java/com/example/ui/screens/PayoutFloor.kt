package com.example.ui.screens

/**
 * The floor below which the payout dialog refuses a withdrawal, as the client applies it.
 *
 * `GET /api/pricing` publishes `minPayoutCoins`, and `PricingDtos` turns a missing or non-positive
 * value into `null`. [DEFAULT_PAYOUT_FLOOR_COINS] covers only that case. When the server did
 * publish a number it is used as published, because the dialog's error string quotes the same
 * number and the payout route refuses anything under it: a check against a different figure either
 * blocks a withdrawal the server would have paid or sends one it will refuse.
 */
internal fun payoutFloorCoins(publishedMinPayoutCoins: Int?): Int =
    publishedMinPayoutCoins?.takeIf { it > 0 } ?: DEFAULT_PAYOUT_FLOOR_COINS

/** The floor used only when the server published no `minPayoutCoins`. */
internal const val DEFAULT_PAYOUT_FLOOR_COINS = 500
