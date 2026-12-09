package com.example.ui.screens

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The payout dialog quotes the published floor in its error, prefills the amount field from it and
 * refuses anything below it. Those three have to be one number: the server pays at
 * `minPayoutCoins`, so a client check against the old literal either stops a withdrawal the server
 * would accept or sends one it refuses while the error names a floor it does enforce.
 */
class PayoutFloorTest {

    @Test
    fun thePublishedFloorIsUsedAsPublished() {
        assertEquals(800, payoutFloorCoins(800))
        assertEquals(300, payoutFloorCoins(300))
        assertEquals(500, payoutFloorCoins(500))
    }

    @Test
    fun theFallbackAppliesOnlyWhenTheServerPublishedNothing() {
        assertEquals(DEFAULT_PAYOUT_FLOOR_COINS, payoutFloorCoins(null))
        // A zero or negative figure is the same as no figure: it would let any amount through.
        assertEquals(DEFAULT_PAYOUT_FLOOR_COINS, payoutFloorCoins(0))
        assertEquals(DEFAULT_PAYOUT_FLOOR_COINS, payoutFloorCoins(-5))
    }
}
