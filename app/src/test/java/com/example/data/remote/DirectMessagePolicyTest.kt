package com.example.data.remote

import com.example.R
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The app-side direct-message gate. The point of these tests is the direction of the default: only
 * a permission the app actually read and understood may answer "allowed".
 */
class DirectMessagePolicyTest {

    private fun blockedRes(gate: DirectMessageGate): Int =
        (gate as DirectMessageGate.Blocked).messageRes

    @Test
    fun `a public profile that accepts everyone is allowed`() {
        val gate = evaluateDirectMessageGate(
            profileVisibility = "PUBLIC",
            directMessagePermission = "EVERYONE",
            isAcceptedFriend = false,
            isSenderVerified = false
        )
        assertTrue(gate is DirectMessageGate.Allowed)
    }

    @Test
    fun `missing fields fall back to the open defaults`() {
        val gate = evaluateDirectMessageGate(
            profileVisibility = null,
            directMessagePermission = null,
            isAcceptedFriend = false,
            isSenderVerified = false
        )
        assertTrue(gate is DirectMessageGate.Allowed)
    }

    @Test
    fun `a hidden profile refuses a stranger`() {
        val gate = evaluateDirectMessageGate("PRIVATE_HIDDEN", "EVERYONE", isAcceptedFriend = false, isSenderVerified = false)
        assertEquals(R.string.err_account_private, blockedRes(gate))
    }

    @Test
    fun `a hidden profile accepts an accepted friend`() {
        val gate = evaluateDirectMessageGate("PRIVATE_HIDDEN", "EVERYONE", isAcceptedFriend = true, isSenderVerified = false)
        assertTrue(gate is DirectMessageGate.Allowed)
    }

    @Test
    fun `nobody means nobody, friend or not`() {
        assertEquals(
            R.string.err_dm_disabled,
            blockedRes(evaluateDirectMessageGate("PUBLIC", "NOBODY", isAcceptedFriend = true, isSenderVerified = true))
        )
    }

    @Test
    fun `friends only splits on friendship`() {
        assertTrue(
            evaluateDirectMessageGate("PUBLIC", "FRIENDS_ONLY", isAcceptedFriend = true, isSenderVerified = false)
                is DirectMessageGate.Allowed
        )
        assertEquals(
            R.string.err_friends_only,
            blockedRes(evaluateDirectMessageGate("PUBLIC", "FRIENDS_ONLY", isAcceptedFriend = false, isSenderVerified = true))
        )
    }

    @Test
    fun `verified only splits on verification`() {
        assertTrue(
            evaluateDirectMessageGate("PUBLIC", "VERIFIED_VIP_ONLY", isAcceptedFriend = false, isSenderVerified = true)
                is DirectMessageGate.Allowed
        )
        assertEquals(
            R.string.err_verified_only,
            blockedRes(evaluateDirectMessageGate("PUBLIC", "VERIFIED_VIP_ONLY", isAcceptedFriend = true, isSenderVerified = false))
        )
    }

    @Test
    fun `a permission the app does not know is left to the rules`() {
        // Firestore rules remain the authority for a value added later; the app must not invent a
        // refusal for a setting it has never heard of.
        assertTrue(
            evaluateDirectMessageGate("PUBLIC", "SOMETHING_NEW", isAcceptedFriend = false, isSenderVerified = false)
                is DirectMessageGate.Allowed
        )
    }
}
