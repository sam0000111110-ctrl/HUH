package com.example.calls

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The host's broadcast service has to ship off, and off has to mean "no service, no notification".
 * These cases pin the decision the host path asks for; the device rows cover what a phone does.
 */
class StreamForegroundPolicyTest {

    @Test
    fun `ships off, so the host path starts no service`() {
        assertFalse(StreamForegroundPolicy.shouldRun(CallReliabilityConfigDto()))
    }

    @Test
    fun `only the server turning streamForeground on starts it`() {
        val on = CallReliabilityConfigDto(flags = CallReliabilityFlagsDto(streamForeground = true))
        assertTrue(StreamForegroundPolicy.shouldRun(on))
    }

    @Test
    fun `another stream flag cannot start the service`() {
        val other = CallReliabilityConfigDto(
            flags = CallReliabilityFlagsDto(streamClientRecovery = true)
        )
        assertFalse(StreamForegroundPolicy.shouldRun(other))
    }

    @Test
    fun `the channel is the one the stream strings describe`() {
        assertEquals("huh_live_broadcast", StreamForegroundPolicy.CHANNEL_ID)
    }
}
