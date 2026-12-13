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

    /**
     * A key in the map is not a load, and this is the path that proves it: FirestoreChatService.kt:923
     * emits the message list the delivery-failure listener holds, which is empty until the message
     * listener has answered. The chat that holds the debt gets a key with nothing in it, and the debt
     * has to survive that emission.
     */
    @Test
    fun `a debt survives the empty list the delivery-failure listener emits first`() {
        val entries = listOf(entry("chat_1", "m1"))
        val loaded = PaidMediaChargedLedger.loadedForPrune("chat_1", isReady = false, messageIds = emptySet())
        assertEquals(entries, PaidMediaChargedLedger.prune(entries, loaded))
    }

    @Test
    fun `with no chat open nothing is loaded`() {
        assertEquals(
            emptyMap<String, Set<String>>(),
            PaidMediaChargedLedger.loadedForPrune(null, isReady = true, messageIds = setOf("m1"))
        )
    }

    /** The gate above must not switch the prune off: a chat whose snapshot has arrived still drops its own debt. */
    @Test
    fun `a ready chat with an empty list still drops its own debt`() {
        val entries = listOf(entry("chat_1", "m1"), entry("chat_2", "m2"))
        val loaded = PaidMediaChargedLedger.loadedForPrune("chat_1", isReady = true, messageIds = emptySet())
        assertEquals(listOf(entry("chat_2", "m2")), PaidMediaChargedLedger.prune(entries, loaded))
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

    /**
     * The server's answer after a restart: the debts it names are added, the ones already held keep
     * their place and their chat, and nothing is dropped - a settled purchase is removed by the
     * caller, which is the only side that knows the answer said so.
     */
    @Test
    fun `merging the server answer adds what is missing and keeps what is held`() {
        val held = listOf(entry("friend_1", "m1"))
        val merged = PaidMediaChargedLedger.merge(held, listOf(entry("", "m2"), entry("", "m1")))
        assertEquals(listOf(entry("friend_1", "m1"), entry("", "m2")), merged)
        // Nothing new: the same list, so the caller can skip a write.
        assertEquals(held, PaidMediaChargedLedger.merge(held, listOf(entry("", "m1"))))
        assertEquals(held, PaidMediaChargedLedger.merge(held, emptyList()))
    }

    @Test
    fun `a merge that goes past the cap drops the oldest`() {
        val held = (1..PaidMediaChargedLedger.MAX_IDS).map { entry("friend_1", "m$it") }
        val merged = PaidMediaChargedLedger.merge(held, listOf(entry("", "m_new")))
        assertEquals(PaidMediaChargedLedger.MAX_IDS, merged.size)
        assertEquals("m2", merged.first().messageId)
        assertEquals("m_new", merged.last().messageId)
    }

    @Test
    fun `the persisted form round-trips with its chat`() {
        val entries = listOf(entry("chat_1", "m1"), entry("chat_2", "m2"))
        assertEquals(entries, PaidMediaChargedLedger.decode(PaidMediaChargedLedger.encode(entries)))
        assertEquals(emptyList<PaidMediaChargedLedger.Entry>(), PaidMediaChargedLedger.decode(""))
        assertEquals(setOf("m1", "m2"), PaidMediaChargedLedger.messageIds(entries))
    }
}
