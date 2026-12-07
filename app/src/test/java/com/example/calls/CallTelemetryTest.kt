package com.example.calls

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CallTelemetryTest {

  private fun config(telemetry: Boolean, localSampleMs: Int = 2000): CallReliabilityConfigDto {
    val base = CallReliabilityConfigDto()
    return base.copy(
      flags = base.flags.copy(telemetry = telemetry),
      telemetry = base.telemetry.copy(localSampleMs = localSampleMs)
    )
  }

  @Test
  fun `nothing is sampled while the flag is off`() {
    val collector = CallTelemetryCollector(configProvider = { config(false) }, now = { 1000L })
    assertFalse(collector.recordSample(0.5f, 0.5f))
    assertEquals(0, collector.pendingCount())
    assertTrue(collector.drain().isEmpty())
  }

  @Test
  fun `samples respect the local interval and stay bounded`() {
    var clock = 10_000L
    val collector = CallTelemetryCollector(configProvider = { config(true, localSampleMs = 2000) }, now = { clock })
    assertTrue(collector.recordSample(0.1f, 0.2f))
    clock += 500
    assertFalse(collector.recordSample(0.1f, 0.2f))
    clock += 2000
    assertTrue(collector.recordSample(0.3f, 0.4f))
    assertEquals(2, collector.pendingCount())

    var fast = 0L
    val crowded = CallTelemetryCollector(configProvider = { config(true, localSampleMs = 0) }, now = { fast })
    repeat(CallTelemetryCollector.MAX_SAMPLES + 20) {
      fast += 1
      crowded.recordSample(0.1f, 0.1f)
    }
    assertEquals(CallTelemetryCollector.MAX_SAMPLES, crowded.pendingCount())
  }

  @Test
  fun `drain empties the buffer and levels are clamped`() {
    var clock = 0L
    val collector = CallTelemetryCollector(configProvider = { config(true, localSampleMs = 0) }, now = { clock })
    clock = 100
    collector.recordSample(4f, -2f)
    val drained = collector.drain()
    assertEquals(1, drained.size)
    assertEquals(1f, drained[0].audioOutLevel, 0.0001f)
    assertEquals(0f, drained[0].audioInLevel, 0.0001f)
    assertTrue(collector.drain().isEmpty())
  }

  @Test
  fun `one-way audio is recognised from levels`() {
    val samples = listOf(
      CallTelemetrySampleDto(atMs = 0, audioInLevel = 0f, audioOutLevel = 0f),
      CallTelemetrySampleDto(atMs = 3000, audioInLevel = 0f, audioOutLevel = 0.4f),
      CallTelemetrySampleDto(atMs = 7000, audioInLevel = 0f, audioOutLevel = 0.5f)
    )
    assertEquals("no-inbound", OneWayAudioDetector.detect(samples, 6000))
    assertEquals("unknown", OneWayAudioDetector.detect(samples.take(1), 6000))
    val twoWay = listOf(
      CallTelemetrySampleDto(atMs = 0, audioInLevel = 0f, audioOutLevel = 0f),
      CallTelemetrySampleDto(atMs = 3000, audioInLevel = 0.3f, audioOutLevel = 0.4f),
      CallTelemetrySampleDto(atMs = 7000, audioInLevel = 0.2f, audioOutLevel = 0.5f)
    )
    assertEquals("two-way", OneWayAudioDetector.detect(twoWay, 6000))
    val silent = listOf(
      CallTelemetrySampleDto(atMs = 0, audioInLevel = 0f, audioOutLevel = 0f),
      CallTelemetrySampleDto(atMs = 5000, audioInLevel = 0f, audioOutLevel = 0f)
    )
    assertEquals("no-media", OneWayAudioDetector.detect(silent, 6000))
  }

  @Test
  fun `mos is estimated only when there is something to estimate from`() {
    assertNull(CallMosEstimator.estimate(null, null, null))
    val clean = CallMosEstimator.estimate(5.0, 0.0, 40.0)!!
    val lossy = CallMosEstimator.estimate(80.0, 12.0, 400.0)!!
    assertTrue("clean $clean should beat lossy $lossy", clean > lossy)
    assertTrue(clean in 1.0..4.5)
    assertTrue(lossy in 1.0..4.5)
    assertTrue(CallMosEstimator.estimate(0.0, 0.0, 0.0)!! >= 4.0)
  }

  @Test
  fun `the sampler runs for the media-health flags even when telemetry is off`() {
    val before = CallReliabilityRuntime.config()
    try {
      CallReliabilityRuntime.update(CallReliabilityConfigDto())
      assertFalse("every flag off means no sampling", CallTelemetry.shouldRunSampler())

      CallReliabilityRuntime.update(
        CallReliabilityConfigDto(flags = CallReliabilityFlagsDto(fastDeathDetection = true))
      )
      assertTrue(
        "fast death detection reads the same samples, so the sampler has to run without telemetry",
        CallTelemetry.shouldRunSampler()
      )

      CallReliabilityRuntime.update(
        CallReliabilityConfigDto(flags = CallReliabilityFlagsDto(honestConnected = true))
      )
      assertTrue(CallTelemetry.shouldRunSampler())
    } finally {
      CallReliabilityRuntime.update(before)
    }
  }
}
