package com.example.ui.components

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H97, the rewritten test on its own, so it can be run against the component as it was before the
 * fix. Nothing else is in this file: the startedAt tests from the real PR cannot compile against
 * the pre-fix signature, and that is a different (already proven) point.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class AnimatedViewerCounterTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    @Test
    fun deltaPopupDoesNotOutliveTheUpdateThatReplacedIt() {
        var count by mutableStateOf(10)
        composeTestRule.mainClock.autoAdvance = false
        composeTestRule.setContent {
            AnimatedViewerCountBadge(baseCount = count)
        }
        composeTestRule.mainClock.advanceTimeBy(50)

        composeTestRule.runOnIdle { count = 15 }
        composeTestRule.mainClock.advanceTimeBy(100)
        composeTestRule.onNodeWithText("+5").assertExists()

        // A fall below the value the popup started from: a negative diff, which skips the block
        // that would clear the flag.
        composeTestRule.runOnIdle { count = 8 }
        composeTestRule.mainClock.advanceTimeBy(3_000)

        val stillThere = composeTestRule.onAllNodesWithText("+5").fetchSemanticsNodes().isNotEmpty()
        assertTrue("the +5 popup outlived the update that replaced it", !stillThere)
    }
}
