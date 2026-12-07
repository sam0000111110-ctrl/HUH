package com.example.ui.components

import android.content.Context
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.R
import com.example.data.model.ReportReasons
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** Proof only: the H82 test from #372, run against the pre-fix dialog on main. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class ProofH82PreFixTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    @Test
    fun aChosenReasonReachesTheServerAsAToken() {
        var submittedReason: String? = null
        composeTestRule.setContent {
            LiveStreamReportDialog(
                streamId = "stream-1",
                streamTitle = "بث تجريبي",
                hostName = "ريم محمد",
                onSubmitReport = { reason, _ ->
                    submittedReason = reason
                    true
                },
                onDismiss = {}
            )
        }
        composeTestRule.waitForIdle()

        val harassmentLabel = ApplicationProvider.getApplicationContext<Context>()
            .getString(R.string.report_reason_harassment)
        composeTestRule.onNodeWithText(harassmentLabel).performClick()
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithTag("submit_stream_report_button").performClick()
        composeTestRule.waitForIdle()

        assertEquals(ReportReasons.HARASSMENT, submittedReason)
    }
}
