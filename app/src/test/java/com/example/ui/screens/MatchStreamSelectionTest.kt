package com.example.ui.screens

import com.example.data.model.LiveStreamRoom
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * H40. The clip manager opened with the first room and kept that object for as long as it stayed
 * up, so a room that ended or was removed while the dialog was open stayed selected.
 */
class MatchStreamSelectionTest {

    private fun room(id: String) = LiveStreamRoom(id = id, title = "t-$id", hostName = "h-$id")

    @Test
    fun theChosenRoomStaysChosenWhileItExists() {
        val rooms = listOf(room("a"), room("b"), room("c"))
        assertEquals("b", resolveSelectedStream(rooms, "b")?.id)
    }

    @Test
    fun aChosenRoomThatLeftTheListFallsBackToTheFirstRoom() {
        val rooms = listOf(room("a"), room("c"))
        assertEquals("a", resolveSelectedStream(rooms, "b")?.id)
    }

    @Test
    fun withNoRoomsThereIsNothingSelected() {
        assertNull(resolveSelectedStream(emptyList(), "b"))
        assertNull(resolveSelectedStream(emptyList(), null))
    }

    @Test
    fun withNoChoiceTheFirstRoomIsSelected() {
        assertEquals("a", resolveSelectedStream(listOf(room("a"), room("b")), null)?.id)
    }
}
