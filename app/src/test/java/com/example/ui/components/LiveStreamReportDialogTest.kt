package com.example.ui.components

import android.content.Context
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.R
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H75: the report dialog set its "report sent" state on the same line it fired the network call,
 * so a report that never left the device still told the user it was filed - including the
 * child-safety report, the one the backend escalates.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class LiveStreamReportDialogTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private fun string(id: Int): String =
        ApplicationProvider.getApplicationContext<Context>().getString(id)

    private fun dialog(accepted: Boolean) {
        composeTestRule.setContent {
            LiveStreamReportDialog(
                streamId = "room-1",
                streamTitle = "بث تجريبي",
                hostName = "ريم",
                onSubmitReport = { _, _, _ -> accepted },
                onDismiss = {}
            )
        }
        // H83: no reason is preselected any more, so the dialog cannot submit until one is chosen.
        composeTestRule.onNodeWithText(string(R.string.report_reason_child_safety)).performClick()
        composeTestRule.waitForIdle()
    }

    @Test
    fun failedSubmissionDoesNotClaimTheReportWasSent() {
        dialog(accepted = false)
        composeTestRule.onNodeWithTag("submit_stream_report_button").performClick()
        composeTestRule.waitForIdle()

        composeTestRule.onNodeWithText(string(R.string.report_sent_title)).assertDoesNotExist()
        composeTestRule.onNodeWithTag("report_submit_failed").assertExists()
        composeTestRule.onNodeWithTag("live_stream_report_dialog").assertExists()
    }

    @Test
    fun acceptedSubmissionShowsTheSentState() {
        dialog(accepted = true)
        composeTestRule.onNodeWithTag("submit_stream_report_button").performClick()
        composeTestRule.waitForIdle()

        composeTestRule.onNodeWithText(string(R.string.report_sent_title)).assertExists()
        composeTestRule.onNodeWithTag("report_submit_failed").assertDoesNotExist()
    }
}
