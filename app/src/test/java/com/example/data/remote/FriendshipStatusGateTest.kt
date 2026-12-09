package com.example.data.remote

import com.example.R
import com.example.data.model.FriendItem
import com.example.data.model.FriendshipStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

/**
 * A friendship row that carries no readable status is not a friendship. The friends list used to
 * read a missing status as ACCEPTED, and the view model derives isAcceptedFriend from that list and
 * passes it to the direct-message gate, so the app answered Allowed for a row that recorded nothing.
 *
 * The boundary is not here and never was: it is the Firestore rule `canReceiveDirectMessage`
 * (H211, already on main), which reads the recipient's copy of the friendship -
 * `users/{recipientId}/friends/{senderId}.status == 'ACCEPTED'` - and refuses the message write
 * whatever the client believes. What this change fixes is the app disagreeing with that rule: the
 * gate said Allowed, so the user was offered a compose box whose send the rule then refused.
 *
 * The two sides read different documents on purpose. The app reads the sender's copy of the
 * friendship and the rule reads the recipient's, so the client boolean can never be the authority;
 * where they disagree the rule wins, and that direction is the safe one.
 */
class FriendshipStatusGateTest {

    /** Exactly how AyerViewModel derives the flag it passes to the gate. */
    private fun friendsOnlyGateFor(rawStatus: String?): DirectMessageGate =
        evaluateDirectMessageGate(
            profileVisibility = "PUBLIC",
            directMessagePermission = "FRIENDS_ONLY",
            isAcceptedFriend = FriendshipStatus.parse(rawStatus) == FriendshipStatus.ACCEPTED,
            isSenderVerified = false
        )

    @Test
    fun a_friend_row_with_no_status_does_not_pass_the_friends_only_gate() {
        // Before this change parse(null) answered ACCEPTED, so this case came back Allowed and the
        // app offered a compose box for a profile set to friends only. The rule refused the write
        // either way; what was wrong was the app telling the user the opposite.
        assertEquals(FriendshipStatus.UNKNOWN, FriendshipStatus.parse(null))
        assertEquals(DirectMessageGate.Blocked(R.string.err_friends_only), friendsOnlyGateFor(null))
    }

    @Test
    fun a_blank_or_unreadable_status_is_unknown() {
        assertEquals(FriendshipStatus.UNKNOWN, FriendshipStatus.parse(""))
        assertEquals(FriendshipStatus.UNKNOWN, FriendshipStatus.parse("   "))
        assertEquals(FriendshipStatus.UNKNOWN, FriendshipStatus.parse("SOMETHING_NEW"))
        assertNotEquals(FriendshipStatus.ACCEPTED, FriendshipStatus.parse("PENDING_INCOMING"))
    }

    @Test
    fun a_real_status_still_parses_and_a_real_friend_still_passes() {
        assertEquals(FriendshipStatus.ACCEPTED, FriendshipStatus.parse("ACCEPTED"))
        assertEquals(FriendshipStatus.ACCEPTED, FriendshipStatus.parse(" accepted "))
        assertEquals(FriendshipStatus.PENDING_INCOMING, FriendshipStatus.parse("PENDING_INCOMING"))
        assertEquals(DirectMessageGate.Allowed, friendsOnlyGateFor("ACCEPTED"))
    }

    @Test
    fun a_friend_item_built_without_a_status_makes_no_claim() {
        // The data class default was ACCEPTED as well, so a FriendItem assembled anywhere without
        // a status claimed an accepted friendship.
        val item = FriendItem(id = "u1", name = "n", country = "c")
        assertNotEquals(FriendshipStatus.ACCEPTED, item.status)
        assertEquals(FriendshipStatus.UNKNOWN, item.status)
    }
}
