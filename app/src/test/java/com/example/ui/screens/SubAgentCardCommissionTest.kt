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
 * The sub-agent card shows the figures the server computed for that sub-agent, and shows nothing at
 * all when the server did not compute one. It used to multiply the viewer's own rate by the revenue
 * on the device, and the server used to send zero for both, so an agent read "+0 commission" as a
 * fact about a sub-agent who may have been earning for them.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SubAgentCardCommissionTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `the card shows the server's figures`() {
        composeRule.setContent {
            AyerTheme {
                SubAgentCard(
                    item = SubAgentItem(
                        id = "sub-1",
                        name = "وكيل",
                        country = "مصر",
                        hostsCount = 3,
                        monthlyRevenueCoins = 999,
                        agentCommissionEarned = 250,
                        commissionPercent = 20
                    )
                )
            }
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithText("+250 💎").assertIsDisplayed()
        composeRule.onNodeWithText("+199 💎").assertDoesNotExist()
        composeRule.onNodeWithText("999 💎").assertIsDisplayed()
    }

    @Test
    fun `a sub-agent with no attributed hosts shows no figures at all`() {
        composeRule.setContent {
            AyerTheme {
                SubAgentCard(
                    item = SubAgentItem(
                        id = "sub-2",
                        name = "وكيل جديد",
                        country = "مصر",
                        hostsCount = null,
                        monthlyRevenueCoins = null,
                        agentCommissionEarned = null
                    )
                )
            }
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithText("+0 💎").assertDoesNotExist()
        composeRule.onNodeWithText("0 💎").assertDoesNotExist()
        composeRule.onNodeWithText("+250 💎").assertDoesNotExist()
    }
}
