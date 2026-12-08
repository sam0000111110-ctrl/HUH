package com.example.ui.screens

import com.example.R
import com.example.util.HighlightTags
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * H131, client half. `HighlightTags.all` holds canonical stored ids, and the picker rendered them
 * raw, so the chips read `live` and `global_chat` in all ten locales.
 */
class HighlightTagLabelsTest {

    @Test
    fun everyOfferedTagHasItsOwnLabel() {
        val labels = HighlightTags.all.map { highlightTagLabelRes(it) }
        assertEquals(HighlightTags.all.size, labels.size)
        labels.forEach { assert(it != null) { "a tag the picker offers has no label" } }
        assertEquals("two tags share one label", labels.size, labels.distinct().size)
    }

    @Test
    fun theLabelsAreTheTagsInOrder() {
        assertEquals(R.string.up_tag_live, highlightTagLabelRes(HighlightTags.LIVE))
        assertEquals(R.string.up_tag_global_chat, highlightTagLabelRes(HighlightTags.GLOBAL_CHAT))
        assertEquals(R.string.up_tag_highlight, highlightTagLabelRes(HighlightTags.HIGHLIGHT))
        assertEquals(R.string.up_tag_agency_achievement, highlightTagLabelRes(HighlightTags.AGENCY_ACHIEVEMENT))
        assertEquals(R.string.up_tag_vip_gifts, highlightTagLabelRes(HighlightTags.VIP_GIFTS))
    }

    @Test
    fun aValueAnEarlierBuildStoredShowsTheSameLabel() {
        // The legacy literals resolve forward, so an old highlight does not lose its name.
        HighlightTags.legacy.forEachIndexed { index, legacy ->
            assertEquals(
                highlightTagLabelRes(HighlightTags.all[index]),
                highlightTagLabelRes(legacy)
            )
        }
    }

    @Test
    fun aValueThisBuildDoesNotKnowHasNoLabel() {
        assertNull(highlightTagLabelRes(null))
        assertNull(highlightTagLabelRes(""))
        assertNull(highlightTagLabelRes("#something_else"))
    }
}
