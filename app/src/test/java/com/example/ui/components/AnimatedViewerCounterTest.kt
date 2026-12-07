package com.example.ui.components

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H97 and the missing-start-time case: the duration badge and the viewer-delta popup.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class AnimatedViewerCounterTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    @Test
    fun noStartTimeDrawsNoElapsedTimer() {
        composeTestRule.setContent {
            StreamLiveDurationBadge(startedAt = null)
        }
        composeTestRule.waitForIdle()

        // Nothing at all: no timer icon, and no invented "00:00" standing in for a duration the
        // server never reported.
        composeTestRule.onNodeWithContentDescription("مدة البث").assertDoesNotExist()
        composeTestRule.onNodeWithText("00:00").assertDoesNotExist()
    }

    @Test
    fun knownStartTimeDrawsTheElapsedTimer() {
        composeTestRule.setContent {
            StreamLiveDurationBadge(startedAt = System.currentTimeMillis() - 65_000L)
        }
        composeTestRule.waitForIdle()

        composeTestRule.onNodeWithContentDescription("مدة البث").assertExists()
    }

    @Test
    fun deltaPopupDoesNotOutliveTheUpdateThatReplacedIt() {
        var count by mutableStateOf(10)
        composeTestRule.mainClock.autoAdvance = false
        composeTestRule.setContent {
            AnimatedViewerCountBadge(baseCount = count)
        }
        composeTestRule.mainClock.advanceTimeBy(50)

        // A rise starts the "+5" popup, which holds for a moment before hiding.
        composeTestRule.runOnIdle { count = 15 }
        composeTestRule.mainClock.advanceTimeBy(100)
        composeTestRule.onNodeWithText("+5").assertExists()

        // A fall below the value the popup started from, while it is still holding. The update
        // that showed it is cancelled and the replacement computes a negative diff, so it never
        // enters the block that would clear the flag: on the old code nothing clears it again and
        // "+5" stays on screen for the rest of the stream. A fall to a value still above the
        // pre-rise count would clear itself and prove nothing.
        composeTestRule.runOnIdle { count = 8 }
        composeTestRule.mainClock.advanceTimeBy(3_000)

        val stillThere = composeTestRule.onAllNodesWithText("+5").fetchSemanticsNodes().isNotEmpty()
        assertTrue("the +5 popup outlived the update that replaced it", !stillThere)
    }
}
