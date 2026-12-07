package com.example.util

/**
 * The start time a client is allowed to show a timer from.
 *
 * The server sends `startedAtMs` plus `startedAtEstimated`. A room it actually started has a real
 * timestamp and the flag is false; a room with no start time is stamped once and flagged true, so
 * the number is the server's own guess, not the broadcast's age. An estimated value is still a
 * number, so a nullable field alone would let the badge count from it and display a
 * truthful-looking duration nobody measured. Estimated means no timer.
 */
internal fun trustedStreamStartMillis(startedAtMs: Long, estimated: Boolean?): Long? =
    startedAtMs.takeIf { it > 0L && estimated == false }
