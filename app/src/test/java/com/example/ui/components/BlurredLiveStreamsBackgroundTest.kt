package com.example.ui.components

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.data.model.LiveStreamRoom
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H87: the signed-out backdrop used to render real live rooms - host names, titles, country and
 * viewer counts - behind the login form. It must draw nothing that came from a room, so a later
 * change cannot quietly put other people's names back in front of a visitor with no account.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class BlurredLiveStreamsBackgroundTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    @Test
    fun nothingFromALiveRoomIsDrawnOnTheSignedOutBackdrop() {
        val rooms = listOf(
            LiveStreamRoom(
                id = "room-1",
                title = "بث خاص جدا",
                hostName = "اسم-المضيف-السري",
                hostCountryCode = "SA",
                viewersCount = 4321
            )
        )

        // The backdrop animates forever, so the clock is driven by hand.
        composeTestRule.mainClock.autoAdvance = false
        composeTestRule.setContent {
            BlurredLiveStreamsBackground(popularStreams = rooms)
        }
        composeTestRule.mainClock.advanceTimeBy(300)

        for (leaked in listOf("اسم-المضيف-السري", "بث خاص جدا", "4321")) {
            val nodes = composeTestRule.onAllNodesWithText(leaked, substring = true).fetchSemanticsNodes()
            assertTrue("the signed-out backdrop rendered \"$leaked\" from a live room", nodes.isEmpty())
        }
    }
}
