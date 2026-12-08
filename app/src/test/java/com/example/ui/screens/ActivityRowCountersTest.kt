package com.example.ui.screens

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.ui.theme.AyerTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H55. Every row in the recent-activity feed was built with `viewsCount = 0, likesCount = 0`, so
 * every point transaction claimed "0 views" beside an eye icon and offered a like button whose
 * count lived only inside the composable. A transaction has neither on the server.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class ActivityRowCountersTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private fun item(views: Int?, likes: Int?) = RecentActivityItem(
        id = "tx_1",
        title = "شراء نقاط",
        subtitle = "+50",
        timestamp = "2026-12-08 06:00",
        viewsCount = views,
        likesCount = likes,
        pointsEarned = 50,
        tag = "شراء"
    )

    private fun render(views: Int?, likes: Int?) {
        composeTestRule.setContent {
            AyerTheme {
                RecentActivityRowItem(activity = item(views, likes), onLikeClick = {})
            }
        }
    }

    @Test
    fun anItemWithNoCountersRendersNoCounters() {
        render(null, null)
        composeTestRule.onNodeWithTag("activity_item_tx_1").assertIsDisplayed()
        composeTestRule.onNodeWithTag("activity_item_tx_1_views").assertDoesNotExist()
        composeTestRule.onNodeWithTag("activity_item_tx_1_likes").assertDoesNotExist()
    }

    @Test
    fun anItemThatCarriesCountersStillRendersThem() {
        render(12, 3)
        composeTestRule.onNodeWithTag("activity_item_tx_1_views").assertIsDisplayed()
        composeTestRule.onNodeWithTag("activity_item_tx_1_likes").assertIsDisplayed()
    }
}
