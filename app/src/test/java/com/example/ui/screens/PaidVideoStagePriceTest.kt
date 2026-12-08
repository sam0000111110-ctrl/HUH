package com.example.ui.screens

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.assertCountEquals
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.data.model.PrivateChatMessage
import com.example.ui.theme.AyerTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H33. The buyer's per-stage price used to be computed on the device with
 * `Math.round(price * s / 4f)`, float math that merely happened to match the server. The server
 * publishes the schedule now, and a price it did not publish is not shown at all.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class PaidVideoStagePriceTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private fun message() = PrivateChatMessage(
        id = "m1",
        senderId = "seller_uid",
        mediaKind = "video",
        mediaPriceCoins = 200,
        mediaDurationMs = 12_000L,
        isUnlocked = false
    )

    @Test
    fun theServedNextStagePriceIsWhatTheButtonShows() {
        composeTestRule.setContent {
            AyerTheme {
                PaidVideoBubble(
                    message = message(),
                    isMe = false,
                    paidMediaEnabled = true,
                    onUnlock = {},
                    loadUnlockProgress = null,
                    nextStagePriceCoins = 50,
                    deliveredStage = 0
                )
            }
        }
        composeTestRule.onAllNodesWithText("افتح حتى 25% (50 نقطة)").assertCountEquals(1)
    }

    @Test
    fun aPriceTheServerDidNotPublishIsNotShown() {
        composeTestRule.setContent {
            AyerTheme {
                PaidVideoBubble(
                    message = message(),
                    isMe = false,
                    paidMediaEnabled = true,
                    onUnlock = {},
                    loadUnlockProgress = null,
                    nextStagePriceCoins = null,
                    deliveredStage = null
                )
            }
        }
        // No invented number: the button offers the stage without a price.
        composeTestRule.onAllNodesWithText("افتح حتى 25%").assertCountEquals(1)
        composeTestRule.onAllNodesWithText("افتح حتى 25% (50 نقطة)").assertCountEquals(0)
    }
}
