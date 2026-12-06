package com.example.calls

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CallSurvivalPolicyTest {

  private fun config(on: Boolean) =
    CallReliabilityConfigDto(flags = CallReliabilityFlagsDto(osSurvival = on))

  @Test
  fun `with the flag off nothing is held and nothing is asked for`() {
    assertFalse(CallSurvivalPolicy.holdWakeLock(config(false)))
    assertFalse(CallSurvivalPolicy.offerBatteryExemption(config(false)))
  }

  @Test
  fun `with the flag on the call holds a wake lock and offers the exemption`() {
    assertTrue(CallSurvivalPolicy.holdWakeLock(config(true)))
    assertTrue(CallSurvivalPolicy.offerBatteryExemption(config(true)))
  }
}
