package com.example.ui.components

import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** Proof only: the H83 test from #371, run against the pre-fix dialog on main. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class ProofH83PreFixTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    @Test
    fun submitIsDisabledUntilAReasonIsChosen() {
        composeTestRule.setContent {
            LiveStreamReportDialog(
                streamId = "stream-1",
                streamTitle = "بث تجريبي",
                hostName = "ريم محمد",
                onSubmitReport = { _, _ -> true },
                onDismiss = {}
            )
        }
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithTag("submit_stream_report_button").assertIsNotEnabled()
    }
}
