package com.example.util

/**
 * The tags a highlight can carry, and the exact values stored with it.
 *
 * These are content tags, not UI chrome: the value is written to the user's highlight document and
 * read back by every other surface, so it is canonical and deliberately not localized. Translating
 * the stored value would split one tag into ten, and a highlight made in German would stop matching
 * the same tag made in Arabic.
 *
 * Localizing what the chip *shows* while still storing the canonical value is the right next step,
 * and it needs a canonical id plus a migration for the highlights already stored under these
 * strings. Until that exists, one list, in one place, with the reason written down.
 */
object HighlightTags {
    const val LIVE = "#بث_مباشر"
    const val GLOBAL_CHAT = "#تواصل_عالمي"
    const val HIGHLIGHT = "#هايلايت"
    const val AGENCY_ACHIEVEMENT = "#إنجاز_الوكالة"
    const val VIP_GIFTS = "#هدايا_VIP"

    val all: List<String> = listOf(LIVE, GLOBAL_CHAT, HIGHLIGHT, AGENCY_ACHIEVEMENT, VIP_GIFTS)
}
