package com.example.ui.screens

import android.app.Application
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.R
import com.example.data.remote.FeatureFlagsDto
import com.example.ui.theme.AyerTheme
import com.example.util.usdForCoins
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H29, at the screen that shows the withdrawable balance in dollars.
 *
 * Both payout screens divided the coin balance by a literal 250. The payout route prices at
 * `coinsPerUsd` from `GET /api/pricing`, whose own default is 100, so the figure on screen was
 * only right while the server happened to use 250 - and when it did not, the screen promised an
 * amount the server would never pay.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class PayoutUsdRateTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    @Test
    fun theRateIsTheServersAndNotALiteral() {
        assertEquals("1.00", usdForCoins(250, 250))
        // The server's own default rate: 250 coins is $2.50, not $1.00.
        assertEquals("2.50", usdForCoins(250, 100))
        // A missing or nonsense rate is no figure at all: dividing by zero would be a crash and
        // substituting a rate would be the same bug this finding is about.
        assertNull(usdForCoins(250, 0))
        assertNull(usdForCoins(250, null))
        assertNull(usdForCoins(0, 100))
    }

    @Test
    fun anUnknownRateShowsNoDollarLine() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val modal = mutableStateOf(false)
        composeTestRule.setContent {
            AyerTheme {
                LazyColumn {
                    agenciesPayoutsTab(
                        featureFlags = FeatureFlagsDto(),
                        myPayouts = emptyList(),
                        showBankPayoutModalState = modal,
                        withdrawableCoins = 250,
                        coinsPerUsd = null,
                        nonWithdrawableEarningsCoins = 0
                    )
                }
            }
        }
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithText(app.getString(R.string.agency_usd_equiv, "2.50")).assertDoesNotExist()
        composeTestRule.onNodeWithText(app.getString(R.string.agency_coins_points, 250)).assertIsDisplayed()
    }

    @Test
    fun theWithdrawableFigureFollowsTheServerRate() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val modal = mutableStateOf(false)
        composeTestRule.setContent {
            AyerTheme {
                LazyColumn {
                    agenciesPayoutsTab(
                        featureFlags = FeatureFlagsDto(),
                        myPayouts = emptyList(),
                        showBankPayoutModalState = modal,
                        withdrawableCoins = 250,
                        coinsPerUsd = 100,
                        nonWithdrawableEarningsCoins = 0
                    )
                }
            }
        }
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithText(app.getString(R.string.agency_usd_equiv, "2.50")).assertIsDisplayed()
    }

    /**
     * H27. The payouts tab used to fall back to the earnings buckets when the wallet summary
     * carried no availability, and those buckets include the coins still inside the settlement
     * hold, so the fallback showed a figure the payout route refuses. No availability is now no
     * figure: the screen says it does not know instead of inventing one.
     */
    @Test
    fun noAvailabilityShowsNoFigureAtAll() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val modal = mutableStateOf(false)
        composeTestRule.setContent {
            AyerTheme {
                LazyColumn {
                    agenciesPayoutsTab(
                        featureFlags = FeatureFlagsDto(),
                        myPayouts = emptyList(),
                        showBankPayoutModalState = modal,
                        withdrawableCoins = null,
                        coinsPerUsd = 100,
                        nonWithdrawableEarningsCoins = 0
                    )
                }
            }
        }
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithTag("payout_balance_unknown").assertIsDisplayed()
        composeTestRule.onNodeWithText(app.getString(R.string.agency_withdrawable_unknown)).assertIsDisplayed()
        composeTestRule.onNodeWithText(app.getString(R.string.agency_coins_points, 0)).assertDoesNotExist()
        composeTestRule.onNodeWithText(app.getString(R.string.agency_usd_equiv, "0.00")).assertDoesNotExist()
    }

    /**
     * The non-withdrawable line: it explains the figure above it, so it renders only when there is
     * something to explain. A zero line would read as a state to act on, and a host with nothing of
     * that kind must see no line at all rather than "0 not withdrawable".
     */
    @Test
    fun theNonWithdrawableLineShowsAboveZero() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val modal = mutableStateOf(false)
        composeTestRule.setContent {
            AyerTheme {
                LazyColumn {
                    agenciesPayoutsTab(
                        featureFlags = FeatureFlagsDto(),
                        myPayouts = emptyList(),
                        showBankPayoutModalState = modal,
                        withdrawableCoins = 250,
                        coinsPerUsd = 100,
                        nonWithdrawableEarningsCoins = 300
                    )
                }
            }
        }
        composeTestRule.waitForIdle()
        val expected = app.resources.getQuantityString(R.plurals.up_nonwithdrawable_earnings, 300, 300)
        composeTestRule.onNodeWithTag("payout_nonwithdrawable_line").assertIsDisplayed()
        composeTestRule.onNodeWithText(expected).assertIsDisplayed()
        // The actionable figure is untouched by the line under it.
        composeTestRule.onNodeWithText(app.getString(R.string.agency_coins_points, 250)).assertIsDisplayed()
    }

    @Test
    fun theNonWithdrawableLineIsAbsentAtZero() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val modal = mutableStateOf(false)
        composeTestRule.setContent {
            AyerTheme {
                LazyColumn {
                    agenciesPayoutsTab(
                        featureFlags = FeatureFlagsDto(),
                        myPayouts = emptyList(),
                        showBankPayoutModalState = modal,
                        withdrawableCoins = 250,
                        coinsPerUsd = 100,
                        nonWithdrawableEarningsCoins = 0
                    )
                }
            }
        }
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithTag("payout_nonwithdrawable_line").assertDoesNotExist()
        composeTestRule.onNodeWithText(app.getString(R.string.agency_coins_points, 250)).assertIsDisplayed()
    }
}
