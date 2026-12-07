package com.example.ui.components

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.data.model.AppNotification
import com.example.data.model.NotificationType
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H85: coin amounts rendered as "+50 \uD83D\uDC8E". Everywhere else in the app coins are \uD83E\uDE99 and the
 * diamond glyph means stream support points, so a commission or referral payout was shown in the
 * unit the app uses for a different balance.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class NotificationCoinGlyphTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private fun card(amountCoins: Int) = AppNotification(
        title = "أرباح",
        message = "تم إضافة عمولة",
        type = NotificationType.COMMISSION_PAYOUT,
        amountCoins = amountCoins
    )

    @Test
    fun coinAmountUsesTheCoinGlyph() {
        composeTestRule.setContent {
            NotificationItemCard(notification = card(50), onClick = {})
        }
        composeTestRule.waitForIdle()

        composeTestRule.onNodeWithText("+50 \uD83E\uDE99").assertExists()
        composeTestRule.onNodeWithText("+50 \uD83D\uDC8E").assertDoesNotExist()
    }

    @Test
    fun noAmountMeansNoBadge() {
        composeTestRule.setContent {
            NotificationItemCard(
                notification = AppNotification(
                    title = "تنبيه",
                    message = "رسالة نظام",
                    type = NotificationType.SYSTEM_ALERT
                ),
                onClick = {}
            )
        }
        composeTestRule.waitForIdle()

        composeTestRule.onNodeWithText("\uD83E\uDE99", substring = true).assertDoesNotExist()
    }
}
