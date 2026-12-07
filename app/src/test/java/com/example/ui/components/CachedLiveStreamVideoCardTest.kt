package com.example.ui.components

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.data.model.LiveStreamRoom
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H95: the card waited 350 ms on a skeleton before showing anything, and that wait corresponded to
 * no work at all - there is no player and no cache behind it, just an ambient backdrop. Every card
 * in the lobby therefore flashed a loading state for a delay the app invented.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class CachedLiveStreamVideoCardTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private fun room() = LiveStreamRoom(
        id = "room-1",
        title = "بث تجريبي",
        hostName = "ريم"
    )

    @Test
    fun theCardShowsItsContentWithoutAWaitingFlash() {
        // The clock is held still, so a real delay cannot pass for "it finished quickly".
        composeTestRule.mainClock.autoAdvance = false
        composeTestRule.setContent {
            CachedLiveStreamVideoCard(stream = room(), onClick = {})
        }
        composeTestRule.mainClock.advanceTimeByFrame()

        composeTestRule.onNodeWithTag("stream_card_skeleton").assertDoesNotExist()
        composeTestRule.onNodeWithTag("stream_card_room-1").assertExists()
    }
}
