package com.example

import com.example.util.awaitAckOrQueue
import com.google.android.gms.tasks.TaskCompletionSource
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The send path must give up waiting for the server instead of hanging, while a real
 * refusal must still reach the caller.
 *
 * No Firebase and no Robolectric here: the queue callback is injected, so the timeout
 * behaviour is tested on its own.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class WriteAckTest {

  @Test
  fun `a write that is never acknowledged counts as queued`() = runTest {
    val pending = TaskCompletionSource<Void>()
    var queued: String? = null
    awaitAckOrQueue(pending.task, "unit test") { queued = it }
    assertEquals("unit test", queued)
  }

  @Test
  fun `an acknowledged write is not reported as queued`() = runTest {
    val acknowledged = TaskCompletionSource<Void>()
    acknowledged.setResult(null)
    var queued: String? = null
    awaitAckOrQueue(acknowledged.task, "unit test") { queued = it }
    assertEquals(null, queued)
  }

  @Test
  fun `a refused write still fails the caller`() = runTest {
    val refused = TaskCompletionSource<Void>()
    refused.setException(SecurityException("denied"))
    var thrown: Throwable? = null
    try {
      awaitAckOrQueue(refused.task, "unit test") {}
    } catch (error: Throwable) {
      thrown = error
    }
    assertTrue("expected the refusal to reach the caller, got $thrown", thrown is SecurityException)
  }
}
