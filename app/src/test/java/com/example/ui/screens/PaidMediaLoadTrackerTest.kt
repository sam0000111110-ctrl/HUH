package com.example.ui.screens

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The retry count belongs to the URL, not to the message.
 *
 * The server re-signs a delivered URL and hands out a sharper tier for the same message id. A count
 * carried across that change shows the terminal "could not be loaded" line for a URL that was never
 * tried, which is a dead bubble for media that would have loaded.
 */
class PaidMediaLoadTrackerTest {

    @Test
    fun `a new url starts with a clean count`() {
        val tracker = PaidMediaLoadTracker()

        tracker.onUrl("https://example.invalid/a.jpg")
        tracker.onFailure()
        tracker.onFailure()
        assertEquals("two failures on the first URL", 2, tracker.failures)

        tracker.onUrl("https://example.invalid/b.jpg")
        assertEquals("a different URL has not failed yet", 0, tracker.failures)
    }

    @Test
    fun `the same url keeps its count`() {
        val tracker = PaidMediaLoadTracker()
        val url = "https://example.invalid/a.jpg"

        tracker.onUrl(url)
        tracker.onFailure()
        tracker.onUrl(url)
        tracker.onFailure()

        assertEquals(2, tracker.failures)
    }

    @Test
    fun `a URL that is equal but not the same instance keeps its count`() {
        val tracker = PaidMediaLoadTracker()
        // Built at runtime so the two strings are equal by value but not interned: this is the
        // shape a data: URI's model takes, and an identity comparison would reset on it.
        val first = String("https://example.invalid/a.jpg".toCharArray())
        val second = String("https://example.invalid/a.jpg".toCharArray())

        tracker.onUrl(first)
        tracker.onFailure()
        tracker.onUrl(second)

        assertEquals("the same URL is the same attempt", 1, tracker.failures)
    }

    @Test
    fun `a retry with no model counts as an attempt`() {
        val tracker = PaidMediaLoadTracker()

        tracker.onUrl(null)
        tracker.onRetryWithNoModel()
        tracker.onRetryWithNoModel()

        assertEquals(2, tracker.failures)
    }
}
