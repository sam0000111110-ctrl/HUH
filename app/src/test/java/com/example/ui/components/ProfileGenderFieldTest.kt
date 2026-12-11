package com.example.ui.components

import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.ui.theme.AyerTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * The profile control that lets a person declare a gender, which is the half the match filter was
 * missing: nothing in the app wrote this field, so `userGender` on every match request was "ANY"
 * and a gender filter could never exclude anyone (H146, refunded as GENDER_FILTER_UNAVAILABLE).
 *
 * Each case below names what it pins. The third is the one that matters to the filter: the value
 * the person chose is the value the request carries, and the unchosen option is not selected.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class ProfileGenderFieldTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private var reported: String? = null

    private fun render(initial: String) {
        composeTestRule.setContent {
            AyerTheme {
                ProfileGenderField(
                    value = initial,
                    femaleLabel = "female",
                    maleLabel = "male",
                    onValueChange = { reported = it }
                )
            }
        }
    }

    /** No gender declared means no chip is selected: the control does not default to either one. */
    @Test
    fun `a profile with no gender shows neither option selected`() {
        render(GENDER_UNSET)
        composeTestRule.onNodeWithTag("profile_gender_option_female").assertIsNotSelected()
        composeTestRule.onNodeWithTag("profile_gender_option_male").assertIsNotSelected()
    }

    /** Choosing an option reports that option, which is the value the profile then stores. */
    @Test
    fun `choosing female reports FEMALE and choosing male reports MALE`() {
        render(GENDER_UNSET)
        composeTestRule.onNodeWithTag("profile_gender_option_female").performClick()
        assertEquals(GENDER_FEMALE, reported)
        composeTestRule.onNodeWithTag("profile_gender_option_male").performClick()
        assertEquals(GENDER_MALE, reported)
    }

    /** A stored value renders as the selected option, and the other one stays unselected. */
    @Test
    fun `a stored FEMALE selects female and leaves male unselected`() {
        render(GENDER_FEMALE)
        composeTestRule.onNodeWithTag("profile_gender_option_female").assertIsSelected()
        composeTestRule.onNodeWithTag("profile_gender_option_male").assertIsNotSelected()
    }

    /** Tapping the option that is already selected clears the field, so the choice can be withdrawn. */
    @Test
    fun `tapping the selected option clears the field`() {
        render(GENDER_FEMALE)
        composeTestRule.onNodeWithTag("profile_gender_option_female").performClick()
        assertEquals(GENDER_UNSET, reported)
    }
}
