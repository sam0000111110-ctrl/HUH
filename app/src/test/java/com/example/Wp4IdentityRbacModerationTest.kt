package com.example

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.data.model.AdminRoleScopes
import com.example.data.model.LiveStreamRoom
import com.example.data.model.UserProfile
import com.example.data.model.effectiveAdminRole
import com.example.data.model.hasAnyAdminPrivilege
import com.example.data.model.isAccountBlocked
import com.example.ui.screens.AdminPlatformQueuesTab
import com.example.ui.screens.AgeVerificationGateScreen
import com.example.ui.screens.LiveRoomViewer
import com.example.ui.theme.AyerTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

@RunWith(AndroidJUnit4::class)
@Config(sdk = [36])
class Wp4IdentityRbacModerationTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `AgeVerificationGateScreen locks underage users permanently and hides dob input`() {
        val underageUser = UserProfile(
            uid = "u_minor_1",
            name = "حساب قاصر",
            ageVerified = false,
            ageVerificationStatus = "REJECTED_UNDERAGE",
            underageLocked = true,
            status = "ACTIVE",
            statusReason = "أقل من 18 عاماً"
        )
        assertTrue(underageUser.isAccountBlocked)

        composeRule.setContent {
            AyerTheme {
                AgeVerificationGateScreen(
                    userProfile = underageUser,
                    ageSubmission = null,
                    isSubmitting = false,
                    errorMessage = null,
                    onSubmitAgeVerification = { _, _, _ -> },
                    onSignOut = {}
                )
            }
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("underage_permanent_lock_card").assertIsDisplayed()
        composeRule.onNodeWithTag("dob_input").assertDoesNotExist()
        composeRule.onNodeWithTag("submit_age_verification_button").assertDoesNotExist()
    }

