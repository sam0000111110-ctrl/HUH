package com.example.ui.components

import com.example.data.model.LiveStreamRoom

/**
 * Matches a live-stream room to a filter chip.
 *
 * The chips carry ids (`Gaming`, `Music`, ...) while the server sends each room's category as free
 * text in [com.example.data.model.LiveStreamRoom.category], with no id beside it. Until the server
 * sends a category id, matching is by alias: the Arabic label the app itself writes when a host
 * starts a broadcast, plus the English id.
 *
 * A chip id this table does not know matches every room. That is deliberate: an unknown chip must
 * never silently hide the whole lobby, which is what the old inline `contains` chain did.
 */
object StreamCategoryMatcher {

    private const val ALL = "ALL"
    private const val ALL_ARABIC = "الكل"

    private val ALIASES: Map<String, List<String>> = mapOf(
        "Gaming" to listOf("ألعاب", "Gaming"),
        "Music" to listOf("موسيقى", "Music"),
        "Just Chatting" to listOf("تعارف", "سوالف", "Chat"),
        "Challenges & PK" to listOf("تحديات", "PK"),
        "Lifestyle" to listOf("حياة", "Lifestyle")
    )

    /**
     * The number a chip's pill shows for [rooms].
     *
     * This has to be the same rule the list itself is filtered by ([matches]); a pill that counts
     * with a different rule than the one the cards are shown with says one number and shows another.
     */
    fun count(rooms: List<LiveStreamRoom>, category: StreamCategory): Int =
        if (category.id == ALL || category.id == ALL_ARABIC) {
            rooms.size
        } else {
            rooms.count { room ->
                room.category.equals(category.id, ignoreCase = true) ||
                    category.aliases.any { alias -> room.category.equals(alias, ignoreCase = true) }
            }
        }

    fun matches(roomCategory: String?, selectedCategoryId: String): Boolean {
        if (selectedCategoryId == ALL || selectedCategoryId == ALL_ARABIC) return true
        val aliases = ALIASES[selectedCategoryId] ?: return true
        val category = roomCategory ?: return false
        return category.equals(selectedCategoryId, ignoreCase = true) ||
            aliases.any { alias -> category.contains(alias, ignoreCase = true) }
    }
}
