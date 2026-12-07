package com.example.ui.screens

import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume

/**
 * The report dialog's suspend call, bridged onto a ViewModel callback, with a bounded wait.
 *
 * The dialog shows "report sent" only when the report was accepted, so the ViewModel's own result
 * has to travel back as the return value. It answers through a callback inside `viewModelScope`, so
 * if that scope is cancelled before the callback fires nothing would resume the caller and the
 * dialog would sit on its spinner for ever. A timeout reads as "not sent".
 *
 * [onTimeout] exists because that answer is also what a queue refusal looks like: without a line
 * naming the stream, a bridge that expires every time is indistinguishable from the server refusing
 * every report. It runs only on expiry, and the result is still `false`.
 */
internal suspend fun awaitStreamReport(
    timeoutMs: Long,
    onTimeout: () -> Unit = {},
    submit: (onResult: (Boolean) -> Unit) -> Unit
): Boolean {
    val outcome = withTimeoutOrNull(timeoutMs) {
        suspendCancellableCoroutine { continuation ->
            submit { received ->
                if (continuation.isActive) continuation.resume(received)
            }
        }
    }
    if (outcome == null) onTimeout()
    return outcome ?: false
}
