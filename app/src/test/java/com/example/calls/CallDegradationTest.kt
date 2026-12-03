package com.example.calls

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CallDegradationTest {

  private fun degradeConfig(
    downswitchSamples: Int = 3,
    upswitchStableMs: Int = 15000,
    cooldownMs: Int = 10000,
    degradationScoreThreshold: Int = 2,
    recoveryScoreThreshold: Int = 4
  ) = CallDegradeConfigDto(
    downswitchSamples = downswitchSamples,
    upswitchStableMs = upswitchStableMs,
    cooldownMs = cooldownMs,
    degradationScoreThreshold = degradationScoreThreshold,
    recoveryScoreThreshold = recoveryScoreThreshold
  )

  @Test
  fun `it steps down only after the configured run of bad samples`() {
    val ladder = CallDegradationLadder(degradeConfig(downswitchSamples = 3, cooldownMs = 0))
    assertEquals(DegradationAction.HOLD, ladder.onScore(1, 1000))
    assertEquals(DegradationAction.HOLD, ladder.onScore(1, 2000))
    assertEquals(DegradationAction.STEP_DOWN, ladder.onScore(1, 3000))
    assertTrue(ladder.isDegraded())
  }

  @Test
  fun `one good sample resets the bad run`() {
    val ladder = CallDegradationLadder(degradeConfig(downswitchSamples = 3, cooldownMs = 0))
    ladder.onScore(1, 1000)
    ladder.onScore(1, 2000)
    ladder.onScore(5, 2500)
    assertEquals(DegradationAction.HOLD, ladder.onScore(1, 3000))
    assertEquals(DegradationAction.HOLD, ladder.onScore(1, 4000))
    assertEquals(DegradationAction.STEP_DOWN, ladder.onScore(1, 5000))
  }

  @Test
  fun `stepping back up needs a stable window`() {
    val ladder = CallDegradationLadder(degradeConfig(downswitchSamples = 1, upswitchStableMs = 15000, cooldownMs = 0))
    assertEquals(DegradationAction.STEP_DOWN, ladder.onScore(1, 1000))
    assertEquals(DegradationAction.HOLD, ladder.onScore(5, 2000))
    assertEquals(DegradationAction.HOLD, ladder.onScore(5, 16_000))
    assertEquals(DegradationAction.STEP_UP, ladder.onScore(5, 17_000))
    assertFalse(ladder.isDegraded())
  }

  @Test
  fun `a dip in the middle of the stable window restarts it`() {
    val ladder = CallDegradationLadder(degradeConfig(downswitchSamples = 1, upswitchStableMs = 15000, cooldownMs = 0))
    ladder.onScore(1, 1000)
    ladder.onScore(5, 2000)
    ladder.onScore(3, 10_000)
    assertEquals(DegradationAction.HOLD, ladder.onScore(5, 16_000))
    assertEquals(DegradationAction.STEP_UP, ladder.onScore(5, 31_500))
  }

  @Test
  fun `the cooldown holds every move`() {
    val ladder = CallDegradationLadder(degradeConfig(downswitchSamples = 1, upswitchStableMs = 0, cooldownMs = 10_000))
    assertEquals(DegradationAction.STEP_DOWN, ladder.onScore(1, 1000))
    assertEquals("inside the cooldown nothing moves", DegradationAction.HOLD, ladder.onScore(5, 5000))
    assertEquals(DegradationAction.STEP_UP, ladder.onScore(5, 12_000))
  }

  @Test
  fun `cause attribution names the side that is failing`() {
    assertEquals(CauseAttribution.MY_DEVICE, CauseAttributor.attribute(0f, 0f, true, true))
    assertEquals(CauseAttribution.MY_NETWORK, CauseAttributor.attribute(0.4f, 0f, false, true))
    assertEquals(CauseAttribution.PEER_NETWORK, CauseAttributor.attribute(0.4f, 0f, true, false))
    assertEquals(CauseAttribution.PEER_NETWORK, CauseAttributor.attribute(0.4f, 0f, true, true))
    assertEquals(CauseAttribution.UNKNOWN, CauseAttributor.attribute(0.4f, 0.3f, true, true))
  }
}
