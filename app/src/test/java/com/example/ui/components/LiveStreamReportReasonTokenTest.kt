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
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H82: the dialog sent the translated label as the report reason for six of its seven reasons, so
 * the server received Arabic display text as the reason code and any wording change or locale
 * switch changed what was stored. Every row sends a token now.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class LiveStreamReportReasonTokenTest {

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
                onSubmitReport = { _, reason, _ ->
                    submittedReason = reason
                    true
                },
                onDismiss = {}
            )
        }
        composeTestRule.waitForIdle()

        // Harassment is one of the six that used to send its label instead of a token.
        val harassmentLabel = ApplicationProvider.getApplicationContext<Context>()
            .getString(R.string.report_reason_harassment)
        composeTestRule.onNodeWithText(harassmentLabel).performClick()
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithTag("submit_stream_report_button").performClick()
        composeTestRule.waitForIdle()

        assertEquals(ReportReasons.HARASSMENT, submittedReason)
        assertTrue("what travels is a token, never a label", ReportReasons.isToken(submittedReason!!))
    }
}
