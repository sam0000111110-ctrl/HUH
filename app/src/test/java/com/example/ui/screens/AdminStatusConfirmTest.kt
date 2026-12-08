package com.example.ui.screens

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.R
import com.example.data.model.AdminRoleScopes
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H48, at the screen that suspends and bans accounts.
 *
 * The three buttons fired on the first tap against whatever was in the UID box, with no
 * confirmation, and when the reason box was empty they wrote a canned sentence into the audit log
 * as the operator's reason. A mistyped UID therefore banned the wrong account and the record said
 * something nobody typed.
 *
 * These tests hold the two halves that can be held without a server lookup: nothing is applied on
 * one tap, and the reason is the operator's own.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class AdminStatusConfirmTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private val calls = mutableListOf<Triple<String, String, String>>()

    private fun render(lookup: (suspend (String) -> Result<com.example.data.remote.AdminUserSummaryDto?>)? = null) {
        calls.clear()
        composeTestRule.setContent {
            AdminPlatformQueuesTab(
                adminRole = AdminRoleScopes.MODERATION_ADMIN,
                ageSubmissions = emptyList(),
                payouts = emptyList(),
                reports = emptyList(),
                onRefresh = {},
                onReviewAge = { _, _, _ -> },
                onReviewPayout = { _, _, _, _ -> },
                onAssignRoles = { _, _, _, _, _ -> },
                onResolveReport = { _, _, _ -> },
                onUpdateUserStatus = { uid, status, reason -> calls.add(Triple(uid, status, reason)) },
                onLookupUser = lookup
            )
        }
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithTag("admin_queue_chip_user_status").performScrollTo().performClick()
        composeTestRule.waitForIdle()
    }

    @Test
    fun aBlankReasonBlocksTheActionInsteadOfBeingReplaced() {
        render()
        composeTestRule.onNodeWithTag("admin_status_target_uid_input").performScrollTo().performTextInput("uid-abc-123")
        composeTestRule.onNodeWithTag("admin_suspend_user_button").performScrollTo().performClick()
        composeTestRule.waitForIdle()

        assertEquals("nothing may be applied with no reason", 0, calls.size)
        composeTestRule.onNodeWithTag("admin_status_reason_required").assertExists()
        composeTestRule.onAllNodesWithTag("admin_status_confirm_button").assertCountEquals(0)
    }

    @Test
    fun theChangeIsAppliedOnlyAfterTheOperatorConfirmsIt() {
        render()
        composeTestRule.onNodeWithTag("admin_status_target_uid_input").performScrollTo().performTextInput("uid-abc-123")
        composeTestRule.onNodeWithTag("admin_status_reason_input").performScrollTo()
            .performTextInput("harassment report 4471")
        composeTestRule.onNodeWithTag("admin_ban_user_button").performScrollTo().performClick()
        composeTestRule.waitForIdle()

        assertEquals("one tap may not ban anyone", 0, calls.size)
        composeTestRule.onNodeWithTag("admin_status_confirm_body").assertExists()

        composeTestRule.onNodeWithTag("admin_status_confirm_button").performClick()
        composeTestRule.waitForIdle()

        assertEquals(1, calls.size)
        assertEquals(Triple("uid-abc-123", "BANNED", "harassment report 4471"), calls[0])
    }

    /**
     * The identity line. A UID nobody recognises has to say so before the operator bans it - that
     * is the whole point of looking it up.
     */
    @Test
    fun anUnknownUidSaysThereIsNoSuchAccount() {
        render(lookup = { _ -> Result.success(null) })
        val app = androidx.test.core.app.ApplicationProvider.getApplicationContext<android.app.Application>()
        composeTestRule.onNodeWithTag("admin_status_target_uid_input").performScrollTo().performTextInput("uid-nobody")
        composeTestRule.onNodeWithTag("admin_status_reason_input").performScrollTo().performTextInput("spam")
        composeTestRule.onNodeWithTag("admin_suspend_user_button").performScrollTo().performClick()
        composeTestRule.waitForIdle()

        composeTestRule.onNodeWithText(app.getString(R.string.admq_lookup_not_found)).assertExists()
        assertEquals("the lookup may not apply anything", 0, calls.size)
    }
}
