package com.example.util

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The gate behind the double-tap guard on gifts and boosts. Before the guard existed a second
 * tap sent a second request with a fresh idempotency key, which the server charges.
 */
class InFlightGateTest {

    @Test
    fun `a second entry is refused while the first is held`() {
        val gate = InFlightGate()
        assertTrue(gate.tryEnter())
        assertFalse("second tap must be refused", gate.tryEnter())
        gate.exit()
        assertTrue("a tap after the request finished is a new purchase", gate.tryEnter())
    }

    @Test
    fun `a request that throws still releases the gate`() = runBlocking {
        val gate = InFlightGate()
        val outcome = runCatching {
            gate.run<Unit> { throw IllegalStateException("network down") }
        }
        assertTrue(outcome.isFailure)
        assertTrue("a failed request must not wedge the button", gate.tryEnter())
    }

    @Test
    fun `run drops the second call while the first is suspended`() = runBlocking {
        val gate = InFlightGate()
        val held = CompletableDeferred<Unit>()
        // Atomic because the first call runs on another thread and this one waits for it.
        val started = AtomicInteger(0)
        // A real dispatcher, so "the first call is inside the gate" is a fact rather than a
        // scheduler assumption.
        val first = launch(Dispatchers.Default) {
            gate.run {
                started.incrementAndGet()
                held.await()
            }
        }
        while (started.get() == 0) delay(5)
        assertEquals(1, started.get())

        assertNull("the second call must not run", gate.run { started.incrementAndGet() })
        assertEquals(1, started.get())

        held.complete(Unit)
        first.join()
        assertEquals("after the first call finished a new one is allowed", 2, gate.run { started.incrementAndGet() })
    }
}
