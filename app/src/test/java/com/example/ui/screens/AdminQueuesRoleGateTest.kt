package com.example.ui.screens

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.data.model.AdminRoleScopes
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H43, at the composable the resolver feeds.
 *
 * The queues used to be reachable by anyone: the screen promoted NONE to SUPER_ADMIN, the tab added
 * GOVERNANCE unconditionally, and this composable promoted an unrecognised role again on its own.
 * These tests compose it with a role and check what it actually offers.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class AdminQueuesRoleGateTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private fun render(role: String) {
        composeTestRule.setContent {
            AdminPlatformQueuesTab(
                adminRole = role,
                ageSubmissions = emptyList(),
                payouts = emptyList(),
                reports = emptyList(),
                onRefresh = {},
                onReviewAge = { _, _, _ -> },
                onReviewPayout = { _, _, _, _ -> },
                onAssignRoles = { _, _, _, _, _ -> },
                onResolveReport = { _, _, _ -> }
            )
        }
        composeTestRule.waitForIdle()
    }

    @Test
    fun noRoleOffersNoQueueSections() {
        render(AdminRoleScopes.NONE)
        composeTestRule.onNodeWithTag("admin_platform_queues_tab").assertExists()
        composeTestRule.onAllNodesWithTag("admin_queue_chip_age").assertCountEquals(0)
        composeTestRule.onAllNodesWithTag("admin_queue_chip_payouts").assertCountEquals(0)
    }

    @Test
    fun anUnknownRoleIsTreatedAsNoRole() {
        render("PLATFORM_OWNER")
        composeTestRule.onNodeWithTag("admin_platform_queues_tab").assertExists()
        composeTestRule.onAllNodesWithTag("admin_queue_chip_age").assertCountEquals(0)
        composeTestRule.onAllNodesWithTag("admin_queue_chip_payouts").assertCountEquals(0)
    }

    @Test
    fun aFinanceAdminGetsThePayoutsQueueAndNotTheAgeQueue() {
        render(AdminRoleScopes.FINANCE_ADMIN)
        composeTestRule.onAllNodesWithTag("admin_queue_chip_payouts").assertCountEquals(1)
        composeTestRule.onAllNodesWithTag("admin_queue_chip_age").assertCountEquals(0)
    }
}
