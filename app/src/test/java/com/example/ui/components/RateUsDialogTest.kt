package com.example.ui.components

import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.R
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H92: the rate dialog opened with five stars already selected, so a user who tapped submit without
 * looking sent a five-star review they never gave, and the missions chip defaulted to a count of 3 -
 * a number nobody had claimed.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class RateUsDialogTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private fun dialog(missions: Int?, onRated: (Int) -> Unit = {}) {
        composeTestRule.setContent {
            RateUsDialog(
                completedMissionsCount = missions,
                onDismiss = {},
                onRated = { rating, _ -> onRated(rating) }
            )
        }
        composeTestRule.waitForIdle()
    }

    @Test
    fun `submit is disabled until a star is picked`() {
        dialog(missions = 2)
        composeTestRule.onNodeWithTag("submit_rating_btn").assertIsNotEnabled()
        composeTestRule.onNodeWithTag("rate_star_4").performClick()
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithTag("submit_rating_btn").assertIsEnabled()
    }

    @Test
    fun `the label describes the star the user picked`() {
        val two = ApplicationProvider.getApplicationContext<Context>().getString(R.string.rate_star_2)
        val five = ApplicationProvider.getApplicationContext<Context>().getString(R.string.rate_star_5)
        dialog(missions = 2)
        // With nothing chosen there is no label at all, which is the point: the old dialog opened
        // on five stars and described a five-star mood to somebody who had picked nothing.
        composeTestRule.onNodeWithText(five).assertDoesNotExist()
        composeTestRule.onNodeWithTag("rate_star_2").performClick()
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithText(two).assertExists()
    }

    @Test
    fun `no mission count means no mission chip`() {
        dialog(missions = null)
        composeTestRule.onNodeWithTag("rate_missions_chip").assertDoesNotExist()
    }

    @Test
    fun `a real mission count is shown`() {
        dialog(missions = 4)
        composeTestRule.onNodeWithTag("rate_missions_chip").assertExists()
    }
}
