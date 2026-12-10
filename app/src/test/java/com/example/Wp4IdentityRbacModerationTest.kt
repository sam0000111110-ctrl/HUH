package com.example

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.text.AnnotatedString
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.calls.LiveConnectionState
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
    fun `AgeVerificationGateScreen keeps the wall for a lock with no correction behind it`() {
        // A lock the server states no correctable reason for stays a card. There is no action behind
        // it, and a form the server would refuse is worse than a wall that explains why.
        val lockedUser = UserProfile(
            uid = "u_minor_1",
            name = "حساب قاصر",
            ageVerified = false,
            ageVerificationStatus = "REJECTED_UNDERAGE",
            underageLocked = true,
            underageLockedReason = null,
            status = "ACTIVE",
            statusReason = "أقل من 18 عاماً"
        )
        assertTrue(lockedUser.isAccountBlocked)

        composeRule.setContent {
            AyerTheme {
                AgeVerificationGateScreen(
                    userProfile = lockedUser,
                    ageSubmission = null,
                    isSubmitting = false,
                    errorMessage = null,
                    onSubmitAgeVerification = { _, _, _ -> },
                    onSignOut = {}
                )
            }
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("underage_lock_card").assertIsDisplayed()
        composeRule.onNodeWithTag("dob_input").assertDoesNotExist()
        composeRule.onNodeWithTag("submit_age_verification_button").assertDoesNotExist()
    }

    @Test
    fun `AgeVerificationGateScreen offers the form when the birth date can be corrected`() {
        // #814: a birth date under 18 is correctable, and the server clears the lock on a corrected
        // date that makes the person 18 or over. The client used to show only the card, so the
        // correction the server accepts could never be sent.
        val correctableUser = UserProfile(
            uid = "u_minor_2",
            name = "حساب قابل للتصحيح",
            ageVerified = false,
            ageVerificationStatus = "REJECTED_UNDERAGE",
            underageLocked = true,
            underageLockedReason = "UNDERAGE_SUBMISSION",
            // The date that got the account locked: the form must not open with it in the field.
            dob = "2010-05-05",
            status = "ACTIVE"
        )
        var submittedDob: String? = null
        var submittedConsent = false

        composeRule.setContent {
            AyerTheme {
                AgeVerificationGateScreen(
                    userProfile = correctableUser,
                    ageSubmission = null,
                    isSubmitting = false,
                    errorMessage = null,
                    onSubmitAgeVerification = { dob, terms, privacy ->
                        submittedDob = dob
                        submittedConsent = terms && privacy
                    },
                    onSignOut = {}
                )
            }
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("underage_lock_card").assertIsDisplayed()
        composeRule.onNodeWithTag("dob_input").assertIsDisplayed()
        // Empty, even though the profile carries the rejected date: pre-filling it would hand the
        // user back the mistake they came to fix, and typing would append to it.
        composeRule.onNodeWithTag("dob_input").assert(
            SemanticsMatcher.expectValue(SemanticsProperties.EditableText, AnnotatedString(""))
        )
        composeRule.onNodeWithTag("dob_input").performTextInput("1990-01-01")
        composeRule.onNodeWithTag("dob_input").assert(
            SemanticsMatcher.expectValue(SemanticsProperties.EditableText, AnnotatedString("1990-01-01"))
        )
        // The card and the form share a scrolling column, and on the default test window the
        // consents and the button sit below the fold: without scrolling, the clicks land nowhere
        // and the submit never reaches the caller.
        composeRule.onNodeWithTag("accept_terms_checkbox").performScrollTo().performClick()
        composeRule.onNodeWithTag("accept_privacy_checkbox").performScrollTo().performClick()
        composeRule.onNodeWithTag("submit_age_verification_button").performScrollTo().performClick()
        composeRule.waitForIdle()

        // The corrected adult date reaches the caller, which is what the server clears the lock on.
        assertEquals("1990-01-01", submittedDob)
        assertTrue(submittedConsent)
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
                    connectionState = LiveConnectionState.Idle,
                    onRetryConnection = {},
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
