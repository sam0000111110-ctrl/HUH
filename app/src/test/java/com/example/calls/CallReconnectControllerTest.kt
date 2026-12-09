package com.example.calls

import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The ladder used to walk its stages and log them without doing anything, so a call whose LiveKit
 * reconnect gave up ended in "reconnecting". These tests pin what it does now: it asks for a
 * rejoin, stops when the room comes back, counts failures into the breaker, never exceeds
 * `maxAttempts`, and reports exhaustion once.
 *
 * The clock, the tick and the log are injected, so the stages are exercised without waiting for
 * them and without the Android log.
 */
class CallReconnectControllerTest {

  private fun plan(
    firstWaitMs: Int = 1000,
    iceRestartTimeoutMs: Int = 1000,
    relayTimeoutMs: Int = 1000,
    rebuildTimeoutMs: Int = 1000,
    circuitBreakerFailures: Int = 5,
    rejoinWindowMs: Int = 30000
  ) = CallRecoveryPlan(
    CallRecoveryConfigDto(
      firstWaitMs = firstWaitMs,
      iceRestartTimeoutMs = iceRestartTimeoutMs,
      relayTimeoutMs = relayTimeoutMs,
      rebuildTimeoutMs = rebuildTimeoutMs,
      circuitBreakerFailures = circuitBreakerFailures
    ),
    rejoinWindowMs
  )

  @Test
  fun `a failed rejoin is tried again, and a room that comes back ends the attempts`() = runTest {
    var now = 0L
    var attempts = 0
    val exhausted = mutableListOf<String>()
    val controller = CallReconnectController(
      plan = plan(),
      maxAttempts = 3,
      rejoin = {
        attempts += 1
        if (attempts >= 2) CallRejoinOutcome.Joined else CallRejoinOutcome.Refused(null)
      },
      onExhausted = { exhausted += it },
      clock = { now },
      tickMs = 1000,
      delayFn = { ms -> now += ms },
      log = {}
    )

    controller.start(this, "call_1")
    advanceUntilIdle()

    assertEquals("two attempts: the first failed, the second brought the room back", 2, attempts)
    assertTrue("nothing was reported as exhausted", exhausted.isEmpty())
  }

  @Test
  fun `the circuit breaker reports exhaustion once and stops`() = runTest {
    var now = 0L
    var attempts = 0
    val exhausted = mutableListOf<String>()
    val controller = CallReconnectController(
      plan = plan(circuitBreakerFailures = 2),
      maxAttempts = 5,
      rejoin = { attempts += 1; CallRejoinOutcome.Refused(null) },
      onExhausted = { exhausted += it },
      clock = { now },
      tickMs = 1000,
      delayFn = { ms -> now += ms },
      log = {}
    )

    controller.start(this, "call_1")
    advanceUntilIdle()

    assertEquals("the breaker opens after two failures", 2, attempts)
    assertEquals(listOf(CallReconnectController.REASON_EXHAUSTED), exhausted)
  }

  @Test
  fun `maxAttempts caps the rejoins even while the ladder still has stages`() = runTest {
    var now = 0L
    var attempts = 0
    val controller = CallReconnectController(
      plan = plan(circuitBreakerFailures = 5),
      maxAttempts = 2,
      rejoin = { attempts += 1; CallRejoinOutcome.Refused(null) },
      onExhausted = {},
      clock = { now },
      tickMs = 1000,
      delayFn = { ms -> now += ms },
      log = {}
    )

    controller.start(this, "call_1")
    advanceUntilIdle()

    assertEquals(2, attempts)
  }

  @Test
  fun `a rejoin that throws is a failed attempt, not a crash`() = runTest {
    var now = 0L
    var attempts = 0
    val exhausted = mutableListOf<String>()
    val controller = CallReconnectController(
      plan = plan(circuitBreakerFailures = 2),
      maxAttempts = 5,
      rejoin = { attempts += 1; throw IllegalStateException("no token") },
      onExhausted = { exhausted += it },
      clock = { now },
      tickMs = 1000,
      delayFn = { ms -> now += ms },
      log = {}
    )

    controller.start(this, "call_1")
    advanceUntilIdle()

    assertEquals(2, attempts)
    assertEquals(listOf(CallReconnectController.REASON_EXHAUSTED), exhausted)
  }

  @Test
  fun `a terminal refusal ends the ladder on the first attempt`() = runTest {
    var now = 0L
    var attempts = 0
    val exhausted = mutableListOf<String>()
    val terminals = mutableListOf<String?>()
    val controller = CallReconnectController(
      plan = plan(circuitBreakerFailures = 5),
      maxAttempts = 5,
      rejoin = { attempts += 1; CallRejoinOutcome.Refused("FORBIDDEN_ROOM_ACCESS") },
      onExhausted = { exhausted += it },
      onTerminal = { terminals += it },
      clock = { now },
      tickMs = 1000,
      delayFn = { ms -> now += ms },
      log = {}
    )

    controller.start(this, "call_1")
    advanceUntilIdle()

    assertEquals("the first refusal is the last attempt", 1, attempts)
    assertEquals("the state is told the code before the ladder ends", listOf("FORBIDDEN_ROOM_ACCESS"), terminals)
    assertEquals(listOf(CallReconnectController.REASON_TERMINAL), exhausted)
  }

  @Test
  fun `cancelling stops every further attempt`() = runTest {
    var now = 0L
    var attempts = 0
    val controller = CallReconnectController(
      plan = plan(),
      maxAttempts = 5,
      rejoin = { attempts += 1; CallRejoinOutcome.Refused(null) },
      onExhausted = {},
      clock = { now },
      tickMs = 1000,
      delayFn = { ms -> now += ms },
      log = {}
    )

    controller.start(this, "call_1")
    controller.cancel()
    advanceUntilIdle()

    assertEquals("nothing is attempted after cancel", 0, attempts)
  }

  @Test
  fun `an empty call id starts nothing at all`() = runTest {
    var attempts = 0
    var ticked = false
    val controller = CallReconnectController(
      plan = plan(),
      maxAttempts = 3,
      rejoin = { attempts += 1; CallRejoinOutcome.Refused(null) },
      onExhausted = {},
      // A clock that refuses to be read: if anything started, this fails loudly instead of looping.
      clock = { throw IllegalStateException("the controller must not run for a blank call id") },
      tickMs = 1000,
      delayFn = { ticked = true },
      log = {}
    )

    controller.start(this, "  ")
    advanceUntilIdle()

    assertEquals(0, attempts)
    assertFalse(ticked)
  }
}
