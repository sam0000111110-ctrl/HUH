package com.example.calls

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * A call invitation carries the caller's name to the callee's incoming-call screen, and the rules
 * require it to equal the displayName on the caller's own users document. A blank name is therefore
 * not a degraded invitation but a refused one, so it must never be published.
 */
class CallInviteNameTest {

    @Test
    fun theDocumentNameIsWhatTheInvitationCarries() {
        assertEquals("Sam", inviteCallerName("Sam"))
        assertEquals("Sam", inviteCallerName("  Sam  "))
    }

    @Test
    fun noNameOnTheDocumentIsNoInvitation() {
        assertNull(inviteCallerName(null))
        assertNull(inviteCallerName(""))
        assertNull(inviteCallerName("   "))
    }
}
