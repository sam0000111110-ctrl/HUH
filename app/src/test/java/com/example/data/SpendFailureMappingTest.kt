package com.example.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

// A short balance is the one spend refusal with an action behind it. The mapping from the server's
// code to the exception the UI branches on is the load-bearing part: get it wrong and the user sees
// a dead end where the store should open.
class SpendFailureMappingTest {

    @Test
    fun `a short balance becomes the exception that opens the store`() {
        val err = spendFailure(InsufficientCoinsException.CODE, "رصيدك لا يكفي", { "fallback" })
        assertTrue(err is InsufficientCoinsException)
        assertEquals("رصيدك لا يكفي", err.message)
    }

    @Test
    fun `the server code is matched regardless of case`() {
        val err = spendFailure("insufficient_coins", "short", { "fallback" })
        assertTrue(err is InsufficientCoinsException)
    }

    @Test
    fun `any other refusal stays a plain failure with the server sentence`() {
        val err = spendFailure("RATE_LIMITED", "بسرعة شوية", { "fallback" })
        assertFalse(err is InsufficientCoinsException)
        assertEquals("بسرعة شوية", err.message)
    }

    @Test
    fun `an empty server sentence falls back to the app's own text`() {
        val err = spendFailure("", "", { "تعذر إتمام العملية" })
        assertEquals("تعذر إتمام العملية", err.message)
    }
}
