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
}
