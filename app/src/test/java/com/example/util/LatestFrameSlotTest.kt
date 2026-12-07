package com.example.util

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * H105: the moderation sampler stored a bare `VideoFrame` reference and read it up to 45 seconds
 * later. The sink contract only guarantees a frame during the callback unless the receiver
 * retains it, so the sampler could read a recycled buffer and then release one it did not own.
 *
 * The frame-ownership rules are tested here against a fake frame, because a real
 * `livekit.org.webrtc.VideoFrame` needs the native WebRTC library and cannot be constructed on
 * the JVM. The last test guards the wiring in the sampler itself.
 */
class LatestFrameSlotTest {

    private class FakeFrame {
        var retains = 0
        var releases = 0
    }

    private fun slot() = LatestFrameSlot<FakeFrame>(
        retain = { it.retains++ },
        release = { it.releases++ }
    )

    @Test
    fun offerRetainsWhatItStores() {
        val frame = FakeFrame()
        slot().offer(frame)
        assertEquals(1, frame.retains)
        assertEquals(0, frame.releases)
    }

    @Test
    fun offerReleasesTheFrameItReplaces() {
        val slot = slot()
        val first = FakeFrame()
        val second = FakeFrame()
        slot.offer(first)
        slot.offer(second)
        assertEquals(1, first.releases)
        assertEquals(1, second.retains)
    }

    @Test
    fun takeHandsOwnershipToTheCaller() {
        val slot = slot()
        val frame = FakeFrame()
        slot.offer(frame)
        assertSame(frame, slot.take())
        assertEquals("take must not release; the caller owns it now", 0, frame.releases)
        assertNull(slot.take())
    }

    @Test
    fun clearReleasesWhateverIsStillHeld() {
        val slot = slot()
        val frame = FakeFrame()
        slot.offer(frame)
        slot.clear()
        assertEquals(1, frame.releases)
        assertNull(slot.take())
    }

    @Test
    fun samplerRetainsEveryFrameItStores() {
        val source = listOf(
            File("src/main/java/com/example/util/StreamModerationSampler.kt"),
            File("app/src/main/java/com/example/util/StreamModerationSampler.kt")
        ).firstOrNull { it.exists() }?.readText()

        assertNotNull("sampler source not found from the test working directory", source)
        assertTrue("the sink must retain the frame it stores", source!!.contains("it.retain()"))
        assertTrue(source.contains("latestFrame.offer(frame)"))
        assertFalse("a bare reference must not be stored", source.contains("latestFrame.set(frame)"))
    }
}
