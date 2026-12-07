package com.example.util

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Waits up to [timeoutMs] for [flow] to emit its first value.
 *
 * A bounded wait is not the same as a short one: what matters is that the caller learns the wait
 * ran out instead of the work disappearing. [onTimeout] is called exactly when the bound expires
 * with nothing emitted, so the caller can say what happened, and the return value tells it whether
 * there is anything to do now.
 *
 * The wait itself is cancellable in the normal way: cancelling the calling job cancels this.
 */
internal suspend fun <T> Flow<T>.firstWithin(
    timeoutMs: Long,
    onTimeout: suspend () -> Unit
): T? {
    val value = withTimeoutOrNull(timeoutMs) { first() }
    if (value == null) onTimeout()
    return value
}
