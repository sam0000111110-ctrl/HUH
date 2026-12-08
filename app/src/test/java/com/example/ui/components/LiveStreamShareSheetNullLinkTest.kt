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
 * H141: the share sheet's null-link path had no guard.
 *
 * H86 removed the client-built share address and made the sheet say so when the server issued no
 * link. Nothing held that in place: the server payload has a test, the sheet does not, so a later
 * change could put a copy button, a social row or the system sharesheet back under a stream whose
 * link nobody issued, and the suite would stay green.
 *
 * The guard is the absence itself. A room with no server link shows the one line and offers nothing
 * that would spread a made-up address; a room with a server link still offers all of it, which is
 * what proves the absence assertions are about the branch and not about a sheet that failed to
 * render.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class LiveStreamShareSheetNullLinkTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private fun room(shareUrl: String?) = LiveStreamRoom(
        id = "room_1",
        title = "ليلة طرب",
        hostName = "ريم",
        shareUrl = shareUrl
    )

    @Test
    fun aRoomWithNoServerLinkOffersNothingToShare() {
        composeTestRule.setContent {
            LiveStreamShareSheet(stream = room(null), onDismiss = {})
        }
        composeTestRule.waitForIdle()

        // The sheet is on screen: without this the assertions below would pass over nothing.
        composeTestRule.onNodeWithTag("share_link_unavailable").assertExists()

        composeTestRule.onNodeWithTag("copy_stream_link_button").assertDoesNotExist()
        composeTestRule.onNodeWithTag("system_sharesheet_button").assertDoesNotExist()
        composeTestRule.onNodeWithTag("share_platform_whatsapp").assertDoesNotExist()
        composeTestRule.onNodeWithTag("share_platform_telegram").assertDoesNotExist()
    }

    @Test
    fun aRoomWithAServerLinkStillOffersEveryShareAction() {
        composeTestRule.setContent {
            LiveStreamShareSheet(stream = room("https://huh.example/s/room_1"), onDismiss = {})
        }
        composeTestRule.waitForIdle()

        composeTestRule.onNodeWithTag("copy_stream_link_button").assertExists()
        composeTestRule.onNodeWithTag("share_platform_whatsapp").assertExists()
        composeTestRule.onNodeWithTag("share_link_unavailable").assertDoesNotExist()
    }

    @Test
    fun aLinkThatIsNotTheServersOwnIsTreatedAsNoLink() {
        // A blank or non-https value is not a link the server issued, and the sheet must not
        // pretend otherwise: streamShareLink is the one place that decides, and the sheet follows.
        composeTestRule.setContent {
            LiveStreamShareSheet(stream = room("   "), onDismiss = {})
        }
        composeTestRule.waitForIdle()

        composeTestRule.onNodeWithTag("share_link_unavailable").assertExists()
        composeTestRule.onNodeWithTag("copy_stream_link_button").assertDoesNotExist()
    }
}
