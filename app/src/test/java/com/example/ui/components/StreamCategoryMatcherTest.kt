package com.example.ui.components

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Pins the category filter's behaviour: a known chip matches the Arabic and the English spelling of
 * its category, and a chip the matcher does not know shows everything instead of hiding the lobby.
 */
class StreamCategoryMatcherTest {

    @Test
    fun allMatchesEveryRoom() {
        assertTrue(StreamCategoryMatcher.matches("Gaming", "ALL"))
        assertTrue(StreamCategoryMatcher.matches(null, "ALL"))
        assertTrue(StreamCategoryMatcher.matches("أي شيء", "الكل"))
    }

    @Test
    fun aKnownChipMatchesItsArabicAndEnglishSpelling() {
        assertTrue(StreamCategoryMatcher.matches("ألعاب", "Gaming"))
        assertTrue(StreamCategoryMatcher.matches("Gaming", "Gaming"))
        assertTrue(StreamCategoryMatcher.matches("موسيقى", "Music"))
        assertTrue(StreamCategoryMatcher.matches("تعارف وسوالف", "Just Chatting"))
        assertTrue(StreamCategoryMatcher.matches("تحديات", "Challenges & PK"))
        assertTrue(StreamCategoryMatcher.matches("Lifestyle", "Lifestyle"))
    }

    @Test
    fun aKnownChipDoesNotMatchAnotherCategory() {
        assertFalse(StreamCategoryMatcher.matches("ألعاب", "Music"))
        assertFalse(StreamCategoryMatcher.matches("موسيقى", "Gaming"))
        assertFalse(StreamCategoryMatcher.matches("", "Gaming"))
    }

    @Test
    fun aRoomWithNoCategoryDoesNotMatchAKnownChip() {
        assertFalse(StreamCategoryMatcher.matches(null, "Gaming"))
    }

    @Test
    fun anUnknownChipShowsEveryRoomInsteadOfHidingTheLobby() {
        assertTrue(StreamCategoryMatcher.matches("ألعاب", "Cooking"))
        assertTrue(StreamCategoryMatcher.matches(null, "Cooking"))
    }
}
