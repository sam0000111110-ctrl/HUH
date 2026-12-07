package com.example.ui.components

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import com.example.ui.theme.AyerTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * H90: with enableGestures on - the default every caller uses - a tap on the globe did nothing.
 * The click was inferred from onDragEnd when the total drag stayed under 8px, and
 * detectDragGestures never starts without passing the touch slop, so a plain tap never reached
 * it and onClick never ran. Only enableGestures = false took the clickable path, and no caller
 * passes that.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class Real3DGlobeTapTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `a tap on the globe with gestures enabled calls onClick`() {
        composeRule.mainClock.autoAdvance = false
        var clicks = 0
        composeRule.setContent {
            AyerTheme {
                Real3DGlobe(enableGestures = true, onClick = { clicks++ })
            }
        }
        composeRule.mainClock.advanceTimeBy(64)

        composeRule.onNodeWithTag("real_3d_globe").performClick()

        assertEquals(1, clicks)
    }
}
