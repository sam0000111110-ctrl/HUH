package com.example.ui

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The call-log path used to append the log locally and send it without the direct-message gate,
 * dropping the result. These are the cases that were wrong, in the order they happen.
 */
class CallLogAppendTest {

    @Test
    fun a_refused_gate_sends_nothing_and_appends_nothing() {
        assertEquals(CallLogPlan.REFUSED_BY_GATE, planCallLogAppend(gateAllowed = false, sendSucceeded = null))
    }

    @Test
    fun a_message_the_server_refuses_is_not_shown() {
        assertEquals(CallLogPlan.SEND_FAILED, planCallLogAppend(gateAllowed = true, sendSucceeded = false))
    }

    @Test
    fun an_accepted_message_is_appended() {
        assertEquals(CallLogPlan.APPEND, planCallLogAppend(gateAllowed = true, sendSucceeded = true))
    }

    @Test
    fun a_refused_gate_wins_over_any_send_result() {
        // The ordering bug: a log could be appended for a message the gate never allowed.
        assertEquals(CallLogPlan.REFUSED_BY_GATE, planCallLogAppend(gateAllowed = false, sendSucceeded = true))
    }
}
