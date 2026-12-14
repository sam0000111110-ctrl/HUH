package com.example.ui.components

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The agent badge is a claim about a person, so the client must only draw it for the kind the server
 * publishes. These pin the rule: the published kind shows the chip, and nothing else does - no badge,
 * a blank, a different kind, or a string that merely looks close.
 */
class AgentBadgeTest {

    @Test
    fun `the kind the server publishes shows the chip`() {
        assertTrue(AgentBadge.visibleFor("AGENT"))
    }

    @Test
    fun `case and surrounding space do not invent a kind`() {
        assertTrue(AgentBadge.visibleFor(" agent "))
    }

    @Test
    fun `an account with no badge draws nothing`() {
        assertFalse(AgentBadge.visibleFor(null))
        assertFalse(AgentBadge.visibleFor(""))
        assertFalse(AgentBadge.visibleFor("   "))
    }

    @Test
    fun `another kind is not the agent badge`() {
        assertFalse(AgentBadge.visibleFor("USER"))
        assertFalse(AgentBadge.visibleFor("VERIFIED_ADULT"))
        assertFalse(AgentBadge.visibleFor("AGENTS"))
    }
}
