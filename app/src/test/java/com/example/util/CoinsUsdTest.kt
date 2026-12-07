package com.example.util

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The payout notice divided coins by a literal 250 while the route prices at `coinsPerUsd`, whose
 * default is 100. These pin the figure to the server's rate, and pin that no rate means no figure.
 */
class CoinsUsdTest {

    @Test
    fun `the dollar figure follows the server's rate`() {
        assertEquals("10.00", usdForCoins(1_000, 100))
        assertEquals("4.00", usdForCoins(1_000, 250))
        assertEquals("2.50", usdForCoins(250, 100))
    }

    @Test
    fun `an unknown rate produces no figure at all`() {
        assertNull("a missing rate must not be replaced by a guess", usdForCoins(1_000, null))
        assertNull(usdForCoins(1_000, 0))
        assertNull(usdForCoins(1_000, -5))
    }

    @Test
    fun `a non-positive amount produces no figure`() {
        assertNull(usdForCoins(0, 100))
        assertNull(usdForCoins(-10, 100))
    }
}
