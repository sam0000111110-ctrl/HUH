package com.example.ui.components

import com.example.data.model.LiveStreamRoom
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The count on a category chip and the rooms the list actually shows are the same question asked
 * twice. They used to be answered by two different rules - the pill compared the room's category
 * with `equals` against the chip's aliases, the list used [StreamCategoryMatcher.matches], which
 * also accepts a category that merely contains an alias - so a room categorised
 * "ألعاب وجيمنج أونلاين" was shown under Gaming but not counted under it.
 */
class StreamCategoryMatcherCountTest {

    private fun room(id: String, category: String) =
        LiveStreamRoom(id = id, title = "stream $id", hostName = "host $id", category = category)

    private val rooms = listOf(
        room("a", "ألعاب وجيمنج أونلاين"), // contains the Gaming alias, is not equal to it
        room("b", "موسيقى"),
        room("c", "Gaming")
    )

    private fun chip(id: String) = StandardStreamCategories.first { it.id == id }

    @Test
    fun theCountPillCountsTheSameRoomsTheListShows() {
        val gaming = chip("Gaming")
        val shown = rooms.count { StreamCategoryMatcher.matches(it.category, gaming.id) }
        assertEquals("the filter itself shows the two Gaming rooms", 2, shown)
        assertEquals("the pill must count the rooms the list shows", shown, StreamCategoryMatcher.count(rooms, gaming))
    }

    @Test
    fun theAllChipCountsEveryLoadedRoom() {
        assertEquals(rooms.size, StreamCategoryMatcher.count(rooms, chip("ALL")))
    }

    @Test
    fun aChipTheMatcherDoesNotKnowCountsEveryRoomItShows() {
        val unknown = chip("Gaming").copy(id = "Cooking")
        val shown = rooms.count { StreamCategoryMatcher.matches(it.category, unknown.id) }
        assertEquals("an unknown chip shows the whole lobby", rooms.size, shown)
        assertEquals(shown, StreamCategoryMatcher.count(rooms, unknown))
    }
}
