package com.example.util

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * H34. The paid-media gate decides whether a buyer sees bytes that were only delivered after the
 * server charged them. It used to be `uri.contains("delivered_paid")`, which any uri could satisfy.
 */
class PaidMediaGateTest {

    @Test
    fun aUriTheDeliveryStepWrotePasses() {
        assertTrue(isDeliveredPaidUri("delivered_paid/clip.mp4"))
        assertTrue(isDeliveredPaidUri("/data/user/0/com.example/files/delivered_paid/clip.mp4"))
        assertTrue(isDeliveredPaidUri("content://com.example.provider/paid/delivered_paid/clip.mp4"))
        assertTrue(isDeliveredPaidUri("https://cdn.example/a/b/delivered_paid/clip.mp4?token=abc"))
    }

    @Test
    fun aUriThatMerelyContainsTheCharactersDoesNotPass() {
        // A filename that ends with the segment is not the segment.
        assertFalse(isDeliveredPaidUri("https://cdn.example/a/notdelivered_paid/clip.mp4"))
        // Neither is a folder that only starts with it.
        assertFalse(isDeliveredPaidUri("https://cdn.example/a/delivered_paid_extra/clip.mp4"))
        // Nor a query string, nor a fragment: only the path counts.
        assertFalse(isDeliveredPaidUri("https://cdn.example/a/clip.mp4?folder=delivered_paid"))
        assertFalse(isDeliveredPaidUri("https://cdn.example/a/clip.mp4#delivered_paid"))
        assertFalse(isDeliveredPaidUri("delivered_paid"))
    }

    @Test
    fun aUriWeCannotReadDoesNotPass() {
        assertFalse(isDeliveredPaidUri(null))
        assertFalse(isDeliveredPaidUri(""))
        assertFalse(isDeliveredPaidUri("   "))
    }

    // D2. `mediaUri` on a chat message is a client write. A modified sender can put a readable
    // object there - no price, no protected document, nothing scored - so the receiving side decides
    // what may reach the loader, and this is the only place that decides it.
    @Test
    fun aFreeImageOnTheReadableChatPathIsNotRenderedForTheRecipient() {
        val readable = "https://firebasestorage.googleapis.com/v0/b/huh.appspot.com/o/private_chats%2Fc1%2Fu1%2Fm1.jpg?alt=media&token=t"
        assertFalse(recipientMayRenderMedia(isMe = false, isUnlocked = false, mediaUri = readable))
        // The sender still sees their own copy.
        assertTrue(recipientMayRenderMedia(isMe = true, isUnlocked = false, mediaUri = readable))
    }

    @Test
    fun bytesInsideTheDocumentAreNeverRenderedForTheRecipient() {
        val inline = "data:image/jpeg;base64,/9j/4AAQSkZJRg=="
        assertFalse(recipientMayRenderMedia(isMe = false, isUnlocked = false, mediaUri = inline))
        // Even an unlocked message does not make document bytes into delivered ones.
        assertFalse(recipientMayRenderMedia(isMe = false, isUnlocked = true, mediaUri = inline))
    }

    @Test
    fun aDeliveredObjectIsRenderedForTheRecipient() {
        val delivered = "https://firebasestorage.googleapis.com/v0/b/huh.appspot.com/o/delivered_paid%2Fc1%2Fm1.jpg?alt=media&token=t"
        assertTrue(recipientMayRenderMedia(isMe = false, isUnlocked = false, mediaUri = delivered))
    }

    @Test
    fun anOlderChargedMessageStillOpens() {
        // Written before the delivery step existed: the buyer was charged and the document carries
        // the object it was charged for. A new message cannot take this path.
        val legacy = "https://firebasestorage.googleapis.com/v0/b/huh.appspot.com/o/private_chats%2Fc1%2Fu1%2Fm1.jpg?alt=media&token=old"
        assertTrue(recipientMayRenderMedia(isMe = false, isUnlocked = true, mediaUri = legacy))
        // A uri that is not a web address is not one of those.
        assertFalse(recipientMayRenderMedia(isMe = false, isUnlocked = true, mediaUri = "content://x/paid/1.jpg"))
    }

    @Test
    fun noUriRendersNothingForTheRecipient() {
        assertFalse(recipientMayRenderMedia(isMe = false, isUnlocked = false, mediaUri = null))
        assertFalse(recipientMayRenderMedia(isMe = false, isUnlocked = false, mediaUri = "   "))
        assertFalse(recipientMayRenderMedia(isMe = false, isUnlocked = true, mediaUri = ""))
    }
}
