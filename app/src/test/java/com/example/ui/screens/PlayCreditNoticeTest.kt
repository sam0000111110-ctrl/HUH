package com.example.ui.screens

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * A verified purchase says what it did, not what a purchase usually does.
 *
 * A token the server already credited adds nothing, and coins that settled a debt do not raise the
 * wallet balance. Both used to be announced as "coins added".
 */
class PlayCreditNoticeTest {

    @Test
    fun `an already credited token does not claim coins were added`() {
        assertEquals(
            PlayCreditNotice.ALREADY_CREDITED,
            playCreditNotice(
                creditedCoins = 100,
                firstPurchaseBonusCoins = 0,
                alreadyCredited = true,
                duplicate = false,
                debtSettled = 0
            )
        )
    }

    @Test
    fun `a duplicate answer is the same state as already credited`() {
        assertEquals(
            PlayCreditNotice.ALREADY_CREDITED,
            playCreditNotice(
                creditedCoins = 0,
                firstPurchaseBonusCoins = 0,
                alreadyCredited = false,
                duplicate = true,
                debtSettled = 0
            )
        )
    }

    @Test
    fun `coins that settled a debt are not a wallet rise`() {
        assertEquals(
            PlayCreditNotice.DEBT_SETTLED,
            playCreditNotice(
                creditedCoins = 100,
                firstPurchaseBonusCoins = 0,
                alreadyCredited = false,
                duplicate = false,
                debtSettled = 60
            )
        )
    }

    @Test
    fun `a first purchase bonus is still its own sentence`() {
        assertEquals(
            PlayCreditNotice.BONUS,
            playCreditNotice(
                creditedCoins = 100,
                firstPurchaseBonusCoins = 50,
                alreadyCredited = false,
                duplicate = false,
                debtSettled = 0
            )
        )
    }

    @Test
    fun `a credit of nothing says nothing was added`() {
        // Every flag false and no coins: the answer the notice exists to survive. It used to fall
        // through to the plain sentence and read "coins added: 0".
        assertEquals(
            PlayCreditNotice.NOTHING_ADDED,
            playCreditNotice(
                creditedCoins = 0,
                firstPurchaseBonusCoins = 0,
                alreadyCredited = false,
                duplicate = false,
                debtSettled = 0
            )
        )
    }

    @Test
    fun `a plain credit is added`() {
        assertEquals(
            PlayCreditNotice.ADDED,
            playCreditNotice(
                creditedCoins = 100,
                firstPurchaseBonusCoins = 0,
                alreadyCredited = false,
                duplicate = false,
                debtSettled = 0
            )
        )
    }
}
