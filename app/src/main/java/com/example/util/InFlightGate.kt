package com.example.util

import java.util.concurrent.atomic.AtomicBoolean

/**
 * One request at a time for a single action.
 *
 * A gift or a boost tap mints a fresh idempotency key every time it is sent, so the server
 * cannot tell a second tap apart from a second purchase. The gate drops the tap that arrives
 * while its request is still running, instead of sending a second charge.
 *
 * The gate is per action, not global: a gift in flight must not block a boost.
 */
internal class InFlightGate {
    private val busy = AtomicBoolean(false)

    /** True when the caller may proceed, false when a request is already running. */
    fun tryEnter(): Boolean = busy.compareAndSet(false, true)

    fun exit() {
        busy.set(false)
    }

    /** Runs [block] unless a request is already running, in which case it returns null. */
    suspend fun <T> run(block: suspend () -> T): T? {
        if (!tryEnter()) return null
        return try {
            block()
        } finally {
            exit()
        }
    }
}
