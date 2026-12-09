package com.example.ui.screens

/**
 * Which sentence a verified Play purchase earns.
 *
 * The server's answer says more than "coins were added": a token it has already credited adds
 * nothing, and coins that settled an outstanding balance leave the wallet where it was. Deciding
 * the sentence here, from the flags, keeps the wording testable without driving the billing
 * callback that a unit test cannot reach.
 */
internal enum class PlayCreditNotice { ALREADY_CREDITED, DEBT_SETTLED, BONUS, ADDED, NOTHING_ADDED }

internal fun playCreditNotice(
    creditedCoins: Int,
    firstPurchaseBonusCoins: Int,
    alreadyCredited: Boolean,
    duplicate: Boolean,
    debtSettled: Int
): PlayCreditNotice = when {
    // The server says this token was already credited: saying "coins added" would be a false claim
    // about the buyer's balance.
    alreadyCredited || duplicate -> PlayCreditNotice.ALREADY_CREDITED
    // Coins that went against a debt did not raise the wallet balance.
    debtSettled > 0 -> PlayCreditNotice.DEBT_SETTLED
    firstPurchaseBonusCoins > 0 -> PlayCreditNotice.BONUS
    creditedCoins > 0 -> PlayCreditNotice.ADDED
    // No flags and no coins: the answer credited nothing, and "0 coins added" is the same false
    // claim in a quieter voice. This is the case the notice exists for.
    else -> PlayCreditNotice.NOTHING_ADDED
}
