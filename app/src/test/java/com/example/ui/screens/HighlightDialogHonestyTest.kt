package com.example.ui.screens

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.ui.theme.AyerTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H153. The highlight dialog collected a title, a description and a tag, and its only caller showed
 * "published" and closed it. Nothing stored a highlight anywhere, so the app told the user their
 * highlight was published when no publication happened.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class HighlightDialogHonestyTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    @Test
    fun theDialogSaysTheFeatureIsNotAvailable() {
        composeTestRule.setContent {
            AyerTheme { CreateNewHighlightDialog(onDismiss = {}) }
        }
        composeTestRule.onNodeWithTag("highlight_publish_unavailable").assertIsDisplayed()
    }
}
