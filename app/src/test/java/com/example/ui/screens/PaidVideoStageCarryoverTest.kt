package com.example.ui.screens

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.data.model.PrivateChatMessage
import com.example.ui.theme.AyerTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * The paid-stage count used to live in a `remember` with no key, so it outlived the message it was
 * about: a chat list that reuses the bubble's position for a different message handed the new video
 * the old one's progress. That is a display bug with money in it - the bubble then offers a stage the
 * buyer already paid for, or claims one they never bought, while the server still gates delivery.
 *
 * The fix keys the count on the message id. This test drives the same bubble through two messages,
 * which is the exact thing that used to leak the count.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class PaidVideoStageCarryoverTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private fun message(id: String) = PrivateChatMessage(
        id = id,
        senderId = "seller_uid",
        mediaKind = "video",
        mediaPriceCoins = 200,
        mediaDurationMs = 12_000L,
        isUnlocked = false
    )

    @Test
    fun aDifferentMessageInTheSameSlotStartsWithNoPaidStage() {
        var current by mutableStateOf(message("m1"))
        composeTestRule.setContent {
            AyerTheme {
                PaidVideoBubble(
                    message = current,
                    isMe = false,
                    paidMediaEnabled = true,
                    onUnlock = {},
                    // The first message has half its stages paid; the second reports nothing at all,
                    // which is what a message nobody has bought into looks like.
                    loadUnlockProgress = { if (current.id == "m1") 0.5f else null }
                )
            }
        }
        composeTestRule.waitForIdle()
        composeTestRule.onAllNodesWithText("المشاهدة بالمراحل: 50% مدفوع من 12 ثانية").assertCountEquals(1)

        current = message("m2")
        composeTestRule.waitForIdle()

        // The count belongs to m2, which has no paid stages, not to the position m1 left behind.
        composeTestRule.onAllNodesWithText("المشاهدة بالمراحل: 0% مدفوع من 12 ثانية").assertCountEquals(1)
        composeTestRule.onAllNodesWithText("المشاهدة بالمراحل: 50% مدفوع من 12 ثانية").assertCountEquals(0)
    }
}
