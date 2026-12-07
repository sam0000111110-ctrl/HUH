package com.example.ui.components

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import com.example.ui.theme.AyerTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The dialog was handed the stream id and the stream title and used neither. The title is on screen
 * now, and the id reaches the callback from the dialog's own parameter, so the room the reporter is
 * looking at and the room in the payload are the same value by construction.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class StreamReportDialogStreamRefTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `the dialog shows the room, and files the report against that same room`() {
        val filed = mutableListOf<Triple<String, String, String>>()
        composeRule.setContent {
            AyerTheme {
                LiveStreamReportDialog(
                    streamId = "stream_42",
                    streamTitle = "ليلة طرب",
                    hostName = "سامر",
                    onSubmitReport = { streamId, reason, details ->
                        filed += Triple(streamId, reason, details)
                        true
                    },
                    onDismiss = {}
                )
            }
        }

        composeRule.onNodeWithTag("report_stream_title").assertIsDisplayed()

        composeRule.onNodeWithTag("report_reason_row_1").performClick()
        composeRule.onNodeWithTag("submit_stream_report_button").performClick()
        composeRule.waitForIdle()

        assertEquals(1, filed.size)
        assertEquals("stream_42", filed.first().first)
        assertEquals("INAPPROPRIATE", filed.first().second)
    }
}
