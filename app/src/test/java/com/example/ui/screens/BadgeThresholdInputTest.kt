package com.example.ui.screens

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * H46. Emptying a badge-threshold box and saving used to publish a threshold of zero, which makes
 * the level attainable by every account. An empty box is now a missing value, not a zero.
 */
class BadgeThresholdInputTest {

    @Test
    fun aClearedBoxHasNoValue() {
        assertNull(badgeThresholdInput(""))
        assertNull(badgeThresholdInput("   "))
        assertNull(badgeThresholdInput(null))
    }

    @Test
    fun aTypedNumberIsKept() {
        assertEquals(0L, badgeThresholdInput("0"))
        assertEquals(12L, badgeThresholdInput("12"))
        assertEquals(12L, badgeThresholdInput(" 12 "))
        assertEquals(48L, badgeThresholdInput("48"))
    }

    @Test
    fun somethingThatIsNotANumberHasNoValue() {
        assertNull(badgeThresholdInput("12h"))
        assertNull(badgeThresholdInput("99999999999999999999"))
    }
}
