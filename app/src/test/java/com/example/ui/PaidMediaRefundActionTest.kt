package com.example.ui

import android.app.Application
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import com.example.R
import com.example.data.model.PrivateChatMessage
import com.example.ui.screens.ChatMessageBubble
import com.example.ui.theme.AyerTheme
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

// The buyer's refund action is only a door to the server: the app never decides whether a refund
// is due. These tests pin the door: it exists for a buyer who paid, it is absent for a buyer who
// has not, and tapping it calls the view model.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PaidMediaRefundActionTest {

    @get:Rule
    val composeRule = createComposeRule()

    private fun paidMessage(unlocked: Boolean) = PrivateChatMessage(
        senderId = "seller_uid",
        mediaUri = "https://example.invalid/paid.jpg",
        mediaPriceCoins = 50,
        isUnlocked = unlocked
    )

    @Test
    fun `a buyer who paid can ask for a refund from the bubble`() {
        var tapped = 0
        composeRule.setContent {
            AyerTheme {
                ChatMessageBubble(
                    message = paidMessage(unlocked = true),
                    currentUserUid = "buyer_uid",
                    onUnlock = { _, _ -> },
                    onRequestRefund = { tapped++ }
                )
            }
        }
        val label = ApplicationProvider.getApplicationContext<Application>()
            .getString(R.string.pchat_request_refund)
        composeRule.onNodeWithText(label).assertIsDisplayed()
        composeRule.onNodeWithText(label).performClick()
        composeRule.waitForIdle()
        assertTrue(tapped == 1)
    }

    @Test
    fun `a locked image offers no refund before it is bought`() {
        composeRule.setContent {
            AyerTheme {
                ChatMessageBubble(
                    message = paidMessage(unlocked = false),
                    currentUserUid = "buyer_uid",
                    onUnlock = { _, _ -> },
                    onRequestRefund = {}
                )
            }
        }
        val label = ApplicationProvider.getApplicationContext<Application>()
            .getString(R.string.pchat_request_refund)
        composeRule.onNodeWithText(label).assertDoesNotExist()
    }

    @Test
    fun `a buyer whose delivery failed after the charge can still ask for a refund`() {
        var tapped = 0
        composeRule.setContent {
            AyerTheme {
                ChatMessageBubble(
                    message = paidMessage(unlocked = false),
                    currentUserUid = "buyer_uid",
                    onUnlock = { _, _ -> },
                    onRequestRefund = { tapped++ },
                    buyerCharged = true
                )
            }
        }
        val label = ApplicationProvider.getApplicationContext<Application>()
            .getString(R.string.pchat_request_refund)
        composeRule.onNodeWithText(label).assertIsDisplayed()
        composeRule.onNodeWithText(label).performClick()
        composeRule.waitForIdle()
        assertTrue(tapped == 1)
    }

    @Test
    fun `the seller never sees a refund action on their own paid media`() {
        composeRule.setContent {
            AyerTheme {
                ChatMessageBubble(
                    message = paidMessage(unlocked = true),
                    currentUserUid = "seller_uid",
                    onUnlock = { _, _ -> },
                    onRequestRefund = {}
                )
            }
        }
        val label = ApplicationProvider.getApplicationContext<Application>()
            .getString(R.string.pchat_request_refund)
        composeRule.onNodeWithText(label).assertDoesNotExist()
    }
}
