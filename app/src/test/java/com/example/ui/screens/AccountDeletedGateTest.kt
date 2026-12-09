package com.example.ui.screens

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.example.data.SecurityErrorState
import com.example.data.model.UserProfile
import com.example.data.model.isAccountBlocked
import com.example.data.remote.BackendPlatformApi
import com.example.ui.theme.AyerTheme
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import retrofit2.Response

/**
 * A deleted account must end on a terminal card with a way out, not walk into the shell and not
 * offer the age-verification form. The first test drives the 403 the server sends for it through
 * the same parsing the sync uses; the second renders the screen for the status that produces.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AccountDeletedGateTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `the 403 a deleted account gets from sync maps to the DELETED state`() {
        val body = """{"error":"ACCOUNT_DELETED","message":"deleted"}"""
            .toResponseBody("application/json".toMediaType())
        val res: Response<Any> = Response.error(403, body)

        val (code, sentence) = BackendPlatformApi.extractErrorInfo(res) { "fallback" }

        assertEquals("ACCOUNT_DELETED", code)
        assertEquals("deleted", sentence)
        assertEquals("DELETED", SecurityErrorState.forCode(code)?.accountBlockState)
    }

    @Test
    fun `a deleted profile is blocked even when it was age verified`() {
        assertTrue(UserProfile(status = "DELETED", ageVerified = true).isAccountBlocked)
    }

    @Test
    fun `the gate shows the deleted card with sign-out and no verification form`() {
        var signedOut = false
        composeRule.setContent {
            AyerTheme {
                AgeVerificationGateScreen(
                    userProfile = UserProfile(status = "DELETED", ageVerified = true),
                    ageSubmission = null,
                    isSubmitting = false,
                    errorMessage = null,
                    onSubmitAgeVerification = { _, _, _ -> },
                    onSignOut = { signedOut = true }
                )
            }
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("account_deleted_card").assertIsDisplayed()
        composeRule.onAllNodesWithTag("submit_age_verification_button").assertCountEquals(0)
        composeRule.onAllNodesWithTag("dob_input").assertCountEquals(0)
        composeRule.onNodeWithTag("sign_out_button").performScrollTo().performClick()
        assertTrue(signedOut)
    }
}
