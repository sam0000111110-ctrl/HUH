package com.example

import com.example.data.model.AccountStatus
import com.example.data.model.UserProfile
import com.example.data.remote.BackendUserDto
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * An account status that nobody sent is unknown, and unknown is not allowed. These cases fail on
 * the code before this change, where a blank remote status was written as ACTIVE and both gates
 * read a blank status as ACTIVE.
 */
class AccountStatusTest {

    @Test
    fun a_blank_remote_status_with_no_local_copy_is_unknown_and_not_active() {
        val resolved = AccountStatus.resolve("", null)

        assertEquals(AccountStatus.UNKNOWN, resolved)
        assertFalse("a blank remote status must not become an active account", AccountStatus.isActive(resolved))
    }

    @Test
    fun a_blank_remote_status_may_keep_a_local_status_that_came_from_a_real_one() {
        // Acceptable only because this local value was itself written from a remote status at some
        // point. The case that is not acceptable is the one above: nothing to keep, so nothing is
        // claimed. A blank remote can never be the thing that creates ACTIVE.
        assertEquals("SUSPENDED", AccountStatus.resolve("   ", "SUSPENDED"))
        assertFalse(AccountStatus.isActive(AccountStatus.resolve("", "SUSPENDED")))
        assertEquals(AccountStatus.UNKNOWN, AccountStatus.resolve("", ""))
    }

    @Test
    fun a_remote_status_wins_over_the_local_one() {
        assertEquals("BANNED", AccountStatus.resolve("banned", "ACTIVE"))
        assertFalse(AccountStatus.isActive(AccountStatus.resolve("BANNED", "ACTIVE")))
        assertTrue(AccountStatus.isActive(AccountStatus.resolve("active", null)))
    }

    @Test
    fun only_an_explicit_active_passes_the_gate() {
        assertFalse(AccountStatus.isActive(null))
        assertFalse(AccountStatus.isActive(""))
        assertFalse(AccountStatus.isActive("PENDING"))
        assertFalse(AccountStatus.isActive("UNKNOWN"))
        assertTrue(AccountStatus.isActive("ACTIVE"))
        assertTrue(AccountStatus.isActive(" active "))
        assertTrue(AccountStatus.isBlocked("suspended"))
        assertFalse(AccountStatus.isBlocked(AccountStatus.UNKNOWN))
    }

    @Test
    fun an_empty_backend_payload_does_not_pass_the_gate() {
        // The DTO's own default was the last place a missing status could have become ACTIVE.
        val dto = BackendUserDto()

        assertEquals(AccountStatus.UNKNOWN, dto.status)
        assertFalse(AccountStatus.isActive(dto.status))
    }

    @Test
    fun the_blocked_states_survive_resolution_so_their_copy_still_renders() {
        // The gate picks its banned, suspended and deleted copy by comparing this resolved value,
        // so resolution must not flatten a blocked state into anything else.
        assertEquals(AccountStatus.BANNED, AccountStatus.resolve("banned", null))
        assertEquals(AccountStatus.SUSPENDED, AccountStatus.resolve("SUSPENDED", "ACTIVE"))
        assertEquals(AccountStatus.DELETED, AccountStatus.resolve(" deleted ", null))
        assertTrue(AccountStatus.isBlocked(AccountStatus.resolve("banned", null)))
    }

    @Test
    fun a_new_profile_row_makes_no_claim_about_its_status() {
        assertEquals(AccountStatus.UNKNOWN, UserProfile().status)
        assertFalse(AccountStatus.isActive(UserProfile().status))
    }
}
