package com.example.calls

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CallMediaHealthTest {

  private fun config(packetStallMs: Int = 3000): CallReliabilityConfigDto {
    val base = CallReliabilityConfigDto()
    return base.copy(death = base.death.copy(packetStallMs = packetStallMs))
  }

  @Test
  fun `media is confirmed only after both directions carry audio`() {
    val tracker = CallMediaHealthTracker(configProvider = { config() })
    assertFalse(tracker.isMediaConfirmed())
    tracker.onSample(0.5f, 0f, 1000)
    tracker.onSample(0.5f, 0f, 2000)
    assertFalse("sending alone is not connected", tracker.isMediaConfirmed())
    assertTrue(tracker.isOneWay())
    tracker.onSample(0.4f, 0.3f, 3000)
    assertFalse("one inbound sample is not enough", tracker.isMediaConfirmed())
    assertTrue(tracker.onSample(0.4f, 0.3f, 4000))
    assertTrue(tracker.isMediaConfirmed())
    assertFalse(tracker.isOneWay())
  }

  @Test
  fun `a silent peer is a stall after the configured window`() {
    val tracker = CallMediaHealthTracker(configProvider = { config(packetStallMs = 3000) })
    tracker.onSample(0.4f, 0.3f, 1000)
    tracker.onSample(0.4f, 0.3f, 2000)
    assertFalse(tracker.isStalled(4000))
    assertTrue(tracker.isStalled(5000))
  }

  @Test
  fun `a call that never heard anything stalls from its first sample`() {
    val tracker = CallMediaHealthTracker(configProvider = { config(packetStallMs = 3000) })
    tracker.onSample(0.5f, 0f, 1000)
    assertFalse(tracker.isStalled(3000))
    assertTrue(tracker.isStalled(4000))
  }

  @Test
  fun `inbound audio resets the stall clock`() {
    val tracker = CallMediaHealthTracker(configProvider = { config(packetStallMs = 3000) })
    tracker.onSample(0.4f, 0.3f, 1000)
    assertTrue(tracker.isStalled(4500))
    tracker.onSample(0.4f, 0.3f, 5000)
    assertFalse(tracker.isStalled(6000))
    assertTrue(tracker.isStalled(8100))
  }

  @Test
  fun `nothing is reported before the first sample`() {
    val tracker = CallMediaHealthTracker(configProvider = { config() })
    assertFalse(tracker.isStalled(100_000))
    assertFalse(tracker.isMediaConfirmed())
    tracker.reset()
    assertFalse(tracker.isOneWay())
  }
}
