package com.example.calls

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The engine used to expose a boolean, and no screen read it: a viewer whose token expired sat on
 * "Connecting to host..." with no error and no retry. These tests pin the rules behind the state
 * that replaces it, including the one that matters for a takedown: a stream the server ended is
 * never offered as retryable.
 */
class LiveConnectionStateTest {

    @Test
    fun `a stream the server ended is not retryable`() {
        val state = LiveConnectionState.Disconnected(
            LiveConnectionRules.classifyDisconnect(null, "STREAM_TAKEDOWN"),
            canRetry = false
        )
        assertEquals(LiveDisconnectReason.STREAM_ENDED, state.reason)
        assertFalse(LiveConnectionRules.canRetry(state))
    }

    @Test
    fun `a moderation reason reads as the stream ending, not as the host leaving`() {
        assertEquals(LiveDisconnectReason.STREAM_ENDED, LiveConnectionRules.classifyDisconnect(null, "ADMIN_CONFIRMED_MODERATION_VIOLATION"))
        assertEquals(LiveDisconnectReason.STREAM_ENDED, LiveConnectionRules.classifyDisconnect(null, "content removed by a moderator"))
        assertEquals(LiveDisconnectReason.HOST_ENDED, LiveConnectionRules.classifyDisconnect(null, "HOST_LEFT"))
    }

    @Test
    fun `an expired credential is its own reason, because a fresh token is the way back`() {
        assertEquals(LiveDisconnectReason.TOKEN_EXPIRED, LiveConnectionRules.classifyDisconnect("token expired"))
        assertEquals(LiveDisconnectReason.TOKEN_EXPIRED, LiveConnectionRules.classifyDisconnect("Unauthorized: 401"))
        assertEquals(LiveDisconnectReason.NETWORK_LOST, LiveConnectionRules.classifyDisconnect("connection lost"))
        assertEquals(LiveDisconnectReason.UNKNOWN, LiveConnectionRules.classifyDisconnect(null))
    }

    @Test
    fun `the server's reason wins over the SDK's message`() {
        assertEquals(LiveDisconnectReason.HOST_ENDED, LiveConnectionRules.classifyDisconnect("token expired", "HOST_ENDED"))
    }

    @Test
    fun `only a disconnected state can be retried, and only when it says so`() {
        assertTrue(LiveConnectionRules.canRetry(LiveConnectionState.Disconnected(LiveDisconnectReason.NETWORK_LOST, canRetry = true)))
        assertFalse(LiveConnectionRules.canRetry(LiveConnectionState.Disconnected(LiveDisconnectReason.STREAM_ENDED, canRetry = false)))
        assertFalse(LiveConnectionRules.canRetry(LiveConnectionState.Connecting(0L)))
        assertFalse(LiveConnectionRules.canRetry(LiveConnectionState.Connected(LiveConnectionRole.SUBSCRIBER)))
        assertFalse(LiveConnectionRules.canRetry(LiveConnectionState.Idle))
    }

    @Test
    fun `connecting is bounded so a screen cannot wait for ever`() {
        assertTrue(LiveConnectionRules.CONNECT_TIMEOUT_MS in 5_000L..60_000L)
        val state = LiveConnectionState.Connecting(LiveConnectionRules.CONNECT_TIMEOUT_MS)
        assertTrue(state.timesOutAtMs > 0L)
    }
}

    @Test
    fun `a retry refused because the stream is gone is terminal, not a failed connection`() {
        assertEquals(LiveDisconnectReason.STREAM_ENDED, LiveConnectionRules.classifyRetryFailure("NOT_IN_STREAM"))
        assertEquals(LiveDisconnectReason.STREAM_ENDED, LiveConnectionRules.classifyRetryFailure("the stream is no longer live"))
        assertEquals(LiveDisconnectReason.STREAM_ENDED, LiveConnectionRules.classifyRetryFailure("STREAM_NOT_FOUND"))
        assertEquals(LiveDisconnectReason.STREAM_ENDED, LiveConnectionRules.classifyRetryFailure(null, "takedown"))
        assertNull(LiveConnectionRules.classifyRetryFailure("socket closed"))
        assertNull(LiveConnectionRules.classifyRetryFailure(null))
    }


    @Test
    fun `a retry refused because the stream is gone is terminal, not a failed connection`() {
        assertEquals(LiveDisconnectReason.STREAM_ENDED, LiveConnectionRules.classifyRetryFailure("NOT_IN_STREAM"))
        assertEquals(LiveDisconnectReason.STREAM_ENDED, LiveConnectionRules.classifyRetryFailure("the stream is no longer live"))
        assertEquals(LiveDisconnectReason.STREAM_ENDED, LiveConnectionRules.classifyRetryFailure("STREAM_NOT_FOUND"))
        assertEquals(LiveDisconnectReason.STREAM_ENDED, LiveConnectionRules.classifyRetryFailure(null, "takedown"))
        assertNull(LiveConnectionRules.classifyRetryFailure("socket closed"))
        assertNull(LiveConnectionRules.classifyRetryFailure(null))
    }
}
