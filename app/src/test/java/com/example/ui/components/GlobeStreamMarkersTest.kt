package com.example.ui.components

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import com.example.data.model.LiveStreamRoom
import com.example.ui.theme.AyerTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The lobby globe took the rooms it was given and drew nothing with them, so a caller that passed
 * its rooms got an empty globe and no error. Every room is a marker now, and tapping it opens it.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class GlobeStreamMarkersTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `each room on the globe is a marker, and tapping one opens that room`() {
        composeRule.mainClock.autoAdvance = false
        val opened = mutableListOf<String>()
        val rooms = listOf(
            LiveStreamRoom(id = "s1", title = "غرفة ١", hostName = "سامر"),
            LiveStreamRoom(id = "s2", title = "غرفة ٢", hostName = "ندى")
        )

        composeRule.setContent {
            AyerTheme {
                LiveStreamGlobeBackground(
                    backgroundStreams = rooms,
                    onSelectStream = { opened += it.id }
                )
            }
        }
        composeRule.mainClock.advanceTimeBy(64)

        composeRule.onNodeWithTag("globe_stream_marker_s1").performClick()
        composeRule.onNodeWithTag("globe_stream_marker_s2").performClick()

        assertEquals(listOf("s1", "s2"), opened)
    }
}
