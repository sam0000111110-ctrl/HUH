package com.example.ui.components

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H79: the connecting banner showed a latency it had invented (default 24ms) and narrated a
 * handshake it was not observing.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class ConnectingStatusBannerTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private fun banner(latencyMs: Int? = null) {
        // The banner runs an infinite ripple animation, so the clock is driven by hand instead of
        // waiting for an idle state that never arrives.
        composeTestRule.mainClock.autoAdvance = false
        composeTestRule.setContent {
            ConnectingStatusBanner(
                destinationLabel = "🇩🇪 ألمانيا",
                latencyMs = latencyMs
            )
        }
        composeTestRule.mainClock.advanceTimeBy(100)
    }

    @Test
    fun noMeasuredLatencyMeansNoLatencyBadge() {
        banner(latencyMs = null)

        val anyLatency = composeTestRule.onAllNodesWithText("ms", substring = true).fetchSemanticsNodes()
        assertTrue("a latency badge was drawn with no measurement behind it", anyLatency.isEmpty())
    }

    @Test
    fun aMeasuredLatencyIsShown() {
        banner(latencyMs = 42)
        composeTestRule.onNodeWithText("42ms ⚡").assertExists()
    }

    @Test
    fun theScriptedHandshakeStagesAreGone() {
        banner(latencyMs = null)
        // Let the old 4.5s phase cycle have run several stages if it still existed.
        composeTestRule.mainClock.advanceTimeBy(14_000)

        val scripted = composeTestRule.onAllNodesWithText("WebRTC", substring = true)
            .fetchSemanticsNodes() +
            composeTestRule.onAllNodesWithText("P2P", substring = true).fetchSemanticsNodes() +
            composeTestRule.onAllNodesWithText("المرشحين", substring = true).fetchSemanticsNodes()
        assertTrue("a scripted handshake stage was on screen", scripted.isEmpty())

        // The destination is real and still shown.
        composeTestRule.onNodeWithText("🇩🇪 ألمانيا").assertExists()
    }
}
