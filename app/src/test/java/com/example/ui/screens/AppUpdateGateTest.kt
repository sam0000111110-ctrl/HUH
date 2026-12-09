package com.example.ui.screens

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The launch gate. Its whole contract is that the answer comes from the installed version code and
 * the number the server published on this launch, so the cases below are the published floor moving
 * around a fixed build.
 */
class AppUpdateGateTest {

    @Test
    fun aBuildBelowThePublishedFloorIsGated() {
        assertTrue(requiresUpdate(installedVersionCode = 1000099, publishedMinSupportedVersionCode = 1000100))
        assertTrue(requiresUpdate(installedVersionCode = 1000000, publishedMinSupportedVersionCode = 2000000))
    }

    @Test
    fun theFloorItselfIsAllowed() {
        // The floor is the lowest version that still works, not the first one that fails.
        assertFalse(requiresUpdate(installedVersionCode = 1000100, publishedMinSupportedVersionCode = 1000100))
    }

    @Test
    fun aBuildAboveTheFloorIsAllowed() {
        assertFalse(requiresUpdate(installedVersionCode = 1000101, publishedMinSupportedVersionCode = 1000100))
    }

    @Test
    fun noPublishedFloorIsNoGate() {
        // Absent, zero and negative all mean the server published no floor. The client never invents
        // one, and a failed fetch arrives here as null: a user whose server could not be reached
        // keeps the app they have.
        assertFalse(requiresUpdate(installedVersionCode = 1, publishedMinSupportedVersionCode = null))
        assertFalse(requiresUpdate(installedVersionCode = 1, publishedMinSupportedVersionCode = 0))
        assertFalse(requiresUpdate(installedVersionCode = 1, publishedMinSupportedVersionCode = -1))
    }

    @Test
    fun theAnswerFollowsTheFloorAndNothingElse() {
        // Same installed build, the floor moves up: the earlier "allowed" answer cannot survive it,
        // because nothing stores it.
        assertFalse(requiresUpdate(installedVersionCode = 1000099, publishedMinSupportedVersionCode = null))
        assertTrue(requiresUpdate(installedVersionCode = 1000099, publishedMinSupportedVersionCode = 1000100))
    }
}
