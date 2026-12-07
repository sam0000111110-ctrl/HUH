package com.example.ui.screens

import android.app.Application
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.R
import com.example.ui.theme.AyerTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H25, at the deck that shows the price.
 *
 * The voice card printed the literal string "1🪙" while a voice match charges the VOICE price
 * (2 coins, plus the filter surcharge), and the VIP card printed no price at all although it runs
 * the same priced match as the main button. Each card now shows what the server will charge for
 * the button it belongs to.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class MatchDeckPriceTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private fun render(matchCost: Int, voiceMatchCost: Int) {
        composeTestRule.setContent {
            AyerTheme {
                MatchScreenBottomActionDeck(
                    matchCost = matchCost,
                    voiceMatchCost = voiceMatchCost,
                    onStartMatch = {},
                    onVoiceMatch = {},
                    onVipMatch = {},
                    onOpenClipManager = {}
                )
            }
        }
        composeTestRule.waitForIdle()
    }

    @Test
    fun theVoiceCardShowsTheVoicePriceAndNotOne() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        render(matchCost = 3, voiceMatchCost = 2)
        composeTestRule.onNodeWithText(app.getString(R.string.match_fast_1coin, 2)).assertIsDisplayed()
    }

    @Test
    fun theVipCardShowsThePriceItCharges() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        render(matchCost = 3, voiceMatchCost = 2)
        composeTestRule.onNodeWithText(app.getString(R.string.match_priority, 3)).assertIsDisplayed()
    }

    @Test
    fun theVoiceCardFollowsTheFilterSurcharge() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        render(matchCost = 7, voiceMatchCost = 6)
        composeTestRule.onNodeWithText(app.getString(R.string.match_fast_1coin, 6)).assertIsDisplayed()
    }
}
