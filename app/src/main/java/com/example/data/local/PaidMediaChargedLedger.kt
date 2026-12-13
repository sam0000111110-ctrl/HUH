package com.example.data.local

/**
 * The buyer's record of paid messages the server charged for and did not deliver a copy of.
 *
 * It exists because the affordance that gives those coins back used to live only in memory: the
 * message stayed locked, the debt stayed on the unlock document, and closing the app took away the
 * only way to ask for the money. The list is the durable half, kept in [AppPreferencesStore].
 *
 * An entry carries the chat it belongs to as well as the message, because the prune has to be per
 * chat. `_privateChatMessages` only ever holds the chats opened in this session, so a prune against
 * "the messages I can see" drops every debt in every chat the buyer has not opened - the exact loss
 * this record exists to prevent. With the chat on the entry, an entry is dropped only when its own
 * chat is loaded and its message is gone from it.
 *
 * Order is kept, oldest first, because the cap drops from the front. A `Set` would have lost that.
 */
object PaidMediaChargedLedger {

    /**
     * Fifty is a bound, not a policy.
     *
     * Three exits remove an entry: the stage is delivered, the refund succeeds, or the message it
     * names is gone from a chat that is loaded. The third only runs when that chat loads, so an entry
     * whose chat is never opened again - and whose seller deleted the listing, so the bubble never
     * renders and neither of the first two exits can run - would otherwise sit in DataStore for
     * ever. The cap keeps that pathological case from growing without limit; it is high enough that a
     * real buyer would have to be owed fifty refunds at once to lose one.
     */
    const val MAX_IDS = 50

    /** One debt: the chat it belongs to and the message inside it. */
    data class Entry(val chatId: String, val messageId: String)

    /** Adds [messageId] at the end, moving it there if it was already known, and drops the oldest past the cap. */
    fun add(entries: List<Entry>, chatId: String, messageId: String): List<Entry> {
        if (messageId.isBlank()) return entries
        return (entries.filterNot { it.messageId == messageId } + Entry(chatId, messageId)).takeLast(MAX_IDS)
    }

    /** Drops the entry for [messageId]. Used when the stage is delivered or the refund succeeds. */
    fun remove(entries: List<Entry>, messageId: String): List<Entry> =
        entries.filterNot { it.messageId == messageId }

    /**
     * Adds the debts a later answer names that this record does not already hold.
     *
     * Used for the server's answer, which is the only source that survives a restart when the
     * store's own write did not land, or when the charge was made on another device. Entries the
     * record already has keep their place and their chat: the local entry may carry a chat this
     * one does not, and rewriting it would only lose what the prune keys on. Nothing is removed
     * here - a debt is dropped by [remove], by [prune], or by the server saying it is settled.
     */
    fun merge(entries: List<Entry>, incoming: List<Entry>): List<Entry> {
        val known = entries.mapTo(mutableSetOf()) { it.messageId }
        val added = incoming.filter { it.messageId.isNotBlank() && known.add(it.messageId) }
        if (added.isEmpty()) return entries
        return (entries + added).takeLast(MAX_IDS)
    }

    /**
     * Drops an entry only when its own chat is in [loadedThreads] and the message is gone from it.
     *
     * [loadedThreads] maps a chat id to the message ids currently loaded for it. A chat that is not a
     * key means "not opened this session", which says nothing about the message, so its entries stay.
     */
    fun prune(entries: List<Entry>, loadedThreads: Map<String, Set<String>>): List<Entry> =
        entries.filter { entry ->
            val loaded = loadedThreads[entry.chatId] ?: return@filter true
            entry.messageId in loaded
        }.takeLast(MAX_IDS)

    /**
     * The chats a prune may judge: the one chat whose own snapshot has arrived, and nothing else.
     *
     * A key in the loaded map is not proof that a chat's messages are loaded. The map takes a key
     * from whichever of the chat's two listeners answers first, and the delivery-failure listener
     * answers with the message list it holds - empty until the message listener has answered. It
     * takes one from writers that are no load at all, too: the call-log append and the translate
     * reply both build it from an empty list. Pruning against either drops every debt in that chat
     * at the moment the buyer opens it to claim the refund, which is the loss this record exists to
     * prevent, so readiness is decided here and not by the shape of the map.
     */
    fun loadedForPrune(
        activeChatId: String?,
        isReady: Boolean,
        messageIds: Set<String>
    ): Map<String, Set<String>> =
        if (!isReady || activeChatId.isNullOrBlank()) emptyMap() else mapOf(activeChatId to messageIds)

    /** The message ids alone, which is what the bubble asks about. */
    fun messageIds(entries: List<Entry>): Set<String> = entries.map { it.messageId }.toSet()

    /**
     * The persisted form: `chatId|messageId` per line, oldest first, and `|messageId` when the chat
     * is unknown. Blank lines are dropped on the way back.
     */
    fun encode(entries: List<Entry>): String =
        entries.joinToString("\n") { "${it.chatId}|${it.messageId}" }

    fun decode(raw: String): List<Entry> =
        raw.split("\n")
            .map { it.trim() }
            .filter { it.isNotBlank() }
            .mapNotNull { line ->
                val cut = line.indexOf('|')
                // A line with no separator names a message whose chat was never recorded, so the
                // chat stays empty rather than being guessed or dropped: dropping it would lose a
                // debt, and [prune] keeps an entry whose chat is not a loaded key. A blank message
                // id is the one thing that cannot be kept, because it names nothing.
                val entry = if (cut < 0) Entry("", line) else Entry(line.substring(0, cut), line.substring(cut + 1))
                if (entry.messageId.isBlank()) null else entry
            }
            .takeLast(MAX_IDS)
}
