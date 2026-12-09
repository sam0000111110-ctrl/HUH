package com.example.data.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The settings screen reads `users/{uid}.directMessagePermission` as an enum. `valueOf` throws on a
 * stored value that is not one of the four, the collector around it swallows the throw, and the
 * toggle keeps the value it already had - EVERYONE, its initial value - while
 * `evaluateDirectMessageGate` refuses every send for that same value. The screen then says anyone
 * may write and nobody can.
 */
class DirectMessagePermissionStoredValueTest {

    @Test
    fun a_value_the_app_cannot_read_does_not_leave_the_toggle_on_the_permissive_default() {
        // The assertion that fails on the old behaviour: EVERYONE, the initial value, instead of
        // NOBODY, which is what the gate's refusal looks like on the toggle.
        assertEquals(DirectMessagePermission.NOBODY, storedDirectMessagePermission("SOMETHING_NEW"))
    }

    @Test
    fun a_written_blank_is_refused_like_any_other_unreadable_value() {
        // The gate refuses a blank permission, so the toggle must not show it as open either.
        assertEquals(DirectMessagePermission.NOBODY, storedDirectMessagePermission(""))
    }

    @Test
    fun a_whitespace_only_value_is_refused_like_a_blank_one() {
        // Its own method, not a second assertion in the blank case: that one aborted at the blank
        // line in the red run, so the whitespace case never executed and read as passing.
        assertEquals(DirectMessagePermission.NOBODY, storedDirectMessagePermission("   "))
    }

    @Test
    fun a_field_that_was_never_written_still_shows_open() {
        // The product default, and not a corruption case: a new account accepts messages from
        // everyone until its owner closes it.
        assertEquals(DirectMessagePermission.EVERYONE, storedDirectMessagePermission(null))
    }

    @Test
    fun the_four_known_values_are_read_as_themselves() {
        // Messages on the assertions, because a failure on the first would hide the other three.
        assertEquals("EVERYONE", DirectMessagePermission.EVERYONE, storedDirectMessagePermission("EVERYONE"))
        assertEquals("lower case and padding", DirectMessagePermission.FRIENDS_ONLY, storedDirectMessagePermission(" friends_only "))
        assertEquals("VERIFIED_VIP_ONLY", DirectMessagePermission.VERIFIED_VIP_ONLY, storedDirectMessagePermission("VERIFIED_VIP_ONLY"))
        assertEquals("NOBODY", DirectMessagePermission.NOBODY, storedDirectMessagePermission("NOBODY"))
    }

    @Test
    fun parseOrNull_never_invents_a_value_and_never_throws() {
        assertNull("an unknown name", DirectMessagePermission.parseOrNull("SOMETHING_NEW"))
        assertNull("an empty string", DirectMessagePermission.parseOrNull(""))
        assertNull("whitespace only", DirectMessagePermission.parseOrNull("   "))
        assertNull("null", DirectMessagePermission.parseOrNull(null))
    }
}
