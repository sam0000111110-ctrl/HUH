package com.example

import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import com.example.data.remote.PayoutRequestDto
import com.example.ui.screens.AgencyPayoutCard
import com.example.ui.theme.AyerTheme
import com.github.takahirom.roborazzi.RobolectricDeviceQualifiers
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The payout card in the three states the cancel action depends on.
 *
 * The point of the pictures is the difference between them: a request that is still waiting or
 * approved carries the cancel action, and a paid one does not, because the server refuses a cancel
 * on a decided request with 409. If a change ever renders the action on a paid request, the
 * screenshot changes and that is visible without an emulator.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = RobolectricDeviceQualifiers.Pixel8, sdk = [34])
class PayoutCancelScreenshotTest {

  @get:Rule val composeTestRule = createComposeRule()

  private fun payout(status: String) = PayoutRequestDto(
    id = "req_$status",
    uid = "host_1",
    displayName = "Sam",
    amountCoins = 500,
    usdEquivalentCents = 250L,
    payoutMethod = "BANK_TRANSFER",
    bankAccountHolder = "Sam A.",
    bankName = "CIB",
    ibanOrAccount = "EG380019000500000000263180002",
    ibanMasked = "************0002",
    status = status
  )

  private fun shot(status: String, name: String, expectCancel: Boolean, labelRes: Int? = null) {
    composeTestRule.setContent {
      AyerTheme {
        Column(
          modifier = Modifier
            .fillMaxWidth()
            .background(Color(0xFF101014))
            .padding(12.dp)
        ) {
          AgencyPayoutCard(payout = payout(status), onCancel = {})
        }
      }
    }
    // The picture is for a person to look at; these assertions are what make the test fail on its
    // own. A request that can still be cancelled shows the action, and a decided one does not,
    // because the server answers 409 for a cancel on a request that is already PAID or REJECTED.
    val tag = "cancel_payout_req_$status"
    if (expectCancel) {
      composeTestRule.onNodeWithTag(tag).assertIsDisplayed()
    } else {
      composeTestRule.onNodeWithTag(tag).assertDoesNotExist()
    }
    // The label is the other half of a state. Without its own branch a row falls through to the
    // pending label, which is exactly what a host would read as "still under review" after
    // cancelling. The expected text comes from the same resource the card reads, so this says
    // nothing about Arabic and stays right in every locale.
    if (labelRes != null) {
      composeTestRule.onNodeWithText(
        ApplicationProvider.getApplicationContext<Context>().getString(labelRes)
      ).assertIsDisplayed()
    }
    composeTestRule.onRoot()
      .captureRoboImage(filePath = "src/test/screenshots/payout_cancel_$name.png")
  }

  @Test
  fun pending_review_offers_the_cancel_action() = shot("PENDING_REVIEW", "pending", expectCancel = true)

  @Test
  fun approved_offers_the_cancel_action() = shot("APPROVED", "approved", expectCancel = true)

  @Test
  fun paid_has_no_cancel_action() = shot("PAID", "paid", expectCancel = false)

  // The cancel path writes this state itself: the server sets the row to CANCELLED and the list
  // returns it, so the row has to come back with no action on it and a label that says cancelled
  // rather than the "under review" fallback.
  // A status the app cannot read: the row has to say so rather than claim it is under review, and
  // it must offer nothing. If the when ever falls back to the pending label again, this fails.
  @Test
  fun an_unknown_status_says_unknown_and_offers_no_action() = shot(
    "",
    "unknown",
    expectCancel = false,
    labelRes = R.string.agency_status_unknown
  )

  @Test
  fun cancelled_has_no_cancel_action() = shot(
    "CANCELLED",
    "cancelled",
    expectCancel = false,
    labelRes = R.string.agency_status_cancelled
  )
}
