package com.example.ui.components

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.example.ui.locale.AppLanguage
import com.example.ui.theme.AyerTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Choosing a language and applying it are two steps, and they used to be one and a half: the row
 * called onLanguageSelected itself, and Apply called it again with the same value. So the change
 * went through twice, and Apply did nothing its own first tap had not already done.
 *
 * The sheet body is exercised on its own here, inside a scrollable host, so the taps land the way
 * they do on a phone instead of depending on where the sheet window happens to be.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class LanguageSelectionApplyTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `tapping a language selects it and changes nothing until Apply`() {
        val applied = mutableListOf<AppLanguage>()
        composeRule.setContent {
            AyerTheme {
                Column(modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                    LanguageSelectionSheetContent(
                        currentLanguage = AppLanguage.ARABIC,
                        onLanguageSelected = { applied += it },
                        onDismiss = {}
                    )
                }
            }
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("language_option_${AppLanguage.ENGLISH.code}")
            .performScrollTo()
            .performClick()
        composeRule.waitForIdle()
        assertEquals("selecting a language must not change it", emptyList<AppLanguage>(), applied)

        composeRule.onNodeWithTag("apply_language_button")
            .performScrollTo()
            .performClick()
        composeRule.waitForIdle()
        assertEquals("Apply commits exactly once", listOf(AppLanguage.ENGLISH), applied)
    }
}
