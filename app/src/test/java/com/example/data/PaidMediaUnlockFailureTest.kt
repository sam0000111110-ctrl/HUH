package com.example.data

import com.example.data.repository.AyerRepository
import com.example.data.repository.paidMediaUnlockFailure
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What a refused paid-media unlock is allowed to tell the buyer.
 *
 * The server's 409 STAGE_SEQUENCE carries `chargedStages` as the number of stages already paid, not
 * a new charge. Read as a charge, a refusal that moved nothing became "coins moved and the picture
 * did not arrive", with the refund affordance attached, for a tap that charged nothing.
 */
class PaidMediaUnlockFailureTest {

    @Test
    fun `a sequence refusal is not a charge without delivery`() {
        val failure = paidMediaUnlockFailure(
            code = "STAGE_SEQUENCE",
            message = "افتح المراحل بالترتيب",
            chargedStages = 2,
            chargedTotal = 0,
            priceCoins = 100,
            fallback = { "fallback" }
        )
        assertTrue(
            "STAGE_SEQUENCE with chargedStages > 0 must not become a charge failure, was $failure",
            failure is AyerRepository.PaidMediaStageOutOfSequence
        )
        assertEquals(2, (failure as AyerRepository.PaidMediaStageOutOfSequence).deliveredStage)
    }

    @Test
    fun `a staged charge that did land is still a charge without delivery`() {
        val failure = paidMediaUnlockFailure(
            code = "",
            message = "تعذر تسليم الصورة",
            chargedStages = 1,
            chargedTotal = 0,
            priceCoins = 100,
            fallback = { "fallback" }
        )
        assertTrue(failure is AyerRepository.PaidMediaChargeWithoutDelivery)
    }

    @Test
    fun `a price change is still a price change`() {
        val failure = paidMediaUnlockFailure(
            code = "PRICE_CHANGED",
            message = "تغير السعر",
            chargedStages = 0,
            chargedTotal = 0,
            priceCoins = 120,
            fallback = { "fallback" }
        )
        assertTrue(failure is AyerRepository.PaidMediaPriceChanged)
        assertEquals(120, (failure as AyerRepository.PaidMediaPriceChanged).newPriceCoins)
    }
}
