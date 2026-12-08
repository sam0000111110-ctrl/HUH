package com.example.ui.components

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertExists
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import com.example.data.model.LiveStreamRoom
import com.example.ui.theme.AyerTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * H86: the sheet used to build "https://ayer.app/live/<id>" itself and hand it to every share target.
 * Only a server-issued link may be shared, and with no link the sheet offers no share action at all.
 *
 * The server payload had a test and the sheet did not, which is how a sheet that still built its own
 * URL looked green. This test composes the sheet with no server link and checks what a user can do.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class LiveStreamShareSheetNoLinkTest {

    @get:Rule
    val composeRule = createComposeRule()

    private fun room(shareUrl: String?) = LiveStreamRoom(
        id = "stream_42",
        title = "ليلة طرب",
        hostName = "سامر",
        shareUrl = shareUrl
    )

    @Test
    fun `with no server link the sheet offers no share action and invents no address`() {
        composeRule.setContent {
            AyerTheme {
                LiveStreamShareSheet(stream = room(null), onDismiss = {})
            }
        }

        // Let the sheet finish its slide-in; a modal sheet is not laid out on the first frame.
        composeRule.mainClock.advanceTimeBy(1_000)
        composeRule.waitForIdle()
        // A bottom sheet lays out in its own window, so existence is what this test can rely on;
        // whether a pixel is on screen at this instant is not what H86 is about.
        composeRule.onNodeWithTag("stream_share_sheet").assertExists()
        composeRule.onNodeWithTag("share_link_unavailable").assertExists()

        // Nothing that would spread an address: no copy button, no system sharesheet, no social row.
        composeRule.onAllNodesWithTag("copy_stream_link_button").assertCountEquals(0)
        composeRule.onAllNodesWithTag("system_sharesheet_button").assertCountEquals(0)
        composeRule.onAllNodesWithTag("share_platform_whatsapp").assertCountEquals(0)
        // And the dead domain appears nowhere on screen.
        composeRule.onAllNodesWithText("ayer.app", substring = true).assertCountEquals(0)
    }

    @Test
    fun `with a server link the sheet offers the copy action`() {
        composeRule.setContent {
            AyerTheme {
                LiveStreamShareSheet(
                    stream = room("https://share.example.org/live/stream_42"),
                    onDismiss = {}
                )
            }
        }

        // Let the sheet finish its slide-in; a modal sheet is not laid out on the first frame.
        composeRule.mainClock.advanceTimeBy(1_000)
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("stream_share_sheet").assertExists()
        composeRule.onNodeWithTag("copy_stream_link_button").assertExists()
        composeRule.onAllNodesWithText("ayer.app", substring = true).assertCountEquals(0)
    }
}
