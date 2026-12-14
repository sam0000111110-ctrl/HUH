package com.example.data

import com.example.R
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The transfer screen's two rules without Compose: the server's refusal codes become the app's
 * sentences, and the amount is a whole number of coins within the balance. Nothing here decides who
 * may transfer - that is the server's answer - so nothing here can become a second source of truth.
 */
class AgentTransferRulesTest {

    @Test
    fun `the server's refusal codes each get their own sentence`() {
        assertEquals(R.string.agent_transfer_err_agent_only, AgentTransferRules.messageResFor("AGENT_ONLY"))
        assertEquals(R.string.agent_transfer_err_insufficient, AgentTransferRules.messageResFor("INSUFFICIENT_COINS"))
        assertEquals(R.string.agent_transfer_err_recipient_unknown, AgentTransferRules.messageResFor("RECIPIENT_NOT_FOUND"))
        assertEquals(R.string.agent_transfer_err_gift_gone, AgentTransferRules.messageResFor("GIFT_GRANT_ALREADY_TRANSFERRED"))
        assertEquals(R.string.agent_transfer_err_disabled, AgentTransferRules.messageResFor("FEATURE_DISABLED"))
    }

    @Test
    fun `case and padding do not change the code`() {
        assertEquals(R.string.agent_transfer_err_agent_only, AgentTransferRules.messageResFor(" agent_only "))
    }

    @Test
    fun `a code this build does not know is not guessed at`() {
        assertNull(AgentTransferRules.messageResFor("SOMETHING_NEW"))
        assertNull(AgentTransferRules.messageResFor(null))
    }

    @Test
    fun `the amount is whole, positive and within the balance`() {
        assertEquals(50, AgentTransferRules.amountFor("50", 100))
        assertEquals(100, AgentTransferRules.amountFor("100", 100))
        assertNull(AgentTransferRules.amountFor("0", 100))
        assertNull(AgentTransferRules.amountFor("-5", 100))
        assertNull(AgentTransferRules.amountFor("101", 100))
        assertNull(AgentTransferRules.amountFor("", 100))
        assertNull(AgentTransferRules.amountFor("abc", 100))
        assertNull(AgentTransferRules.amountFor("5", 0))
    }

    @Test
    fun `the recipient is trimmed, and something that is obviously not a uid is refused`() {
        assertEquals("abc123", AgentTransferRules.recipientFor("  abc123\n"))
        assertNull(AgentTransferRules.recipientFor("   "))
        assertNull(AgentTransferRules.recipientFor("Sam Adam"))
        assertNull(AgentTransferRules.recipientFor("sam@example.com"))
        assertNull(AgentTransferRules.recipientFor("x".repeat(129)))
    }

    @Test
    fun `the free part is what the wallet says, never more than the transfer`() {
        assertEquals(30, AgentTransferRules.freePartFor(50, 30))
        assertEquals(50, AgentTransferRules.freePartFor(50, 80))
        assertEquals(0, AgentTransferRules.freePartFor(50, 0))
        assertEquals(0, AgentTransferRules.freePartFor(0, 80))
    }
}
