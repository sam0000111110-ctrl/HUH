package com.example.ui.screens

import android.content.Context
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.R
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H138's client half: the admin screen never showed the payout hold the server enforces.
 *
 * The guard is the second test. The DTO's `payoutHoldHours` used to default to 24, so a screen could
 * show a number the server had never sent. With the field nullable, null must render as "not
 * published" and nothing else - and the assertion is on the whole text, so any digit creeping back
 * through a default fails here.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class AdminPayoutHoldRowTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private fun row(hours: Int?) {
        composeTestRule.setContent { AdminPayoutHoldRow(hours) }
        composeTestRule.waitForIdle()
    }

    @Test
    fun `the served hold is what the screen shows`() {
        val expected = ApplicationProvider.getApplicationContext<Context>()
            .getString(R.string.agency_payout_hold_value, 48)
        row(48)
        composeTestRule.onNodeWithTag("admin_payout_hold_value").assertTextEquals(expected)
    }

    @Test
    fun `an unpublished hold shows no number at all`() {
        val unpublished = ApplicationProvider.getApplicationContext<Context>()
            .getString(R.string.agency_payout_hold_unpublished)
        row(null)
        composeTestRule.onNodeWithTag("admin_payout_hold_value").assertTextEquals(unpublished)
    }
}
