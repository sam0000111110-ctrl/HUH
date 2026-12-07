package com.example.ui.components

import android.content.Context
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.R
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H83: the report dialog preselected the first reason, which is child safety - the one the backend
 * escalates as urgent. Opening the dialog and pressing submit filed an urgent safety report the
 * user never chose. Submit stays disabled until a reason is picked.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class LiveStreamReportDialogReasonTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private fun string(id: Int): String =
        ApplicationProvider.getApplicationContext<Context>().getString(id)

    @Test
    fun submitIsDisabledUntilAReasonIsChosen() {
        var submittedReason: String? = null
        composeTestRule.setContent {
            LiveStreamReportDialog(
                streamId = "stream-1",
                streamTitle = "بث تجريبي",
                hostName = "ريم محمد",
                onSubmitReport = { _, reason, _ ->
                    submittedReason = reason
                    true
                },
                onDismiss = {}
            )
        }
        composeTestRule.waitForIdle()

        composeTestRule.onNodeWithTag("submit_stream_report_button").assertIsNotEnabled()
        composeTestRule.onNodeWithTag("submit_stream_report_button").performClick()
        composeTestRule.waitForIdle()
        assertNull("nothing may be filed before a reason is chosen", submittedReason)

        composeTestRule.onNodeWithText(string(R.string.report_reason_child_safety)).performClick()
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithTag("submit_stream_report_button").assertIsEnabled()
    }
}
