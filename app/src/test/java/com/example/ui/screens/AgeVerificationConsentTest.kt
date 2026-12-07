package com.example.ui.screens

import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performScrollTo
import com.example.data.model.UserProfile
import com.example.ui.theme.AyerTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Consent has to be an act for the submission in front of the user. A profile that already carries
 * an acceptance timestamp used to arrive with both boxes ticked, so a returning user could submit
 * consent they never gave for that submission.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AgeVerificationConsentTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `a previous acceptance does not tick the boxes for the next submission`() {
        val previouslyAccepted = UserProfile(
            acceptedTermsAt = 1_700_000_000_000L,
            acceptedPrivacyAt = 1_700_000_000_000L
        )

        composeRule.setContent {
            AyerTheme {
                AgeVerificationGateScreen(
                    userProfile = previouslyAccepted,
                    ageSubmission = null,
                    isSubmitting = false,
                    errorMessage = null,
                    onSubmitAgeVerification = { _, _, _ -> },
                    onSignOut = {}
                )
            }
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("accept_terms_checkbox").performScrollTo().assertIsOff()
        composeRule.onNodeWithTag("accept_privacy_checkbox").performScrollTo().assertIsOff()
    }
}
