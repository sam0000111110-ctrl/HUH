package com.example.data

import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Signing out ends the session on the device whatever the server does. This is the piece that makes
 * telling the server best-effort rather than a condition: the sequence calls it, waits at most the
 * bound, and finishes either way.
 *
 * The case that matters most is the middle one - a call that never answers must not hold the sign-out
 * open - because that is the shape an offline device or a wedged socket takes.
 */
class SignOutRevocationTest {

  @Test
  fun `a server that answers is reported as confirmed`() = runBlocking {
    var called = 0
    val confirmed = notifySignOutWithin(200L) { called += 1 }
    assertTrue(confirmed)
    assertEquals(1, called)
  }

  @Test
  fun `a call that never answers gives up at the bound instead of blocking sign-out`() = runBlocking {
    val started = System.currentTimeMillis()
    val confirmed = notifySignOutWithin(150L) { delay(5_000L) }
    val elapsed = System.currentTimeMillis() - started
    assertFalse(confirmed)
    assertTrue("gave up after ${elapsed}ms, expected under 2s", elapsed < 2_000L)
  }

  @Test
  fun `a failure is not confirmed and does not escape`() = runBlocking {
    var called = 0
    val confirmed = notifySignOutWithin(200L) {
      called += 1
      throw IllegalStateException("offline")
    }
    assertFalse(confirmed)
    assertEquals(1, called)
  }
}
