package com.example.calls

/**
 * What a fresh stream token came back with.
 *
 * A refusal keeps the server's own code, because the code is the only thing that says whether the
 * broadcast is gone (`STREAM_NOT_FOUND`, `STREAM_ENDED`), whether this account may not be in the
 * room at all, or whether the attempt simply never arrived. A boolean could not tell those apart,
 * and a screen that cannot tell them apart either offers a button that can never work or hides one
 * that would.
 */
sealed interface StreamRejoinResult {
    /** [role] is the server's `PUBLISHER` or `SUBSCRIBER`, which is what a rejoin has to keep. */
    data class Token(
        val livekitUrl: String,
        val token: String,
        val role: String
    ) : StreamRejoinResult

    /** [code] is the server's error code, or null when the request never reached the server. */
    data class Refused(val code: String?) : StreamRejoinResult
}
