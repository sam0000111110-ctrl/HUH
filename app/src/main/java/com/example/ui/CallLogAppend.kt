package com.example.ui

/**
 * What a call log does after the direct-message gate and after the send.
 *
 * Both halves of the old bug live in this decision: the log was appended to the local list before
 * anything was sent, and the send went out without the gate every other send uses, with its result
 * dropped. Kept pure so the two things that were wrong can be asserted without a coroutine or a
 * Firebase seam.
 */
enum class CallLogPlan {
    /** The gate refused. Nothing is sent and nothing is appended; the gate set its own notice. */
    REFUSED_BY_GATE,

    /** The gate allowed and the server did not accept the message: no append, send-failure notice. */
    SEND_FAILED,

    /** Sent and accepted: append the log to the local list. */
    APPEND
}

/**
 * [sendSucceeded] is null when no send was attempted, which is every case where the gate refused.
 * A gate refusal wins even if a caller passes a success it should not have: nothing is shown for a
 * message that was never gated.
 */
fun planCallLogAppend(gateAllowed: Boolean, sendSucceeded: Boolean?): CallLogPlan = when {
    !gateAllowed -> CallLogPlan.REFUSED_BY_GATE
    sendSucceeded == true -> CallLogPlan.APPEND
    else -> CallLogPlan.SEND_FAILED
}
