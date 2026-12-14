package com.example.ui

import com.example.R
import com.example.data.remote.AgencyInviteDeliveryDto
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Which of the two sentences the inviter sees after an invite is created.
 *
 * The app used to say "the invite went to X" after every create. That is only true when a
 * notification reached a device, and delivery needs the invitee to already hold the contact on a
 * verified account: there is no SMS and no email in the backend, so the common case - inviting
 * somebody who is not a user yet - sends nothing at all.
 *
 * The server now answers with what it did, and this is the app's half of that answer. It is a pure
 * function of the response, so it is checked without a device, a server or a running app.
 */
class InviteNoticeTest {

    @Test
    fun `a delivered invite says it went to the person`() {
        assertEquals(
            R.string.vm_subagent_invited,
            inviteNoticeRes(AgencyInviteDeliveryDto(delivered = true, reasonCode = "DELIVERED"))
        )
    }

    @Test
    fun `an invite that reached nobody says it was saved`() {
        assertEquals(
            R.string.vm_subagent_invite_saved,
            inviteNoticeRes(AgencyInviteDeliveryDto(delivered = false, reasonCode = "NO_VERIFIED_ACCOUNT"))
        )
    }

    @Test
    fun `an answer with no delivery outcome is not read as delivered`() {
        // What a server that predates the field answers. Nothing in it says a notification went out,
        // so the app does not say one did.
        assertEquals(R.string.vm_subagent_invite_saved, inviteNoticeRes(null))
    }
}
