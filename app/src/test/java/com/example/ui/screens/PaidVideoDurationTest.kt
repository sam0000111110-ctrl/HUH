package com.example.ui.screens

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * H32. The video picker promised "4 to 30 seconds" and nothing checked the clip: the dialog sent
 * whatever the picker returned, so a buyer could pay for four seconds and receive a minute.
 *
 * The window is the promise, so a clip outside it - or one whose length cannot be read at all - is
 * refused rather than sent.
 */
class PaidVideoDurationTest {

    @Test
    fun aClipInsideTheWindowIsAccepted() {
        assertTrue(paidVideoDurationIsAcceptable(4_000))
        assertTrue(paidVideoDurationIsAcceptable(12_500))
        assertTrue(paidVideoDurationIsAcceptable(30_000))
    }

    @Test
    fun aClipOutsideTheWindowIsRefused() {
        assertFalse(paidVideoDurationIsAcceptable(3_999))
        assertFalse(paidVideoDurationIsAcceptable(30_001))
        assertFalse(paidVideoDurationIsAcceptable(0))
        assertFalse(paidVideoDurationIsAcceptable(600_000))
    }

    @Test
    fun aClipWhoseLengthCannotBeReadIsRefused() {
        // Unknown is not "probably fine": the promise is the window.
        assertFalse(paidVideoDurationIsAcceptable(null))
    }
}
