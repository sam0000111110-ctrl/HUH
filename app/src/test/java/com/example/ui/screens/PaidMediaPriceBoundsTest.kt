package com.example.ui.screens

import com.example.ui.MAX_PAID_VIDEO_PRICE_COINS
import com.example.ui.MIN_PAID_VIDEO_PRICE_COINS
import com.example.ui.isFirestorePermissionDenied
import com.example.ui.isPriceWindowRefusal
import com.example.ui.paidMediaPriceBounds
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * H31. The dialog priced a paid video by the chat-media window (1..1000). The video's own window is
 * 50..600, enforced when the listing is written and again at unlock, so a price outside it listed a
 * clip every buyer's unlock would refuse.
 */
class PaidMediaPriceBoundsTest {

    @Test
    fun aVideoIsPricedByTheVideosOwnWindow() {
        assertEquals(MIN_PAID_VIDEO_PRICE_COINS..MAX_PAID_VIDEO_PRICE_COINS, paidMediaPriceBounds(isVideo = true))
        assertEquals(50, paidMediaPriceOrNull("50", paidMediaPriceBounds(isVideo = true)) ?: -1)
        assertEquals(600, paidMediaPriceOrNull("600", paidMediaPriceBounds(isVideo = true)) ?: -1)
        assertNull(paidMediaPriceOrNull("10", paidMediaPriceBounds(isVideo = true)))
        assertNull(paidMediaPriceOrNull("700", paidMediaPriceBounds(isVideo = true)))
    }

    @Test
    fun anImageKeepsTheChatMediaWindow() {
        assertEquals(1..1000, paidMediaPriceBounds(isVideo = false))
        assertEquals(10, paidMediaPriceOrNull("10", paidMediaPriceBounds(isVideo = false)) ?: -1)
        assertEquals(1000, paidMediaPriceOrNull("1000", paidMediaPriceBounds(isVideo = false)) ?: -1)
        assertNull(paidMediaPriceOrNull("1001", paidMediaPriceBounds(isVideo = false)))
        assertNull(paidMediaPriceOrNull("0", paidMediaPriceBounds(isVideo = false)))
    }

    @Test
    fun aRefusedWriteReadsAsAPriceRefusal() {
        assertTrue(
            isFirestorePermissionDenied(
                RuntimeException("PERMISSION_DENIED: Missing or insufficient permissions.")
            )
        )
        assertTrue(
            isFirestorePermissionDenied(
                IllegalStateException("send failed", RuntimeException("Missing or insufficient permissions"))
            )
        )
        assertFalse(isFirestorePermissionDenied(RuntimeException("UNAVAILABLE: backend unavailable")))
        assertFalse(isFirestorePermissionDenied(null))
    }

    @Test
    fun onlyAPriceOutsideTheWindowIsReportedAsAPriceProblem() {
        val denied = RuntimeException("PERMISSION_DENIED: Missing or insufficient permissions.")
        val window = paidMediaPriceBounds(isVideo = true)
        // The seller typed 10 and the write was refused: that is the price window saying no.
        assertTrue(isPriceWindowRefusal(denied, requestedPrice = 10, bounds = window))
        // The seller typed a price inside the window and the write was refused: that is a real
        // permission failure, and telling them to change the price sends them to the wrong place.
        assertFalse(isPriceWindowRefusal(denied, requestedPrice = 100, bounds = window))
        // A refusal that is not a permission-denied is never a price problem.
        assertFalse(isPriceWindowRefusal(RuntimeException("UNAVAILABLE"), requestedPrice = 10, bounds = window))
    }
}
