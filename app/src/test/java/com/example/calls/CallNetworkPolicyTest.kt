package com.example.calls

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CallNetworkPolicyTest {

  private fun config(dataSaver: Boolean = false, audioPriority: Boolean = false, interruptions: Boolean = false): CallReliabilityConfigDto {
    val base = CallReliabilityConfigDto()
    return base.copy(
      flags = base.flags.copy(dataSaver = dataSaver, audioPriority = audioPriority, interruptions = interruptions)
    )
  }

  @Test
  fun `data saver caps video on mobile data and on relayed calls only`() {
    val off = CallNetworkPolicy(config(dataSaver = false))
    assertEquals(4000, off.videoBitrateKbps(onMobileData = true, relayed = true))
    val on = CallNetworkPolicy(config(dataSaver = true))
    assertEquals(600, on.videoBitrateKbps(onMobileData = true, relayed = false))
    assertEquals(400, on.videoBitrateKbps(onMobileData = false, relayed = true))
    assertEquals(400, on.videoBitrateKbps(onMobileData = true, relayed = true))
    assertEquals(4000, on.videoBitrateKbps(onMobileData = false, relayed = false))
  }

  @Test
  fun `the data saver cap is a publish value only when the flag is on`() {
    val off = CallNetworkPolicy(config(dataSaver = false))
    assertNull(off.videoEncodingBps(onMobileData = true, relayed = false))
    val on = CallNetworkPolicy(config(dataSaver = true))
    // 600 kbps on mobile data, 400 kbps when relayed, and nothing to cap on Wi-Fi.
    assertEquals(600_000, on.videoEncodingBps(onMobileData = true, relayed = false))
    assertEquals(400_000, on.videoEncodingBps(onMobileData = false, relayed = true))
    assertEquals(400_000, on.videoEncodingBps(onMobileData = true, relayed = true))
    assertEquals(4_000_000, on.videoEncodingBps(onMobileData = false, relayed = false))
  }

  @Test
  fun `audio priority gives up video first and never gives up audio`() {
    val off = CallNetworkPolicy(config(audioPriority = false))
    assertFalse(off.shouldDisableVideo(linkWeak = true, videoEnabled = true))
    val on = CallNetworkPolicy(config(audioPriority = true))
    assertTrue(on.shouldDisableVideo(linkWeak = true, videoEnabled = true))
    assertFalse(on.shouldDisableVideo(linkWeak = false, videoEnabled = true))
    assertFalse(on.shouldDisableVideo(linkWeak = true, videoEnabled = false))
    assertTrue(on.shouldKeepAudioOnly(linkWeak = true))
    assertFalse(on.shouldKeepAudioOnly(linkWeak = false))
  }

  @Test
  fun `audio bitrate is clamped into its safe range`() {
    val base = CallReliabilityConfigDto()
    val policy = CallNetworkPolicy(base.copy(degrade = base.degrade.copy(audioBitrateKbps = 999)))
    assertEquals(128, policy.audioBitrateKbps())
  }

  @Test
  fun `interruptions pause what they must and never end the call`() {
    val off = config(interruptions = false)
    assertEquals(InterruptionAction.NONE, CallInterruptionPolicy.onAudioFocusLost(off, transient = true))
    assertEquals(InterruptionAction.NONE, CallInterruptionPolicy.onSystemCallStarted(off))
    val on = config(interruptions = true)
    assertEquals(InterruptionAction.MUTE_MIC, CallInterruptionPolicy.onAudioFocusLost(on, transient = true))
    assertEquals(InterruptionAction.PAUSE_BOTH, CallInterruptionPolicy.onAudioFocusLost(on, transient = false))
    assertEquals(InterruptionAction.RESUME, CallInterruptionPolicy.onAudioFocusGained(on))
    assertEquals(InterruptionAction.MUTE_MIC, CallInterruptionPolicy.onHeadsetUnplugged(on))
    assertEquals(InterruptionAction.PAUSE_BOTH, CallInterruptionPolicy.onMicrophoneLost(on))
    assertEquals(InterruptionAction.MUTE_MIC, CallInterruptionPolicy.onSystemCallStarted(on))
  }
}
