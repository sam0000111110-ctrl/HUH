package com.example.ui.screens

import android.content.Context
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.data.model.ReportReasons
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H54: the profile report dialog sent the localized label as the reason for five of its six
 * choices, so the backend received Arabic display text on one device and English on another - a
 * different value per language and per wording change, which nothing can group or escalate on.
 *
 * Two checks, because the defect has two halves. The dialog has to send the token it holds for the
 * chosen row (that is the rendered half, below), and every one of the six rows has to hold a token
 * rather than its own label (that is the table, and it needs no rendered dialog to pin).
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class ReportUserBottomSheetReasonTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    @Test
    fun whatTheDialogSendsIsATokenAndNotTheLabelItShows() {
        var submitted: String? = null
        composeTestRule.setContent {
            ReportUserBottomSheet(
                targetUserId = "uid_target",
                targetUserName = "ريم محمد",
                onDismiss = {},
                onSubmitReport = { reason, _ -> submitted = reason }
            )
        }
        composeTestRule.waitForIdle()

        // The dialog opens with its first reason selected, so submitting without touching a row
        // still exercises the whole path: the row it holds, through the submit button, to the
        // callback the screen hands to the view model.
        composeTestRule.onNodeWithTag("submit_user_report_btn").performClick()
        composeTestRule.waitForIdle()

        assertEquals("the row the dialog opens on travels as its token", ReportReasons.HARASSMENT, submitted)
        assertTrue("what travels is a token, never a label", ReportReasons.isToken(submitted!!))
    }

    @Test
    fun everyChoiceHoldsATokenAndNoChoiceHoldsItsLabel() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        assertEquals("six labels and six tokens", REPORT_REASON_LABELS.size, REPORT_REASON_TOKENS.size)
        assertEquals("the dialog offers six reasons", 6, REPORT_REASON_TOKENS.size)
        assertEquals("no token repeats", REPORT_REASON_TOKENS.toSet().size, REPORT_REASON_TOKENS.size)

        REPORT_REASON_TOKENS.forEach { token ->
            assertTrue("$token must be a token the server knows", ReportReasons.isToken(token))
        }
        REPORT_REASON_LABELS.forEachIndexed { index, labelRes ->
            val label = context.getString(labelRes)
            assertNotEquals("the label for $labelRes must not be what travels", label, REPORT_REASON_TOKENS[index])
            assertTrue("a label must never be one of the tokens", !ReportReasons.isToken(label))
        }
    }
}
