package com.example.ui.components

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import com.example.ui.theme.AyerTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The badge is a claim about a person: "this account was checked and is an adult". It used to be a
 * component with no inputs that always drew itself, which meant every caller that forgot to gate it
 * made that claim about whoever was on screen.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AgeVerifiedBadgeTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `no verification means no badge at all`() {
        composeRule.setContent {
            AyerTheme { AgeVerifiedBadge(verified = false) }
        }
        composeRule.onNodeWithTag("age_verified_badge").assertDoesNotExist()
    }

    @Test
    fun `a verified account gets the chip`() {
        composeRule.setContent {
            AyerTheme { AgeVerifiedBadge(verified = true) }
        }
        composeRule.onNodeWithTag("age_verified_badge").assertIsDisplayed()
    }
}
