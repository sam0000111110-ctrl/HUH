package com.example.data

import kotlinx.coroutines.withTimeoutOrNull

/**
 * Tells the server the session is ending, and refuses to let the answer matter.
 *
 * Signing out ends the session on this device. It only ends it on the server if the server is told,
 * and a token captured before the sign-out otherwise keeps working until it expires. So the call has
 * to be made - and it must never be the reason someone cannot sign out.
 *
 * Returns true only when the server answered without throwing inside [limitMs]. A refusal, a thrown
 * failure, an offline device or a call that outlives the bound all answer false, and the sign-out
 * carries on regardless: the caller logs the false and finishes the sequence.
 */
internal suspend fun notifySignOutWithin(limitMs: Long, notify: suspend () -> Unit): Boolean =
    withTimeoutOrNull(limitMs) { runCatching { notify() }.isSuccess } ?: false
