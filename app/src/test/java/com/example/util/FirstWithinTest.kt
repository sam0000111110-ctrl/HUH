package com.example.util

import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The sampler's wait for the host's video track used to end in a bare `return@launch`: the stream
 * stayed live with nothing checking it and nobody was told. A bounded wait is fine; a bounded wait
 * that reports itself is the requirement.
 */
class FirstWithinTest {

    @Test
    fun `a value inside the bound is returned and nothing is reported`() = runTest {
        var reported = false
        val value = flow { delay(100); emit(7) }.firstWithin(1_000) { reported = true }
        assertEquals(7, value)
        assertFalse("a wait that succeeded must not report a timeout", reported)
    }

    @Test
    fun `a wait that runs out reports itself and returns nothing`() = runTest {
        var reported = false
        val never = MutableSharedFlow<Int>()
        val value = never.firstWithin(1_000) { reported = true }
        assertNull(value)
        assertTrue("the caller has to be told the wait ran out", reported)
    }

    @Test
    fun `a value that arrives after the bound is still delivered to a second wait`() = runTest {
        // This is the sampler's path after the timeout: it reports, then keeps waiting, and the
        // track that shows up late still gets used.
        var reported = false
        val stream = MutableSharedFlow<Int>(replay = 1)
        assertNull(stream.firstWithin(50) { reported = true })
        assertTrue(reported)
        stream.tryEmit(9)
        assertEquals(9, stream.firstWithin(50) { })
    }
}
