package com.example.util

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * H97: an estimated start time is the server's own guess, so the client must not count a timer
 * from it - a nullable field alone would let it through, because an estimate is still a number.
 */
class StreamStartTimeTest {

    @Test
    fun aRealStartTimeIsShown() {
        assertEquals(1_760_000_000_000L, trustedStreamStartMillis(1_760_000_000_000L, estimated = false))
    }

    @Test
    fun anEstimatedStartTimeIsNotATimer() {
        assertNull(trustedStreamStartMillis(1_760_000_000_000L, estimated = true))
    }

    @Test
    fun aMissingStartTimeIsNotATimer() {
        assertNull(trustedStreamStartMillis(0L, estimated = false))
        assertNull(trustedStreamStartMillis(-1L, estimated = false))
    }
}
