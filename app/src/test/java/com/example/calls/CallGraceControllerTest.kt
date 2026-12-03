package com.example.calls

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CallGraceControllerTest {

  @Test
  fun `a call is not ended while the grace window is still open`() = runTest {
    val expired = mutableListOf<String>()
    val gate = CompletableDeferred<Unit>()
    var requestedMs = -1L
    val controller = CallGraceController(this, { callId, reason -> expired += "$callId:$reason" }) { ms ->
      requestedMs = ms
      gate.await()
    }

    controller.arm("call_1", "PEER_LEFT", 5000)
    testScheduler.runCurrent()
    assertTrue(controller.isArmedFor("call_1"))
    assertEquals(5000L, requestedMs)
    assertTrue(expired.isEmpty())

    gate.complete(Unit)
    testScheduler.runCurrent()
    assertEquals(listOf("call_1:PEER_LEFT"), expired)
    assertFalse(controller.isArmedFor("call_1"))
  }

  @Test
  fun `a peer who comes back cancels the window and nothing ends`() = runTest {
    val expired = mutableListOf<String>()
    val gate = CompletableDeferred<Unit>()
    val controller = CallGraceController(this, { callId, reason -> expired += "$callId:$reason" }) { gate.await() }

    controller.arm("call_1", "PEER_LEFT", 5000)
    testScheduler.runCurrent()
    controller.cancel()
    // Even if the underlying wait finishes afterwards, a cancelled window must not end the call.
    gate.complete(Unit)
    testScheduler.runCurrent()

    assertTrue(expired.isEmpty())
    assertFalse(controller.isArmedFor("call_1"))
  }

  @Test
  fun `a zero window ends the call straight away`() = runTest {
    val expired = mutableListOf<String>()
    var requestedMs = -1L
    val controller = CallGraceController(this, { callId, reason -> expired += "$callId:$reason" }) { ms ->
      requestedMs = ms
    }
    controller.arm("call_1", "DISCONNECTED", 0)
    testScheduler.runCurrent()
    assertEquals(0L, requestedMs)
    assertEquals(listOf("call_1:DISCONNECTED"), expired)
  }

  @Test
  fun `an absurd window is clamped to the documented maximum`() = runTest {
    var requestedMs = -1L
    val controller = CallGraceController(this, { _, _ -> }) { ms -> requestedMs = ms }
    controller.arm("call_1", "PEER_LEFT", 999_999)
    testScheduler.runCurrent()
    assertEquals(30_000L, requestedMs)
  }

  @Test
  fun `a negative window is treated as zero`() = runTest {
    var requestedMs = -1L
    val controller = CallGraceController(this, { _, _ -> }) { ms -> requestedMs = ms }
    controller.arm("call_1", "PEER_LEFT", -5000)
    testScheduler.runCurrent()
    assertEquals(0L, requestedMs)
  }

  @Test
  fun `a second event restarts the window instead of stacking two`() = runTest {
    val expired = mutableListOf<String>()
    val first = CompletableDeferred<Unit>()
    val second = CompletableDeferred<Unit>()
    var calls = 0
    val controller = CallGraceController(this, { callId, reason -> expired += "$callId:$reason" }) {
      calls += 1
      if (calls == 1) first.await() else second.await()
    }

    controller.arm("call_1", "PEER_LEFT", 5000)
    testScheduler.runCurrent()
    controller.arm("call_1", "PEER_LEFT", 5000)
    testScheduler.runCurrent()

    // The first window was replaced, so finishing it must not end the call.
    first.complete(Unit)
    testScheduler.runCurrent()
    assertTrue(expired.isEmpty())
    assertTrue(controller.isArmedFor("call_1"))

    second.complete(Unit)
    testScheduler.runCurrent()
    assertEquals(listOf("call_1:PEER_LEFT"), expired)
  }

  @Test
  fun `a window armed for one call never ends a different call`() = runTest {
    val expired = mutableListOf<String>()
    val controller = CallGraceController(this, { callId, reason -> expired += "$callId:$reason" }) { }
    controller.arm("call_1", "PEER_LEFT", 5000)
    testScheduler.runCurrent()
    assertFalse(controller.isArmedFor("call_2"))
    assertEquals(listOf("call_1:PEER_LEFT"), expired)
  }
}
