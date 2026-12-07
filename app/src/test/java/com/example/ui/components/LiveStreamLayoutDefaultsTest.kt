package com.example.ui.components

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H77: LiveStreamBasicLayout shipped invented defaults that rendered as real data - a 350-coin
 * balance, a "1080p 60fps HD" quality badge nothing measured, a host name and country, and a
 * pinned notice that read like a moderator message. None of them may appear unless the caller
 * passes the real value.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class LiveStreamLayoutDefaultsTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    @Test
    fun bareLayoutShowsNoBalanceQualityClaimOrHostIdentity() {
        composeTestRule.setContent { LiveStreamBasicLayout(onCloseStream = {}) }
        composeTestRule.waitForIdle()

        composeTestRule.onNodeWithTag("user_coins_balance_badge").assertDoesNotExist()
        composeTestRule.onNodeWithTag("stream_quality_badge").assertDoesNotExist()
        composeTestRule.onNodeWithTag("pinned_announcement_banner").assertDoesNotExist()
        composeTestRule.onNodeWithText("350", substring = true).assertDoesNotExist()
        composeTestRule.onNodeWithText("1080p", substring = true).assertDoesNotExist()
        composeTestRule.onNodeWithText("سارة أحمد").assertDoesNotExist()
        composeTestRule.onNodeWithText("السعودية", substring = true).assertDoesNotExist()
    }

    @Test
    fun realValuesStillRender() {
        composeTestRule.setContent {
            LiveStreamBasicLayout(
                streamTitle = "بث تجريبي",
                hostName = "ريم محمد",
                hostCountry = "الإمارات",
                viewersCount = 12,
                pointsCount = 30,
                userCoinsBalance = 520,
                streamResolutionText = "720p",
                pinnedAnnouncement = "أهلاً وسهلاً",
                onCloseStream = {}
            )
        }
        composeTestRule.waitForIdle()

        composeTestRule.onNodeWithTag("user_coins_balance_badge").assertExists()
        composeTestRule.onNodeWithTag("stream_quality_badge").assertExists()
        composeTestRule.onNodeWithTag("pinned_announcement_banner").assertExists()
        composeTestRule.onNodeWithText("ريم محمد").assertExists()
        composeTestRule.onNodeWithText("720p", substring = true).assertExists()
    }
}
