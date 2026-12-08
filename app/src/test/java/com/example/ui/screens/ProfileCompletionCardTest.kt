package com.example.ui.screens

import android.content.Context
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.R
import com.example.data.model.UserProfile
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H52: the card showed a "profile completion %" computed on the device from weights that exist
 * nowhere else, with a bundled placeholder avatar counted as a real photo and the "real name" test
 * compared against a localized default. The number is gone; the suggestions stay.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class ProfileCompletionCardTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    @Test
    fun aFreshAccountIsNotGivenAnInventedCompletionScore() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        // The state of an account that has set nothing: the model's own defaults.
        val fresh = UserProfile(uid = "u1", name = "مستخدم جديد", pointsBalance = 0)

        composeTestRule.setContent {
            ProfileCompletionCard(userProfile = fresh, onCompleteFieldClick = {})
        }
        composeTestRule.waitForIdle()

        composeTestRule.onNodeWithTag("profile_completion_card").assertExists()
        // No percentage and no progress bar: the score the card used to print for this account
        // was 30, from a placeholder avatar and a default name.
        composeTestRule.onNodeWithTag("profile_completion_progress").assertDoesNotExist()
        composeTestRule.onNodeWithText(context.getString(R.string.up_score_complete, 30)).assertDoesNotExist()
        composeTestRule.onNodeWithText(context.getString(R.string.up_score_complete, 0)).assertDoesNotExist()
        // The true part stays: the empty fields are still suggested.
        composeTestRule.onNodeWithText(context.getString(R.string.up_tip_bio)).assertExists()
        composeTestRule.onNodeWithText(context.getString(R.string.up_tip_email)).assertExists()
    }

    @Test
    fun aFilledProfileShowsNoSuggestions() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val filled = UserProfile(
            uid = "u2",
            name = "ريم محمد",
            country = "SA",
            bio = "مرحبا",
            phoneNumber = "+201211780776",
            email = "r@huh.app"
        )

        composeTestRule.setContent {
            ProfileCompletionCard(userProfile = filled, onCompleteFieldClick = {})
        }
        composeTestRule.waitForIdle()

        composeTestRule.onNodeWithText(context.getString(R.string.up_tip_bio)).assertDoesNotExist()
        composeTestRule.onNodeWithText(context.getString(R.string.up_tip_country)).assertDoesNotExist()
        composeTestRule.onNodeWithText(context.getString(R.string.up_tip_phone)).assertDoesNotExist()
        composeTestRule.onNodeWithText(context.getString(R.string.up_tip_email)).assertDoesNotExist()
    }
}
