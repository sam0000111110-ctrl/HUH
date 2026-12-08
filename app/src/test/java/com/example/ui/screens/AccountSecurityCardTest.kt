package com.example.ui.screens

import android.content.Context
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.R
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H53: the security card drew a green "account protected" badge and an "active session" pill
 * unconditionally. Nothing in it read a security state, and the app has one sign-in method and no
 * second factor, so both were assurances about something that does not exist. The card now states
 * the one fact it really has - when the account last signed in - without the claim.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class AccountSecurityCardTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    @Test
    fun theCardShowsTheSignInFactAndMakesNoProtectionClaim() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val protectedLabel = context.getString(R.string.up_account_protected)
        val activeSessionLabel = context.getString(R.string.up_active_session)

        composeTestRule.setContent {
            AccountSecurityCard(
                lastLoginTimestamp = "2026-12-08 05:00",
                lastLoginIpAndDevice = "Pixel 7 • Android 14"
            )
        }
        composeTestRule.waitForIdle()

        // The card is identified by its header, not by its tag: the Card carries two chained
        // testTag calls (security_subsection then account_security_card) and only the first of them
        // resolves on the node, so an assertion on the second reads as "the card is gone".
        composeTestRule.onNodeWithText(context.getString(R.string.up_security_section)).assertExists()
        composeTestRule.onNodeWithText("2026-12-08 05:00").assertExists()
        composeTestRule.onNodeWithText("Pixel 7 • Android 14").assertExists()

        composeTestRule.onNodeWithText(protectedLabel).assertDoesNotExist()
        composeTestRule.onNodeWithText(activeSessionLabel).assertDoesNotExist()
    }
}
