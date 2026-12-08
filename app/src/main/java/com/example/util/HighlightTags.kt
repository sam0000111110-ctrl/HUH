package com.example.util

/**
 * The tags a highlight can carry: the canonical id stored with it, the five Arabic literals
 * earlier builds stored instead, and the one place a stored value is read back.
 *
 * The id is what a highlight document carries from now on. It is deliberately not a display
 * string and not localized: translating the stored value would split one tag into ten, and a
 * highlight made in German would stop matching the same tag made in Arabic. What the chip
 * *shows* is the UI's business and comes from a string resource, so this file holds no Arabic
 * in the display path.
 *
 * The five legacy literals are kept only so that a document written by an earlier build still
 * resolves. They are not offered as choices, they are not in [all], and nothing new is written
 * with them; [fromStored] is what maps them forward. Delete them only when no stored document
 * can carry them any more.
 */
object HighlightTags {
    /** Canonical stored ids. Locale-independent. */
    const val LIVE = "live"
    const val GLOBAL_CHAT = "global_chat"
    const val HIGHLIGHT = "highlight"
    const val AGENCY_ACHIEVEMENT = "agency_achievement"
    const val VIP_GIFTS = "vip_gifts"

    /** What earlier builds wrote to the same field. Read-only history, see the class comment. */
    const val LEGACY_LIVE = "#بث_مباشر"
    const val LEGACY_GLOBAL_CHAT = "#تواصل_عالمي"
    const val LEGACY_HIGHLIGHT = "#هايلايت"
    const val LEGACY_AGENCY_ACHIEVEMENT = "#إنجاز_الوكالة"
    const val LEGACY_VIP_GIFTS = "#هدايا_VIP"

    /** The ids a new highlight may carry, in the order the picker shows them. */
    val all: List<String> = listOf(LIVE, GLOBAL_CHAT, HIGHLIGHT, AGENCY_ACHIEVEMENT, VIP_GIFTS)

    /** The five values an earlier build stored, in the same order. */
    val legacy: List<String> = listOf(
        LEGACY_LIVE,
        LEGACY_GLOBAL_CHAT,
        LEGACY_HIGHLIGHT,
        LEGACY_AGENCY_ACHIEVEMENT,
        LEGACY_VIP_GIFTS
    )

    private val storedToId: Map<String, String> = buildMap {
        all.forEach { put(it, it) }
        put(LEGACY_LIVE, LIVE)
        put(LEGACY_GLOBAL_CHAT, GLOBAL_CHAT)
        put(LEGACY_HIGHLIGHT, HIGHLIGHT)
        put(LEGACY_AGENCY_ACHIEVEMENT, AGENCY_ACHIEVEMENT)
        put(LEGACY_VIP_GIFTS, VIP_GIFTS)
    }

    /**
     * The canonical id for a value read out of a highlight document, or null when this build does
     * not know it.
     *
     * Null rather than a guess, and null rather than an exception: a document written by a newer
     * build, or a hand-edited one, must not crash a profile screen, and it must not be silently
     * filed under the wrong tag either. Surrounding whitespace is ignored; nothing else is.
     */
    fun fromStored(raw: String?): String? {
        val value = raw?.trim()
        if (value.isNullOrEmpty()) return null
        return storedToId[value]
    }
}
