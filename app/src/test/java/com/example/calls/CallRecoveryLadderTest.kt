package com.example.calls

import org.junit.Assert.assertEquals
import org.junit.Test

class CallRecoveryLadderTest {

  private fun config(
    firstWaitMs: Int = 2000,
    iceRestartTimeoutMs: Int = 5000,
    relayTimeoutMs: Int = 8000,
    rebuildTimeoutMs: Int = 10000,
    circuitBreakerFailures: Int = 2,
    rejoinWindowMs: Int = 30000
  ) = CallRecoveryConfigDto(
    firstWaitMs = firstWaitMs,
    iceRestartTimeoutMs = iceRestartTimeoutMs,
    relayTimeoutMs = relayTimeoutMs,
    rebuildTimeoutMs = rebuildTimeoutMs,
    circuitBreakerFailures = circuitBreakerFailures
  ) to rejoinWindowMs

  @Test
  fun `the ladder walks wait, ice restart, relay, rebuild, rejoin, then gives up`() {
    val (cfg, rejoin) = config()
    val plan = CallRecoveryPlan(cfg, rejoin)
    assertEquals(RecoveryStep.WAIT, plan.stepFor(0, 0))
    assertEquals(RecoveryStep.WAIT, plan.stepFor(1999, 0))
    assertEquals(RecoveryStep.ICE_RESTART, plan.stepFor(2000, 0))
    assertEquals(RecoveryStep.ICE_RESTART, plan.stepFor(6999, 0))
    assertEquals(RecoveryStep.RELAY, plan.stepFor(7000, 0))
    assertEquals(RecoveryStep.REBUILD, plan.stepFor(15000, 0))
    assertEquals(RecoveryStep.REJOIN, plan.stepFor(25000, 0))
    assertEquals(RecoveryStep.GIVE_UP, plan.stepFor(30000, 0))
    assertEquals(RecoveryStep.GIVE_UP, plan.stepFor(600000, 0))
  }

  @Test
  fun `the circuit breaker ends the ladder early`() {
    val (cfg, rejoin) = config(circuitBreakerFailures = 2)
    val plan = CallRecoveryPlan(cfg, rejoin)
    assertEquals(RecoveryStep.WAIT, plan.stepFor(0, 1))
    assertEquals(RecoveryStep.GIVE_UP, plan.stepFor(0, 2))
    assertEquals(RecoveryStep.GIVE_UP, plan.stepFor(1000, 5))
  }

  @Test
  fun `negative elapsed time is treated as the start, not as a stage`() {
    val (cfg, rejoin) = config()
    val plan = CallRecoveryPlan(cfg, rejoin)
    assertEquals(RecoveryStep.WAIT, plan.stepFor(-5000, 0))
  }

  @Test
  fun `a zero wait starts recovery immediately`() {
    val (cfg, rejoin) = config(firstWaitMs = 0)
    val plan = CallRecoveryPlan(cfg, rejoin)
    assertEquals(RecoveryStep.ICE_RESTART, plan.stepFor(0, 0))
  }
}
