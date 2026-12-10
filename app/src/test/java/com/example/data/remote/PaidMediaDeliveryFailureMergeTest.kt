package com.example.data.remote

import com.example.data.model.PrivateChatMessage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test

/**
 * The merge that puts the seller's delivery-failure count onto the thread.
 *
 * The count is written by the backend on the seller-only protected document and the bubble renders
 * from the message document, so this function is the only place the two meet - and it is pure, which
 * is why it can be tested without Firestore or a device. What it must not do is invent a count for a
 * message the backend said nothing about, or lose one that arrived before the messages did.
 */
class PaidMediaDeliveryFailureMergeTest {

    private fun message(id: String) = PrivateChatMessage(id = id, senderId = "seller")

    @Test
    fun `a thread with no recorded failures comes out unchanged`() {
        val thread = listOf(message("m1"), message("m2"))
        assertSame(thread, applyDeliveryFailures(thread, emptyMap()))
    }

    @Test
    fun `a count attaches to the message it belongs to and to no other`() {
        val thread = listOf(message("m1"), message("m2"))
        val merged = applyDeliveryFailures(thread, mapOf("m2" to 3))
        assertEquals(0, merged[0].deliveryFailureCount)
        assertEquals(3, merged[1].deliveryFailureCount)
    }

    @Test
    fun `a count for a message outside the loaded window is dropped rather than invented`() {
        // The thread is a window of the newest messages; a listing older than it can have a count
        // and no bubble. The count is not attached to anything, and no message gains one.
        val merged = applyDeliveryFailures(listOf(message("m1")), mapOf("old" to 2))
        assertEquals(1, merged.size)
        assertEquals(0, merged[0].deliveryFailureCount)
    }

    @Test
    fun `a zero in the record leaves the message at zero, which is what the sentence keys off`() {
        val merged = applyDeliveryFailures(listOf(message("m1")), mapOf("m1" to 0))
        assertEquals(0, merged[0].deliveryFailureCount)
    }

    @Test
    fun `a count that arrives after the messages is applied on the next merge`() {
        // The two listeners fire in either order: this is the second pass, with the messages already
        // held and the count arriving late.
        val thread = listOf(message("m1"))
        assertEquals(0, applyDeliveryFailures(thread, emptyMap())[0].deliveryFailureCount)
        assertEquals(1, applyDeliveryFailures(thread, mapOf("m1" to 1))[0].deliveryFailureCount)
    }
}
