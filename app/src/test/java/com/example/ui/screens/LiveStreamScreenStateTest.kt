package com.example.ui.screens

import android.app.Application
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.calls.LiveConnectionState
import com.example.calls.LiveDisconnectReason
import com.example.data.model.LiveStreamRoom
import com.example.ui.AyerViewModel
import com.example.ui.theme.AyerTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The screen renders the engine's state, not its own idea of whether a stream should be up.
 *
 * LiveStreamScreen reads viewModel.streamConnectionState and hands it to the card; until now
 * nothing rendered the screen itself, so an edit that passed the viewer something derived from
 * isStreaming again would have kept both the card test and the seam test green. This renders the
 * screen with a disconnected engine and a stream selected - the state where a broadcast is meant to
 * be up but the room is gone - and asserts the card is on screen. An implementation that went back
 * to the flag would draw the video area instead, and this fails.
 *
 * What this does not cover: the branch order inside the viewer when a track exists. That needs a
 * non-null VideoTrack and a non-null engine at the same time, and neither can be made in a unit
 * test without a mocking library.
 */
@RunWith(AndroidJUnit4::class)
class LiveStreamScreenStateTest {

    @get:Rule
    val composeRule = createComposeRule()

    private fun stream() = LiveStreamRoom(
        id = "stream_screen_state",
        title = "بث اختبار",
        hostName = "سلمى"
    )

    @Test
    fun theScreenShowsTheEnginesDisconnectedStateNotItsOwnIsStreaming() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val viewModel = AyerViewModel(app)
        viewModel.callLiveKitEngine.publishConnectionStateForTest(
            LiveConnectionState.Disconnected(
                LiveDisconnectReason.CONNECT_FAILED,
                canRetry = true,
                detail = "the room is gone"
            )
        )

        composeRule.setContent {
            AyerTheme {
                LiveStreamScreen(
                    viewModel = viewModel,
                    userBalance = 0,
                    selectedStream = stream(),
                    streamMessages = emptyList(),
                    activeGift = null,
                    onNavigateToStore = {}
                )
            }
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("stream_connection_card").assertIsDisplayed()
    }
}
