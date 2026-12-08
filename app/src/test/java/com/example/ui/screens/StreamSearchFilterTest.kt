package com.example.ui.screens

import com.example.data.model.LiveStreamRoom
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * H50. The top-bar search switched to the Live tab and cleared itself, so the query never reached
 * the stream list: pressing enter on a host's name showed every room.
 */
class StreamSearchFilterTest {

    private fun room(host: String, title: String, agency: String? = null) =
        LiveStreamRoom(id = "id-$host", title = title, hostName = host, agencyName = agency)

    @Test
    fun noQueryMatchesEveryRoom() {
        val room = room("Sara", "ليلة طربية")
        assertTrue(matchesSearchQuery(room, null))
        assertTrue(matchesSearchQuery(room, ""))
        assertTrue(matchesSearchQuery(room, "   "))
    }

    @Test
    fun theHostNameIsSearchable() {
        val room = room("Sara", "ليلة طربية")
        assertTrue(matchesSearchQuery(room, "sara"))
        assertTrue(matchesSearchQuery(room, "SAR"))
        assertFalse(matchesSearchQuery(room, "Saraa"))
    }

    @Test
    fun theTitleAndAgencyAreSearchable() {
        val room = room("Sara", "ليلة طربية", "وكالة النور")
        assertTrue(matchesSearchQuery(room, "طربية"))
        assertTrue(matchesSearchQuery(room, "النور"))
        assertFalse(matchesSearchQuery(room, "مباراة"))
    }

    @Test
    fun aRoomWithNoAgencyIsNotMatchedByAgencyText() {
        val room = room("Sara", "ليلة طربية")
        assertFalse(matchesSearchQuery(room, "النور"))
    }
}
