package com.example

import com.example.data.model.AdminRoleScopes
import com.example.data.remote.BadgeLevelDto
import com.example.ui.components.BadgeProgressMath
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BadgeSystemTest {

    private val levels = listOf(
        BadgeLevelDto(level = 1, nameAr = "برونزي", nameEn = "Bronze", minBroadcastSeconds = 5L * 3600, minTotalViews = 100),
        BadgeLevelDto(level = 2, nameAr = "فضي", nameEn = "Silver", minBroadcastSeconds = 25L * 3600, minTotalViews = 1_000),
        BadgeLevelDto(level = 3, nameAr = "ذهبي", nameEn = "Gold", minBroadcastSeconds = 100L * 3600, minTotalViews = 10_000)
    )

    @Test
    fun `computeLevel requires both hours and views thresholds`() {
        // Hours far past L1 but views below L1 -> stays at 0
        assertEquals(0, BadgeProgressMath.computeLevel(200L * 3600, 50, levels))
        // Views far past L1 but hours below L1 -> stays at 0
        assertEquals(0, BadgeProgressMath.computeLevel(1L * 3600, 50_000, levels))
        // L1 met, L2 hours not met -> level 1
        assertEquals(1, BadgeProgressMath.computeLevel(10L * 3600, 500, levels))
        // L2 met exactly, L3 not -> level 2
        assertEquals(2, BadgeProgressMath.computeLevel(25L * 3600, 1_000, levels))
        // Both thresholds met for level 3
        assertEquals(3, BadgeProgressMath.computeLevel(500L * 3600, 100_000, levels))
        // Below everything
        assertEquals(0, BadgeProgressMath.computeLevel(0, 0, levels))
    }

    @Test
    fun `progressFraction clamps between zero and one`() {
        assertEquals(0f, BadgeProgressMath.progressFraction(5, 5, 25), 0.0001f)
        assertEquals(0.5f, BadgeProgressMath.progressFraction(15, 5, 25), 0.0001f)
        assertEquals(1f, BadgeProgressMath.progressFraction(50, 5, 25), 0.0001f)
        // Degenerate range (no next level) reads as complete
        assertEquals(1f, BadgeProgressMath.progressFraction(5, 5, 5), 0.0001f)
    }

    @Test
    fun `format helpers render hours and compact views`() {
        assertEquals("0:00", BadgeProgressMath.formatBroadcastHours(0))
        assertEquals("5:30", BadgeProgressMath.formatBroadcastHours(5L * 3600 + 30 * 60))
        assertEquals("12345:00", BadgeProgressMath.formatBroadcastHours(12345L * 3600))
        assertEquals("999", BadgeProgressMath.formatViews(999))
        assertEquals("1.5K", BadgeProgressMath.formatViews(1_500))
        assertEquals("2.0M", BadgeProgressMath.formatViews(2_000_000))
    }

    @Test
    fun `badge admin scope is restricted to super admin`() {
        assertTrue(AdminRoleScopes.canReadBadges(AdminRoleScopes.SUPER_ADMIN))
        assertTrue(AdminRoleScopes.canWriteBadges(AdminRoleScopes.SUPER_ADMIN))
        assertFalse(AdminRoleScopes.canReadBadges(AdminRoleScopes.FINANCE_ADMIN))
        assertFalse(AdminRoleScopes.canWriteBadges(AdminRoleScopes.FINANCE_ADMIN))
        assertFalse(AdminRoleScopes.canReadBadges(AdminRoleScopes.MODERATION_ADMIN))
        assertFalse(AdminRoleScopes.canReadBadges(AdminRoleScopes.AGENCY_MANAGER))
        assertFalse(AdminRoleScopes.canReadBadges(AdminRoleScopes.NONE))
    }
}
