package com.example.ui.components

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H94: with no status the badge card drew level "—", 0:00 broadcast hours, 0 views and empty
 * progress bars, so a badge that had not loaded looked like a creator who had never broadcast.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class BroadcastBadgeWidgetTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    @Test
    fun anUnloadedBadgeClaimsNoNumbers() {
        composeTestRule.setContent {
            BroadcastBadgeWidget(status = null)
        }

        composeTestRule.onNodeWithTag("broadcast_badge_skeleton").assertExists()
        composeTestRule.onNodeWithTag("broadcast_badge_hours_value").assertDoesNotExist()
        composeTestRule.onNodeWithTag("broadcast_badge_views_value").assertDoesNotExist()
        composeTestRule.onNodeWithTag("broadcast_badge_level_number").assertDoesNotExist()
    }
}
