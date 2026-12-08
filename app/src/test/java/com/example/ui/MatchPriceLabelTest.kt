package com.example.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * H158: every number the user sees comes from what the server published, and where it published
 * nothing the screen says nothing. These tests pin the second half - that absence and zero produce
 * no text at all - so a later helpful default cannot creep back in.
 */
class MatchPriceLabelTest {

    @Test
    fun `a published price is shown with the coin glyph`() {
        assertEquals("7🪙", coinPriceLabel(7))
        assertEquals("+2🪙", coinSurchargeLabel(2))
    }

    @Test
    fun `a price the server did not publish shows nothing`() {
        assertNull(coinPriceLabel(null))
        assertNull(coinSurchargeLabel(null))
    }

    @Test
    fun `a zero price shows nothing rather than a zero`() {
        assertNull(coinPriceLabel(0))
        assertNull(coinSurchargeLabel(0))
    }

    @Test
    fun `a negative figure is not a price`() {
        assertNull(coinPriceLabel(-3))
        assertNull(coinSurchargeLabel(-3))
    }
}
