package com.example.data.local

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The durable record behind the refund affordance on a paid message that was charged and not
 * delivered. It lived only in memory, so closing the app took the affordance away while the debt
 * stayed on the unlock document.
 *
 * The prune cases are the ones that matter: `_privateChatMessages` only holds the chats opened this
 * session, so a prune that looked at every loaded message at once would drop every debt in every
 * chat the buyer had not opened yet, which is the loss the record exists to prevent.
 */
class PaidMediaChargedLedgerTest {

    private fun entry(chat: String, message: String) = PaidMediaChargedLedger.Entry(chat, message)

    @Test
    fun `adding keeps the newest entry last and does not duplicate a re-add`() {
        val once = PaidMediaChargedLedger.add(emptyList(), "chat_1", "m1")
        val twice = PaidMediaChargedLedger.add(once, "chat_1", "m2")
        val again = PaidMediaChargedLedger.add(twice, "chat_1", "m1")
        assertEquals(listOf(entry("chat_1", "m2"), entry("chat_1", "m1")), again)
    }

    @Test
    fun `the cap drops the oldest and keeps the newest fifty`() {
        var entries: List<PaidMediaChargedLedger.Entry> = emptyList()
        for (i in 1..60) entries = PaidMediaChargedLedger.add(entries, "chat_1", "m$i")
        assertEquals(PaidMediaChargedLedger.MAX_IDS, entries.size)
        assertEquals("m60", entries.last().messageId)
        assertTrue("the oldest is dropped", entries.none { it.messageId == "m1" })
        assertTrue("the fifty-first newest survives", entries.any { it.messageId == "m11" })
    }

    /**
     * The defect this case exists for: a chat that has not been opened this session is not in the
     * map, and its debt has to survive a prune driven by a different chat being open.
     */
    @Test
    fun `pruning keeps a debt whose chat was never opened`() {
        val entries = listOf(entry("chat_open", "m_open"), entry("chat_closed", "m_closed"))
        val pruned = PaidMediaChargedLedger.prune(entries, mapOf("chat_open" to setOf("m_open")))
        assertEquals(entries, pruned)
    }

    @Test
    fun `pruning drops a debt whose message is gone from its own loaded chat`() {
        val entries = listOf(entry("chat_1", "gone"), entry("chat_1", "still_here"))
        val pruned = PaidMediaChargedLedger.prune(entries, mapOf("chat_1" to setOf("still_here")))
        assertEquals(listOf(entry("chat_1", "still_here")), pruned)
    }

    @Test
    fun `removing drops the delivered entry and leaves the others`() {
        val entries = listOf(entry("chat_1", "m1"), entry("chat_2", "m2"))
        assertEquals(listOf(entry("chat_2", "m2")), PaidMediaChargedLedger.remove(entries, "m1"))
    }

    /** An entry whose chat is unknown is kept, and it survives its own round-trip through the store. */
    @Test
    fun `an entry with an unknown chat survives the round-trip`() {
        val unknown = listOf(entry("", "m_unknown"))
        assertEquals(unknown, PaidMediaChargedLedger.decode(PaidMediaChargedLedger.encode(unknown)))
        // A record written before the chat was stored decodes to the same state rather than vanishing.
        assertEquals(unknown, PaidMediaChargedLedger.decode("m_unknown"))
    }

    @Test
    fun `the persisted form round-trips with its chat`() {
        val entries = listOf(entry("chat_1", "m1"), entry("chat_2", "m2"))
        assertEquals(entries, PaidMediaChargedLedger.decode(PaidMediaChargedLedger.encode(entries)))
        assertEquals(emptyList<PaidMediaChargedLedger.Entry>(), PaidMediaChargedLedger.decode(""))
        assertEquals(setOf("m1", "m2"), PaidMediaChargedLedger.messageIds(entries))
    }
}
