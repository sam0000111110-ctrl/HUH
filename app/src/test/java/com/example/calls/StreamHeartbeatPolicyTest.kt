package com.example.calls

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The host's beat has to ship off: with the flag off nothing is sent, and the server's silence window
 * never applies to a broadcast from this build.
 */
class StreamHeartbeatPolicyTest {

    @Test
    fun `ships off, so no beat is ever sent`() {
        assertFalse(StreamHeartbeatPolicy.shouldBeat(CallReliabilityConfigDto()))
    }

    @Test
    fun `only the server turning streamHeartbeat on starts the beat`() {
        assertTrue(
            StreamHeartbeatPolicy.shouldBeat(
                CallReliabilityConfigDto(flags = CallReliabilityFlagsDto(streamHeartbeat = true))
            )
        )
    }

    @Test
    fun `another stream flag cannot start the beat`() {
        val other = CallReliabilityConfigDto(
            flags = CallReliabilityFlagsDto(streamForeground = true, streamClientRecovery = true)
        )
        assertFalse(StreamHeartbeatPolicy.shouldBeat(other))
    }

    @Test
    fun `a beat is a beat, an ended stream is not, and a missing route is neither`() {
        assertEquals("ok", StreamHeartbeatPolicy.classify(200))
        assertEquals("ended", StreamHeartbeatPolicy.classify(410))
        assertEquals("route-absent", StreamHeartbeatPolicy.classify(404))
        assertEquals("unavailable", StreamHeartbeatPolicy.classify(403))
        assertEquals("unavailable", StreamHeartbeatPolicy.classify(500))
    }

    @Test
    fun `ten beats fit inside the server's default silence window`() {
        assertTrue(StreamHeartbeatPolicy.INTERVAL_MS * 10 <= 30_000L)
    }
}
