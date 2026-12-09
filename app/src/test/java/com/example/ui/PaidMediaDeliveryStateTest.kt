package com.example.ui

import com.example.ui.screens.PaidMediaDeliveryState
import com.example.ui.screens.paidMediaDeliveryState
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The buyer paid for these pixels. If the delivered link fails, the bubble has to say so and offer
 * a retry; an empty box reads as "the app ate my purchase".
 */
class PaidMediaDeliveryStateTest {

    @Test
    fun `a load that failed is a failed state, not a shown one`() {
        assertEquals(
            PaidMediaDeliveryState.FAILED,
            paidMediaDeliveryState(hasModel = true, loadFinished = true, loadFailed = true)
        )
    }

    @Test
    fun `a load still running is loading, not failed`() {
        assertEquals(
            PaidMediaDeliveryState.LOADING,
            paidMediaDeliveryState(hasModel = true, loadFinished = false, loadFailed = false)
        )
    }

    @Test
    fun `a finished load is shown`() {
        assertEquals(
            PaidMediaDeliveryState.SHOWN,
            paidMediaDeliveryState(hasModel = true, loadFinished = true, loadFailed = false)
        )
    }

    @Test
    fun `no delivered model at all is failed`() {
        assertEquals(
            PaidMediaDeliveryState.FAILED,
            paidMediaDeliveryState(hasModel = false, loadFinished = false, loadFailed = false)
        )
    }

    @Test
    fun `a retry that failed again on the same url is terminal, not retryable`() {
        assertEquals(
            PaidMediaDeliveryState.UNAVAILABLE,
            paidMediaDeliveryState(
                hasModel = true, loadFinished = true, loadFailed = true, failedAttempts = 2
            )
        )
    }

    @Test
    fun `the first failure still offers a retry`() {
        assertEquals(
            PaidMediaDeliveryState.FAILED,
            paidMediaDeliveryState(
                hasModel = true, loadFinished = true, loadFailed = true, failedAttempts = 1
            )
        )
    }

    @Test
    fun `no delivered model whose retries have run out is terminal too`() {
        assertEquals(
            PaidMediaDeliveryState.UNAVAILABLE,
            paidMediaDeliveryState(
                hasModel = false, loadFinished = false, loadFailed = false, failedAttempts = 2
            )
        )
    }
}
