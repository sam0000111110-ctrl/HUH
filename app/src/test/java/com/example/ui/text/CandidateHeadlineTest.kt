package com.example.ui.text

import com.example.data.model.ActiveCallSession
import com.example.data.model.FriendItem
import com.example.data.model.MatchCandidate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The app must never put an age on screen that nothing computed. These tests pin the two halves of
 * that: an age the app does not know stays unknown all the way to the models, and the labels drop
 * the age instead of drawing a made-up one.
 */
class CandidateHeadlineTest {

    @Test
    fun `headline keeps a known age`() {
        assertEquals("سارة, 24", candidateHeadline("سارة", 24))
    }

    @Test
    fun `headline drops an unknown age`() {
        assertEquals("سارة", candidateHeadline("سارة", null))
    }

    @Test
    fun `call participant keeps a known age`() {
        assertEquals("سارة (24)", participantHeadline("سارة", 24))
    }

    @Test
    fun `call participant drops an unknown age`() {
        assertEquals("سارة", participantHeadline("سارة", null))
    }

    @Test
    fun `a friend row with no stored age carries no age`() {
        // Before this fix FriendItem defaulted to 24, so every friend without a stored age
        // (which is all of them: the friend document has no age field) was shown as 24.
        val friend = FriendItem(id = "u1", name = "سارة", country = "مصر")
        assertNull(friend.age)
    }

    @Test
    fun `a match candidate with no age carries no age`() {
        val candidate = MatchCandidate(
            id = "c1",
            name = "سارة",
            country = "مصر",
            countryCode = "EG",
            gender = "F",
            language = "ar",
            bio = "",
            interests = emptyList()
        )
        assertNull(candidate.age)
    }

    @Test
    fun `a call session with no age carries no age`() {
        // Before this fix the call overlay drew "name (23)" for every call that passed no age.
        val session = ActiveCallSession(participantName = "سارة")
        assertNull(session.participantAge)
    }
}
