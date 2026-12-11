package com.example.ui.screens

import android.app.Application
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertDoesNotExist
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.calls.LiveConnectionRole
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
 * isStreaming again would have kept both the card test and the seam test green.
 *
 * Two cases, because one is not enough and the obvious one is decorative on its own. A disconnected
 * engine draws the card, which is the state the seam exists for - but a card taken from the flag
 * alone passes that too: isStreaming starts true, and the card draws for any state. The Connected
 * case is what tells them apart. With Connected the gate says no card, the video branch needs a
 * track it does not have, and the screen draws neither - the branch block ends there - while a
 * flag-driven card still draws a card and fails the absence assertion.
 *
 * What this does not cover: the branch order inside the viewer when a track exists. The engine is
 * reachable from here (the view model's is the one the screen passes down), but a non-null
 * VideoTrack is not: nothing under app/src/test constructs one, and there is no hook for it.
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

    @Test
    fun aConnectedEngineDrawsNoCardEvenThoughTheScreenMeansToBeLive() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val viewModel = AyerViewModel(app)
        viewModel.callLiveKitEngine.publishConnectionStateForTest(
            LiveConnectionState.Connected(LiveConnectionRole.SUBSCRIBER)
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

        // A card here would mean the screen is drawing from its own isStreaming flag, which is true
        // in this render and true for any card branch written as `if (isStreaming)`.
        composeRule.onNodeWithTag("stream_connection_card").assertDoesNotExist()
    }
}
