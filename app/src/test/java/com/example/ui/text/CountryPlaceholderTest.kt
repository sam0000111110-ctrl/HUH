package com.example.ui.text

import com.example.calls.IncomingCallInvite
import com.example.data.model.ActiveCallSession
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * An unknown country is drawn as nothing. Before this, an incoming call with no country in its
 * payload was shown as being in Dubai, and the call screen drew a dangling separator.
 */
class CountryPlaceholderTest {

    @Test
    fun `a known country keeps its separator`() {
        assertEquals("مصر • ", countryWithSeparator("مصر"))
    }

    @Test
    fun `an unknown country draws nothing`() {
        assertEquals("", countryWithSeparator(""))
        assertEquals("", countryWithSeparator("   "))
    }

    @Test
    fun `an invite with no country carries no country`() {
        val invite = IncomingCallInvite(callId = "c1", roomName = "r1", callerId = "u1", callerName = "سارة")
        assertEquals("", invite.callerCountry)
    }

    @Test
    fun `a call session with no country carries no country`() {
        val session = ActiveCallSession(participantName = "سارة")
        assertEquals("", session.participantCountry)
    }
}
