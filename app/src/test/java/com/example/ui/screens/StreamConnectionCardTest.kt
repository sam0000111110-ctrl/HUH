package com.example.ui.screens

import androidx.compose.ui.test.assertDoesNotExist
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.calls.LiveConnectionRole
import com.example.calls.LiveConnectionState
import com.example.calls.LiveDisconnectReason
import com.example.ui.theme.AyerTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * The stream card renders the engine's connection state and nothing else.
 *
 * The screen used to decide this from its own `isStreaming` flag plus the presence of a video track,
 * which is also what a dead connection looks like, so a viewer whose token expired sat on
 * "connecting" for ever. These tests fail if the card goes back to a source of its own: a state that
 * says the session expired would render the connecting copy, and a state that says the room is still
 * worth another attempt would render no button.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [36])
class StreamConnectionCardTest {

    @get:Rule
    val composeRule = createComposeRule()

    private fun render(state: LiveConnectionState, onRetry: () -> Unit = {}) {
        composeRule.setContent {
            AyerTheme {
                StreamConnectionCard(state = state, onRetry = onRetry)
            }
        }
    }

    @Test
    fun `a connecting room says it is connecting and offers no retry`() {
        render(LiveConnectionState.Connecting(timesOutAtMs = 20_000L))

        composeRule.onNodeWithTag("stream_connection_title").assertIsDisplayed()
        composeRule.onNodeWithTag("stream_connection_retry").assertDoesNotExist()
    }

    @Test
    fun `reconnecting shows the attempt the engine is on`() {
        render(LiveConnectionState.Reconnecting(attempt = 3))

        val text = composeRule.onNodeWithTag("stream_connection_title")
            .fetchSemanticsNode()
            .config[androidx.compose.ui.semantics.SemanticsProperties.Text]
            .joinToString { it.text }
        assertEquals("the attempt count the engine reported must be the one on screen", true, text.contains("3"))
        composeRule.onNodeWithTag("stream_connection_retry").assertDoesNotExist()
    }

    @Test
    fun `an expired session says so instead of claiming to connect, and the retry runs the engine's way back`() {
        var retries = 0
        render(
            LiveConnectionState.Disconnected(
                reason = LiveDisconnectReason.TOKEN_EXPIRED,
                canRetry = true
            ),
            onRetry = { retries += 1 }
        )

        val text = composeRule.onNodeWithTag("stream_connection_title")
            .fetchSemanticsNode()
            .config[androidx.compose.ui.semantics.SemanticsProperties.Text]
            .joinToString { it.text }
        assertEquals("a disconnected room must not render the connecting copy", false, text.contains("..."))

        composeRule.onNodeWithTag("stream_connection_retry").assertIsDisplayed().performClick()
        assertEquals("the retry button must call the way back exactly once", 1, retries)
    }

    @Test
    fun `a stream the server ended offers no way back`() {
        render(
            LiveConnectionState.Disconnected(
                reason = LiveDisconnectReason.STREAM_ENDED,
                canRetry = false
            )
        )

        composeRule.onNodeWithTag("stream_connection_title").assertIsDisplayed()
        composeRule.onNodeWithTag("stream_connection_retry").assertDoesNotExist()
    }

    @Test
    fun `a connected room draws no card at all`() {
        render(LiveConnectionState.Connected(LiveConnectionRole.SUBSCRIBER))

        composeRule.onNodeWithTag("stream_connection_card").assertDoesNotExist()
    }
}
