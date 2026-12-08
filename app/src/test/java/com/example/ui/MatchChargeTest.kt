package com.example.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * H146: the match screen shows the charge the server reported and the part of it that came back,
 * and shows nothing where the server said nothing. This pins the mapping that decides those two
 * lines, which is the part of the decision that does not need Compose to run.
 */
class MatchChargeTest {

    @Test
    fun `an absent charge stays absent so the screen shows no price`() {
        val charge = MatchCharge()
        assertNull(charge.chargedCoins)
        assertNull(charge.genderFilterApplied)
        assertNull(charge.refundedLineCoins)
    }

    @Test
    fun `a filter that applied shows the charge and no refund line`() {
        val charge = MatchCharge(chargedCoins = 7, genderFilterApplied = true, refundedCoins = 0)
        assertEquals(7, charge.chargedCoins)
        assertNull(charge.refundedLineCoins)
    }

    @Test
    fun `a filter that could not apply shows the refund the server sent`() {
        val charge = MatchCharge(chargedCoins = 7, genderFilterApplied = false, refundedCoins = 2)
        assertEquals(7, charge.chargedCoins)
        assertEquals(false, charge.genderFilterApplied)
        assertEquals(2, charge.refundedLineCoins)
    }

    @Test
    fun `a refund the server did not send is not invented from the charge`() {
        val charge = MatchCharge(chargedCoins = 7, genderFilterApplied = false, refundedCoins = null)
        assertEquals(7, charge.chargedCoins)
        assertNull(charge.refundedLineCoins)
    }

    @Test
    fun `a refund of nothing is not a refund`() {
        assertNull(MatchCharge(chargedCoins = 7, refundedCoins = -2).refundedLineCoins)
    }
}
