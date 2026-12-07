package com.example.ui.components

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.data.model.LiveStreamRoom
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H76: the card invented a "certified broadcast" label whenever the server sent no preview
 * badge, and the model defaulted to the same label, so every agency room claimed a review
 * nothing performed. The badge may only come from the server.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class AgencyPreviewBadgeTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private fun room(previewBadge: String = "") = LiveStreamRoom(
        id = "room-1",
        title = "بث تجريبي",
        hostName = "ريم",
        isAgencyStream = true,
        previewBadge = previewBadge
    )

    @Test
    fun modelCarriesNoVerificationLabelByDefault() {
        val defaulted = LiveStreamRoom(id = "room-1", title = "بث", hostName = "ريم")
        assertEquals("", defaulted.previewBadge)
    }

    @Test
    fun cardShowsNoVerificationBadgeWhenServerSendsNone() {
        composeTestRule.setContent {
            CachedLiveStreamVideoCard(stream = room(), onClick = {}, initCacheDelayMillis = 0)
        }
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithText("بث معتمد", substring = true).assertDoesNotExist()
    }

    @Test
    fun cardShowsTheServerBadgeVerbatim() {
        composeTestRule.setContent {
            CachedLiveStreamVideoCard(
                stream = room(previewBadge = "وكالة النجوم"),
                onClick = {},
                initCacheDelayMillis = 0
            )
        }
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithText("وكالة النجوم").assertIsDisplayed()
    }
}
