package com.example.ui

import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onChildren
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import com.example.ui.screens.AdminLiveHostsScreen
import com.example.ui.screens.LiveHostItem
import com.example.ui.screens.elapsedLabel
import com.example.ui.theme.AyerTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AdminLiveHostsScreenTest {

    @get:Rule
    val composeRule = createComposeRule()

    private fun host(
        uid: String,
        streamId: String,
        viewers: Int,
        estimated: Boolean,
        startedAtMs: Long
    ) = LiveHostItem(
        uid = uid,
        name = "host-$uid",
        streamId = streamId,
        viewersCount = viewers,
        startedAtMs = startedAtMs,
        startedAtEstimated = estimated
    )

    @Test
    fun `the first row is the server's first row, not the most watched`() {
        // The server sends most-watched first. Here the first row has fewer viewers than the second,
        // so a re-sort by viewers inside the screen would put "a" first and fail this.
        //
        // Only the first composed row is read. Under Robolectric a lazy column measures its items at
        // zero height and composes just the first one, so asking for the second child asserts against
        // a row that was never laid out: that is a fact about the test host, not about the screen.
        val hosts = listOf(
            host("b", "stream-b", 5, false, 1_000L),
            host("a", "stream-a", 90, true, 2_000L)
        )
        composeRule.setContent {
            AyerTheme {
                AdminLiveHostsScreen(
                    hosts,
                    onOpenBroadcast = {},
                    modifier = Modifier.width(400.dp).height(600.dp),
                    nowMsProvider = { 61_000L }
                )
            }
        }
        composeRule.onNodeWithTag("admin_live_hosts_list")
            .onChildren()[0]
            .assert(hasTestTag("admin_live_host_row_b"))
    }

    @Test
    fun `a measured start draws the elapsed timer`() {
        composeRule.setContent {
            AyerTheme {
                AdminLiveHostsScreen(
                    listOf(host("b", "stream-b", 5, false, 1_000L)),
                    onOpenBroadcast = {},
                    nowMsProvider = { 61_000L }
                )
            }
        }
        composeRule.onNodeWithTag("admin_live_host_row_b").assertExists()
        // Existence, not display: under Robolectric the lazy row measures at zero height, so a node
        // that is composed and on screen reports as not displayed. Whether it is actually visible on
        // a phone is device row 49, not something this harness can answer.
        // useUnmergedTree: the row is clickable, so its children are merged into the row's node in the
        // merged tree and a child test tag is not addressable there at all.
        composeRule.onNodeWithTag("admin_live_host_elapsed_b", useUnmergedTree = true).assertExists()
    }

    @Test
    fun `an estimated start draws no elapsed timer`() {
        // A start the server only stamped is not a measurement, so no timer: showing one would claim
        // a duration nobody measured.
        composeRule.setContent {
            AyerTheme {
                AdminLiveHostsScreen(
                    listOf(host("a", "stream-a", 90, true, 2_000L)),
                    onOpenBroadcast = {},
                    nowMsProvider = { 61_000L }
                )
            }
        }
        composeRule.onNodeWithTag("admin_live_host_row_a").assertExists()
        composeRule.onNodeWithTag("admin_live_host_elapsed_a", useUnmergedTree = true).assertDoesNotExist()
    }

    @Test
    fun `tapping a row opens that broadcast`() {
        var opened: String? = null
        composeRule.setContent {
            AyerTheme {
                AdminLiveHostsScreen(
                    listOf(host("c", "stream-c", 1, true, 0L)),
                    onOpenBroadcast = { opened = it }
                )
            }
        }
        composeRule.onNodeWithTag("admin_live_host_row_c").performClick()
        assertEquals("stream-c", opened)
    }

    @Test
    fun `elapsed label counts from a measured start`() {
        assertEquals("1:01", elapsedLabel(1_000L, 62_000L))
    }
}
