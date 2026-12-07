package com.example.ui.screens

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * H129: the report dialog's bridge must answer, and an expiry must be visible.
 *
 * A timeout and a refusal both read as "not sent" on screen, which is right for the person
 * reporting. The difference only matters afterwards, when somebody asks why no report arrived.
 */
class StreamReportBridgeTest {

    @Test
    fun theCallbacksAnswerIsTheAnswer() = runTest {
        val sent = awaitStreamReport(timeoutMs = 1_000L) { onResult -> onResult(true) }
        assertTrue(sent)
    }

    @Test
    fun aRefusalIsFalseAndIsNotATimeout() = runTest {
        var expiries = 0
        val sent = awaitStreamReport(timeoutMs = 1_000L, onTimeout = { expiries++ }) { onResult ->
            onResult(false)
        }
        assertFalse(sent)
        assertEquals("a refusal is not an expiry", 0, expiries)
    }

    @Test
    fun anExpiredBridgeAnswersFalseAndReportsTheExpiry() = runTest {
        var expiries = 0
        val sent = awaitStreamReport(timeoutMs = 15_000L, onTimeout = { expiries++ }) {
            // The ViewModel's scope was cancelled, so the callback never fires.
        }
        assertFalse(sent)
        assertEquals("the expiry has to be visible", 1, expiries)
    }
}
