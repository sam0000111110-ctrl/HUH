package com.example.util

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The highlight tag catalog (H131).
 *
 * Two things are pinned here and both are the kind that break silently. The ids must stay
 * locale-independent, because they are the stored value and a translated one splits one tag into
 * ten. And the five legacy Arabic literals must keep resolving, because a highlight document
 * written by an earlier build carries one of them and nothing rewrites old documents.
 */
class HighlightTagsTest {

    @Test
    fun `the ids are lowercase ascii and carry no display text`() {
        HighlightTags.all.forEach { id ->
            assertEquals("id is lowercase: $id", id.lowercase(), id)
            assertTrue("id is ascii: $id", id.all { it in 'a'..'z' || it == '_' })
            assertFalse("id is not a hashtag: $id", id.startsWith("#"))
        }
        assertEquals("ids are distinct", HighlightTags.all.size, HighlightTags.all.toSet().size)
    }

    @Test
    fun `the choices are the five ids and nothing else`() {
        assertEquals(
            listOf("live", "global_chat", "highlight", "agency_achievement", "vip_gifts"),
            HighlightTags.all
        )
        HighlightTags.legacy.forEach { literal ->
            assertFalse("a legacy literal is not offered as a choice: $literal", literal in HighlightTags.all)
        }
    }

    @Test
    fun `a value written by an earlier build resolves to its id`() {
        assertEquals("live", HighlightTags.fromStored(HighlightTags.LEGACY_LIVE))
        assertEquals("global_chat", HighlightTags.fromStored(HighlightTags.LEGACY_GLOBAL_CHAT))
        assertEquals("highlight", HighlightTags.fromStored(HighlightTags.LEGACY_HIGHLIGHT))
        assertEquals("agency_achievement", HighlightTags.fromStored(HighlightTags.LEGACY_AGENCY_ACHIEVEMENT))
        assertEquals("vip_gifts", HighlightTags.fromStored(HighlightTags.LEGACY_VIP_GIFTS))
    }

    @Test
    fun `the legacy literals are exactly the five the earlier build stored`() {
        // Pinned as strings, not as references to the constants: a future cleanup that "removes
        // the Arabic" has to delete a test that says out loud what those documents carry.
        assertEquals(
            listOf("#بث_مباشر", "#تواصل_عالمي", "#هايلايت", "#إنجاز_الوكالة", "#هدايا_VIP"),
            HighlightTags.legacy
        )
    }

    @Test
    fun `an id resolves to itself`() {
        HighlightTags.all.forEach { id ->
            assertEquals(id, HighlightTags.fromStored(id))
        }
    }

    @Test
    fun `an unknown value is unknown rather than a guess`() {
        assertNull(HighlightTags.fromStored(null))
        assertNull(HighlightTags.fromStored(""))
        assertNull(HighlightTags.fromStored("   "))
        assertNull(HighlightTags.fromStored("#غير_معروف"))
        assertNull(HighlightTags.fromStored("Live"))
        assertNull(HighlightTags.fromStored("live!"))
    }

    @Test
    fun `surrounding whitespace is ignored and nothing else is`() {
        assertEquals("live", HighlightTags.fromStored(" live "))
        assertEquals("live", HighlightTags.fromStored(" #بث_مباشر\n"))
        assertNull(HighlightTags.fromStored("li ve"))
    }
}
