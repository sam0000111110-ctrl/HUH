package com.example.ui.components

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.data.model.StreamMessage
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H78: every chat pill stamped "Lv.7" on its sender, whatever that sender's level was.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class StreamChatMessagePillTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private fun pill(message: StreamMessage) {
        composeTestRule.setContent {
            StreamChatMessagePill(message = message)
        }
        composeTestRule.waitForIdle()
    }

    @Test
    fun messageWithoutALevelShowsNoLevelBadge() {
        pill(
            StreamMessage(
                id = "m1",
                senderName = "ريم",
                originalText = "أهلاً بالجميع",
                senderId = "uid-1"
            )
        )

        composeTestRule.onNodeWithText("Lv.7").assertDoesNotExist()
        val anyLevelBadge = composeTestRule
            .onAllNodesWithText("Lv.", substring = true)
            .fetchSemanticsNodes()
        assertTrue("a level badge was drawn without a level on the message", anyLevelBadge.isEmpty())
    }

    @Test
    fun messageWithALevelShowsThatLevel() {
        pill(
            StreamMessage(
                id = "m2",
                senderName = "سام",
                originalText = "بث رائع",
                senderId = "uid-2",
                senderLevel = 3
            )
        )

        composeTestRule.onNodeWithText("Lv.3").assertExists()
    }
}
