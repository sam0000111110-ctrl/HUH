package com.example.ui

import com.example.data.repository.AyerRepository
import com.example.data.repository.AyerRepository.Companion.paidMediaNextCharge
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The buyer's balance is compared with a number the app must not invent. The server publishes the
 * schedule it charges from; these are the amounts that schedule produces for the two gestures.
 */
class PaidMediaNextChargeTest {

    private fun contract(deliveredStage: Int) = AyerRepository.PaidMediaStageContract(
        stagePrices = listOf(25, 50, 75, 100),
        nextStagePriceCoins = if (deliveredStage < 4) listOf(25, 50, 75, 100)[deliveredStage] else null,
        deliveredStage = deliveredStage
    )

    @Test
    fun `the open-everything button is charged only what is still unpaid`() {
        assertEquals(
            "one stage of 100 is already paid, so the button takes 75",
            75,
            paidMediaNextCharge(totalPriceCoins = 100, stage = null, contract = contract(deliveredStage = 1))
        )
    }

    @Test
    fun `a swipe takes that stage's slice, not the running total`() {
        assertEquals(
            "stage 2 of a 100-coin image costs the 25 between 25 and 50",
            25,
            paidMediaNextCharge(totalPriceCoins = 100, stage = 2, contract = contract(deliveredStage = 1))
        )
    }

    @Test
    fun `without a published schedule the whole price is the charge`() {
        assertEquals(
            "an image sent before staged renditions charges once, in full",
            100,
            paidMediaNextCharge(totalPriceCoins = 100, stage = null, contract = null)
        )
    }
}