    @Test
    fun `AgeVerificationGateScreen blocks BANNED and SUSPENDED accounts with status card`() {
        val bannedUser = UserProfile(
            uid = "u_ban_1",
            name = "مستخدم محظور",
            ageVerified = true,
            status = "BANNED",
            statusReason = "مخالفة سياسة الأمان"
        )
        assertTrue(bannedUser.isAccountBlocked)

        composeRule.setContent {
            AyerTheme {
                AgeVerificationGateScreen(
                    userProfile = bannedUser,
                    ageSubmission = null,
                    isSubmitting = false,
                    errorMessage = null,
                    onSubmitAgeVerification = { _, _, _ -> },
                    onSignOut = {}
                )
            }
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("account_status_blocked_card").assertIsDisplayed()
        composeRule.onNodeWithTag("dob_input").assertDoesNotExist()
        composeRule.onNodeWithTag("sign_out_button").assertIsDisplayed()
    }

    @Test
    fun `AdminRoleScopes enforces 4-role RBAC permission matrix accurately`() {
        // SUPER_ADMIN
        assertTrue(AdminRoleScopes.canAssignAdminRoles(AdminRoleScopes.SUPER_ADMIN))
        assertTrue(AdminRoleScopes.canReviewPayouts(AdminRoleScopes.SUPER_ADMIN))
        assertTrue(AdminRoleScopes.canModerateReports(AdminRoleScopes.SUPER_ADMIN))
        assertTrue(AdminRoleScopes.canManageHostApplications(AdminRoleScopes.SUPER_ADMIN))
        assertTrue(AdminRoleScopes.canWriteEconomyConfig(AdminRoleScopes.SUPER_ADMIN))

        // FINANCE_ADMIN
        assertTrue(AdminRoleScopes.canReviewPayouts(AdminRoleScopes.FINANCE_ADMIN))
        assertTrue(AdminRoleScopes.canReadEconomyConfig(AdminRoleScopes.FINANCE_ADMIN))
        assertTrue(AdminRoleScopes.canManageCalls(AdminRoleScopes.FINANCE_ADMIN))
        assertFalse(AdminRoleScopes.canWriteEconomyConfig(AdminRoleScopes.FINANCE_ADMIN))
        assertFalse(AdminRoleScopes.canReviewAge(AdminRoleScopes.FINANCE_ADMIN))
        assertFalse(AdminRoleScopes.canManageUserStatus(AdminRoleScopes.FINANCE_ADMIN))
        assertFalse(AdminRoleScopes.canAssignAdminRoles(AdminRoleScopes.FINANCE_ADMIN))

        // MODERATION_ADMIN
        assertTrue(AdminRoleScopes.canReviewAge(AdminRoleScopes.MODERATION_ADMIN))
        assertTrue(AdminRoleScopes.canModerateReports(AdminRoleScopes.MODERATION_ADMIN))
        assertTrue(AdminRoleScopes.canManageUserStatus(AdminRoleScopes.MODERATION_ADMIN))
        assertTrue(AdminRoleScopes.canReviewModerationSamples(AdminRoleScopes.MODERATION_ADMIN))
        assertFalse(AdminRoleScopes.canReviewPayouts(AdminRoleScopes.MODERATION_ADMIN))
        assertFalse(AdminRoleScopes.canManageHostApplications(AdminRoleScopes.MODERATION_ADMIN))

        // AGENCY_MANAGER
        assertTrue(AdminRoleScopes.canManageHostApplications(AdminRoleScopes.AGENCY_MANAGER))
        assertTrue(AdminRoleScopes.canWriteAgencyRoles(AdminRoleScopes.AGENCY_MANAGER))
        assertFalse(AdminRoleScopes.canReviewPayouts(AdminRoleScopes.AGENCY_MANAGER))
        assertFalse(AdminRoleScopes.canManageUserStatus(AdminRoleScopes.AGENCY_MANAGER))
        assertFalse(AdminRoleScopes.canAssignAdminRoles(AdminRoleScopes.AGENCY_MANAGER))

        // A bare isAdmin boolean is not a role. The legacy column grants nothing on its own: an
        // admin account carries an explicit role, and treating the boolean as SUPER_ADMIN is the
        // fail-open H43 removed.
        val legacyAdmin = UserProfile(isAdmin = true, adminRole = "NONE")
        assertEquals(AdminRoleScopes.NONE, legacyAdmin.effectiveAdminRole)
        assertFalse(legacyAdmin.hasAnyAdminPrivilege)
        // A role newer than this build is not the most powerful role this build knows.
        val futureRole = UserProfile(isAdmin = true, adminRole = "PLATFORM_OWNER")
        assertEquals(AdminRoleScopes.NONE, futureRole.effectiveAdminRole)
        // A role the build does know is honoured, whatever its casing.
        assertEquals(
            AdminRoleScopes.FINANCE_ADMIN,
            UserProfile(isAdmin = true, adminRole = " finance_admin ").effectiveAdminRole
        )
    }

    @Test
    fun `AdminPlatformQueuesTab exposes only FINANCE_ADMIN permitted queue chips`() {
        composeRule.setContent {
            AyerTheme {
                AdminPlatformQueuesTab(
                    adminRole = AdminRoleScopes.FINANCE_ADMIN,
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
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("admin_active_role_label").assertIsDisplayed()
        composeRule.onNodeWithTag("admin_queue_chip_payouts").assertIsDisplayed()
        composeRule.onNodeWithTag("admin_queue_chip_audit_logs").assertIsDisplayed()
        composeRule.onNodeWithTag("admin_queue_chip_age").assertDoesNotExist()
        composeRule.onNodeWithTag("admin_queue_chip_user_status").assertDoesNotExist()
        composeRule.onNodeWithTag("admin_queue_chip_roles").assertDoesNotExist()
    }

    @Test
    fun `LiveRoomViewer shows emergency stop button when authorized and invokes callback on confirm`() {
        var stoppedReason: String? = null
        val stream = LiveStreamRoom(
            id = "stream_wp4_test",
            title = "بث تجريبي",
            hostUid = "host_1",
            hostName = "سلمى",
            hostCountry = "السعودية",
            hostCountryCode = "SA",
            hostBio = "ترفيهي",
            category = "عام",
            viewersCount = 12,
            diamondsReceived = 50,
            imageResId = R.drawable.img_user_avatar
        )

        composeRule.setContent {
            AyerTheme {
                LiveRoomViewer(
                    stream = stream,
                    messages = emptyList(),
                    activeGift = null,
                    userBalance = 100,
                    gifts = emptyList(),
                    isHost = true,
                    showEmergencyStop = true,
                    onEmergencyStop = { reason -> stoppedReason = reason },
                    onClose = {},
                    onSendMessage = {},
                    onSendGift = {},
                    onNavigateToStore = {}
                )
            }
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("stream_emergency_stop_button").assertIsDisplayed().performClick()
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("confirm_emergency_stop_button").assertIsDisplayed().performClick()
        composeRule.waitForIdle()

        assertTrue(!stoppedReason.isNullOrBlank())
    }
}
