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

    @Test
    fun `the server's own reason is mapped, not flattened into the host ending it`() {
        assertEquals(LiveDisconnectReason.NETWORK_LOST, LiveConnectionRules.classifyDisconnect(null, "NETWORK_LOST"))
        assertEquals(LiveDisconnectReason.PUBLISH_LOST, LiveConnectionRules.classifyDisconnect(null, "PUBLISH_LOST"))
        assertEquals(LiveDisconnectReason.TOKEN_EXPIRED, LiveConnectionRules.classifyDisconnect(null, "TOKEN_EXPIRED"))
        assertEquals(LiveDisconnectReason.STREAM_ENDED, LiveConnectionRules.classifyDisconnect(null, "STREAM_ENDED"))
        assertEquals(LiveDisconnectReason.HOST_ENDED, LiveConnectionRules.classifyDisconnect(null, "HOST_HEARTBEAT_LOST"))
        // The system ended the broadcast, not the host, so it is not the host ending it.
        assertEquals(LiveDisconnectReason.STREAM_ENDED, LiveConnectionRules.classifyDisconnect(null, "ACCOUNT_SUSPENDED"))
        // A reason this does not recognise is still the server saying the broadcast ended.
        assertEquals(LiveDisconnectReason.HOST_ENDED, LiveConnectionRules.classifyDisconnect(null, "SOMETHING_NEW"))
    }

    @Test
    fun `a rejoin closure with no key is not a way back`() {
        assertNull(LiveConnectionRules.rejoinKey(null, hasRejoin = true, ladderEnabled = true))
        assertNull(LiveConnectionRules.rejoinKey("", hasRejoin = true, ladderEnabled = true))
        assertNull(LiveConnectionRules.rejoinKey("   ", hasRejoin = true, ladderEnabled = true))
        assertNull(LiveConnectionRules.rejoinKey("call-1", hasRejoin = false, ladderEnabled = true))
        assertEquals("call-1", LiveConnectionRules.rejoinKey("call-1", hasRejoin = true, ladderEnabled = true))
    }

    @Test
    fun `with the recovery ladder off a network disconnect is not retryable`() {
        // Flag off keeps no closure at all, so retry() returns at its guard and no token is fetched,
        // and a plain network loss is not offered as retryable.
        val key = LiveConnectionRules.rejoinKey("call-1", hasRejoin = true, ladderEnabled = false)
        assertNull(key)
        val state = LiveConnectionRules.disconnected("socket closed", null, hasRejoin = key != null)
        assertEquals(LiveDisconnectReason.NETWORK_LOST, state.reason)
        assertFalse(LiveConnectionRules.canRetry(state))
    }

    @Test
    fun `a terminal refusal leaves a terminal state, not a reconnecting one`() {
        // What the ladder publishes when it stops on a terminal code, built the same way the engine
        // builds it, so a screen cannot be left on "trying" after the ladder gave up.
        val result = LiveConnectionRules.retryResult(false, "CALL_ALREADY_ENDED", null, LiveConnectionRole.SUBSCRIBER)
        assertTrue(result.state is LiveConnectionState.Disconnected)
        assertFalse(result.isConnected)
        assertFalse(LiveConnectionRules.canRetry(result.state))
    }

    @Test
    fun `a refused connection says so, and keeps the server's code as the detail`() {
        val refused = LiveConnectionRules.retryResult(false, "FORBIDDEN_ROOM_ACCESS", null, LiveConnectionRole.SUBSCRIBER)
        val state = refused.state as LiveConnectionState.Disconnected
        assertEquals(LiveDisconnectReason.REFUSED, state.reason)
        assertEquals("the server's own code stays on the record", "FORBIDDEN_ROOM_ACCESS", state.detail)
        assertFalse(state.canRetry)

        // The call being over is not a refusal, and still reads as the stream having ended.
        val ended = LiveConnectionRules.retryResult(false, "CALL_ALREADY_ENDED", null, LiveConnectionRole.SUBSCRIBER)
        assertEquals(LiveDisconnectReason.STREAM_ENDED, (ended.state as LiveConnectionState.Disconnected).reason)
    }

    @Test
    fun `the terminal codes are the ones a ladder must not retry`() {
        assertTrue(LiveConnectionRules.isTerminalRetryCode("STREAM_ENDED"))
        assertTrue(LiveConnectionRules.isTerminalRetryCode("forbidden_room_access"))
        // A stream 404 is not proof the stream is gone: streams are never persisted.
        assertFalse(LiveConnectionRules.isTerminalRetryCode("STREAM_NOT_FOUND"))
        assertTrue(LiveConnectionRules.isTerminalRetryCode("CALL_ALREADY_ENDED"))
        assertFalse(LiveConnectionRules.isTerminalRetryCode(null))
        assertFalse(LiveConnectionRules.isTerminalRetryCode("SOMETHING_NEW"))
    }

    @Test
    fun `a server-ended stream never offers a retry, even with a rejoin closure`() {
        val ended = LiveConnectionRules.disconnected("socket closed", "HOST_HEARTBEAT_LOST", hasRejoin = true)
        assertEquals(LiveDisconnectReason.HOST_ENDED, ended.reason)
        assertFalse(LiveConnectionRules.canRetry(ended))

        val network = LiveConnectionRules.disconnected("socket closed", null, hasRejoin = true)
        assertEquals(LiveDisconnectReason.NETWORK_LOST, network.reason)
        assertTrue(LiveConnectionRules.canRetry(network))

        val noWayBack = LiveConnectionRules.disconnected("socket closed", null, hasRejoin = false)
        assertFalse(LiveConnectionRules.canRetry(noWayBack))
    }

    @Test
    fun `the connect timeout is a disconnection a screen can show`() {
        val timedOut = LiveConnectionRules.connectTimedOut(hasRejoin = true)
        assertEquals(LiveDisconnectReason.CONNECT_TIMEOUT, timedOut.reason)
        assertTrue(LiveConnectionRules.canRetry(timedOut))
        assertFalse(LiveConnectionRules.canRetry(LiveConnectionRules.connectTimedOut(hasRejoin = false)))
    }

    @Test
    fun `a server-ended note is terminal and not retryable`() {
        val ended = LiveConnectionRules.serverEnded("STREAM_TAKEDOWN")
        assertEquals(LiveDisconnectReason.STREAM_ENDED, ended.reason)
        assertFalse(ended.canRetry)
        // Nobody said why it ended, so it is not the host's doing.
        assertEquals(LiveDisconnectReason.UNKNOWN, LiveConnectionRules.serverEnded(null).reason)
    }

    @Test
    fun `what a retry attempt leaves behind`() {
        val success = LiveConnectionRules.retryOutcome(true, null, null, LiveConnectionRole.SUBSCRIBER)
        assertTrue(success is LiveConnectionState.Connected)
        assertEquals(LiveConnectionRole.SUBSCRIBER, (success as LiveConnectionState.Connected).role)

        val gone = LiveConnectionRules.retryOutcome(false, "STREAM_ENDED", null, LiveConnectionRole.PUBLISHER)
        assertTrue(gone is LiveConnectionState.Disconnected)
        val goneState = gone as LiveConnectionState.Disconnected
        assertEquals(LiveDisconnectReason.STREAM_ENDED, goneState.reason)
        assertFalse(goneState.canRetry)

        val network = LiveConnectionRules.retryOutcome(false, "socket closed", null, LiveConnectionRole.PUBLISHER)
        val networkState = network as LiveConnectionState.Disconnected
        assertEquals(LiveDisconnectReason.NETWORK_LOST, networkState.reason)
        assertTrue(networkState.canRetry)

        val serverEnded = LiveConnectionRules.retryOutcome(false, null, "HOST_ENDED", LiveConnectionRole.PUBLISHER)
        assertFalse((serverEnded as LiveConnectionState.Disconnected).canRetry)
    }

    @Test
    fun `a retry refused because the stream is gone is terminal, not a failed connection`() {
        // Codes the server really sends, from server.js and the call engine.
        assertEquals(LiveDisconnectReason.STREAM_ENDED, LiveConnectionRules.classifyRetryFailure("STREAM_ENDED"))
        assertEquals(LiveDisconnectReason.STREAM_ENDED, LiveConnectionRules.classifyRetryFailure("CALL_ALREADY_ENDED"))
        assertEquals(LiveDisconnectReason.STREAM_ENDED, LiveConnectionRules.classifyRetryFailure(" call_already_ended "))
        // Streams are not persisted, so a 404 from the stream surface after a restart proves nothing.
        assertNull(LiveConnectionRules.classifyRetryFailure("STREAM_NOT_FOUND"))
        // Refusals that a retry cannot get past: no room access, or an account the system closed.
        // They are their own reason, because nothing about the broadcast changed - a screen that
        // said "the stream ended" would send the person looking in the wrong place.
        assertEquals(LiveDisconnectReason.REFUSED, LiveConnectionRules.classifyRetryFailure("FORBIDDEN_ROOM_ACCESS"))
        assertEquals(LiveDisconnectReason.REFUSED, LiveConnectionRules.classifyRetryFailure("ACCOUNT_SUSPENDED"))
        assertEquals(LiveDisconnectReason.REFUSED, LiveConnectionRules.classifyRetryFailure("ACCOUNT_BANNED"))
        assertEquals(LiveDisconnectReason.REFUSED, LiveConnectionRules.classifyRetryFailure("ACCOUNT_DELETED"))
        assertEquals(LiveDisconnectReason.STREAM_ENDED, LiveConnectionRules.classifyRetryFailure(null, "takedown"))
        // No code, an unknown code, and a message with no code at all: all worth another attempt.
        assertNull(LiveConnectionRules.classifyRetryFailure(null))
        assertNull(LiveConnectionRules.classifyRetryFailure(""))
        assertNull(LiveConnectionRules.classifyRetryFailure("SOMETHING_NEW"))
        assertNull(LiveConnectionRules.classifyRetryFailure("socket closed"))
    }

    @Test
    fun `a retry moves both sources of truth the same way`() {
        // The state and the boolean are decided once, so a failed retry cannot leave the boolean
        // true while the state says disconnected - which is what happened before this.
        val failed = LiveConnectionRules.retryResult(false, null, null, LiveConnectionRole.SUBSCRIBER)
        assertFalse(failed.isConnected)
        assertTrue(failed.state is LiveConnectionState.Disconnected)

        val gone = LiveConnectionRules.retryResult(false, "STREAM_ENDED", null, LiveConnectionRole.PUBLISHER)
        assertFalse(gone.isConnected)
        assertFalse(LiveConnectionRules.canRetry(gone.state))

        val serverEnded = LiveConnectionRules.retryResult(false, null, "HOST_ENDED", LiveConnectionRole.PUBLISHER)
        assertFalse(serverEnded.isConnected)

        val succeeded = LiveConnectionRules.retryResult(true, null, null, LiveConnectionRole.PUBLISHER)
        assertTrue(succeeded.isConnected)
        assertEquals(LiveConnectionRole.PUBLISHER, (succeeded.state as LiveConnectionState.Connected).role)
    }

    @Test
    fun `a refused retry that carries no code still offers the button`() {
        val refused = LiveConnectionRules.retryOutcome(false, null, null, LiveConnectionRole.SUBSCRIBER)
        val state = refused as LiveConnectionState.Disconnected
        assertEquals(LiveDisconnectReason.NETWORK_LOST, state.reason)
        assertTrue(state.canRetry)
    }

    @Test
    fun `the disconnect factories take canRetry from the rule`() {
        // This pins the two factories, and nothing else. The engine's call sites - the join failure
        // in `connect` and the rejoin failure in `reconnectRoom` - are verified by reading them, not
        // by this test: putting either back to an inline `canRetry = lastRejoin != null` would keep
        // it green, because nothing here touches `CallLiveKitEngine`. What it does pin is the part
        // that has to hold once the call sites use them: the reason a join failed is CONNECT_FAILED
        // whatever the message says, and the button follows the rejoin closure and nothing else.
        val joinFailed = LiveConnectionRules.joinFailed("boom", hasRejoin = true)
        assertEquals(LiveDisconnectReason.CONNECT_FAILED, joinFailed.reason)
        assertTrue(LiveConnectionRules.canRetry(joinFailed))

        val joinFailedNoWayBack = LiveConnectionRules.joinFailed("token expired", hasRejoin = false)
        assertEquals(LiveDisconnectReason.CONNECT_FAILED, joinFailedNoWayBack.reason)
        assertFalse(LiveConnectionRules.canRetry(joinFailedNoWayBack))

        val rejoinFailed = LiveConnectionRules.disconnected("boom", null, hasRejoin = true)
        assertTrue(LiveConnectionRules.canRetry(rejoinFailed))
        assertFalse(LiveConnectionRules.canRetry(LiveConnectionRules.disconnected("boom", null, hasRejoin = false)))

        // A stream the server ended is over on purpose even when a way back exists.
        assertFalse(
            LiveConnectionRules.canRetry(
                LiveConnectionRules.disconnected("boom", "STREAM_ENDED", hasRejoin = true)
            )
        )
    }

    @Test
    fun `a dropped room shows the card even while a local track is still attached`() {
        // The case that was broken for hosts and not for viewers: the room drops, the engine has
        // told everyone it is gone, and a camera track is still attached. The screen used to draw
        // the picture and never compose the card, so the badge read LIVE over a dead room. This
        // assertion is false against that code and true against the rule.
        val dropped = LiveConnectionRules.disconnected("room closed", null, hasRejoin = false)
        assertTrue(
            "a track must not outvote a disconnected room",
            LiveConnectionRules.streamShowsConnectionCard(dropped, hasVideoTrack = true, isStreaming = true)
        )

        // Reconnecting is said out loud for the same reason, track or no track.
        assertTrue(
            LiveConnectionRules.streamShowsConnectionCard(
                LiveConnectionState.Reconnecting(attempt = 1),
                hasVideoTrack = true,
                isStreaming = true
            )
        )

        // A connected room draws the picture, not the card, and a stopped stream is the paused
        // overlay's business rather than the card's.
        assertFalse(
            LiveConnectionRules.streamShowsConnectionCard(
                LiveConnectionState.Connected(LiveConnectionRole.SUBSCRIBER),
                hasVideoTrack = true,
                isStreaming = true
            )
        )
        assertFalse(
            LiveConnectionRules.streamShowsConnectionCard(dropped, hasVideoTrack = true, isStreaming = false)
        )

        // Before anything is attempted, a picture that is already up is not covered by a card, and
        // with no picture there is nothing else to draw.
        assertFalse(
            LiveConnectionRules.streamShowsConnectionCard(
                LiveConnectionState.Idle, hasVideoTrack = true, isStreaming = true
            )
        )
        assertTrue(
            LiveConnectionRules.streamShowsConnectionCard(
                LiveConnectionState.Idle, hasVideoTrack = false, isStreaming = true
            )
        )
    }
}
