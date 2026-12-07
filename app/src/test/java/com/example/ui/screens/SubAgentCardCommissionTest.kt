package com.example.ui.screens

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import com.example.data.model.SubAgentItem
import com.example.ui.theme.AyerTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The sub-agent card shows the commission the server recorded. It used to multiply the viewer's own
 * rate by the revenue on the device, which gave a different number whenever the sub-agent's rate
 * differed, and truncated the result.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SubAgentCardCommissionTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `the card shows the server's commission, not the viewer's rate applied to revenue`() {
        val subAgent = SubAgentItem(
            id = "sub-1",
            name = "وكيل",
            country = "مصر",
            hostsCount = 3,
            monthlyRevenueCoins = 999,
            agentCommissionEarned = 250
        )

        composeRule.setContent {
            AyerTheme {
                SubAgentCard(item = subAgent)
            }
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithText("+250 💎").assertIsDisplayed()
        composeRule.onNodeWithText("+199 💎").assertDoesNotExist()
        // The label must not quote a rate: this amount did not come from one.
        composeRule.onNodeWithText("20%", substring = true).assertDoesNotExist()
        composeRule.onNodeWithText("%20", substring = true).assertDoesNotExist()
    }
}
