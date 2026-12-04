package com.example.calls

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CallRolloutTest {
    // Same vectors as backend/test/callRollout.test.js.
    @Test
    fun bucketMatchesTheServerVectors() {
        assertEquals(2, CallRollout.bucket("user_a"))
        assertEquals(31, CallRollout.bucket("abc"))
        assertEquals(61, CallRollout.bucket(""))
        assertEquals(68, CallRollout.bucket("uid-123"))
        assertEquals(20, CallRollout.bucket("Zm9vYmFy"))
    }

    @Test
    fun fullRolloutKeepsEveryFlagAsTheServerSentIt() {
        val config = CallReliabilityConfigDto(flags = CallReliabilityFlagsDto(graceHangup = true))
        assertTrue(CallRollout.effective(config, "anyone").flags.graceHangup)
        assertTrue(CallRollout.effective(config, null).flags.graceHangup)
    }

    @Test
    fun controlGroupGetsEveryFlagOff() {
        val config = CallReliabilityConfigDto(
            flags = CallReliabilityFlagsDto(graceHangup = true),
            rollout = CallRolloutConfigDto(percent = 3)
        )
        assertTrue(CallRollout.effective(config, "user_a").flags.graceHangup) // bucket 2 < 3
        assertFalse(CallRollout.effective(config, "abc").flags.graceHangup) // bucket 31
        assertFalse(CallRollout.effective(config, null).flags.graceHangup) // unknown user
    }

    @Test
    fun percentIsClampedBySanitize() {
        val big = CallReliabilityConfigDto(rollout = CallRolloutConfigDto(percent = 900)).sanitized()
        assertEquals(100, big.rollout.percent)
        val neg = CallReliabilityConfigDto(rollout = CallRolloutConfigDto(percent = -4)).sanitized()
        assertEquals(0, neg.rollout.percent)
    }
}
